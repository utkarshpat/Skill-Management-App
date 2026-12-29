import { test, expect, fixture, ids } from './browser-fixture';
import { commonLevels } from '../apps/web/src/proficiency';
import type { Page } from '@playwright/test';
import { certificates, claims } from './workforce-data';

test('employee dashboard prioritizes returned claims and opens the exact certificate renewal', async ({
  page,
}) => {
  await mockIntake(page);
  const claim = claims[2];
  const certificate = { ...certificates(ids.person)[0], expiryDate: '2026-01-31' };
  await page.route('**/api/certifications/' + certificate.id, route =>
    route.fulfill({ json: { record: certificate } }),
  );
  await page.route('**/api/dashboard/overview', route => {
    expect(route.request().headers().accept).toBe('application/x-ndjson');
    const overview = {
      revision: 1,
      actorId: ids.person,
      ai: false,
      actions: [],
      cards: [
        {
          id: 'capability',
          title: 'My capability',
          description: 'My work',
          endpoint: '/api/dashboard/capability',
          scope: { kind: 'OWN', actorId: ids.person },
        },
      ],
      cardData: {
        capability: {
          data: {
            total: 1,
            verified: 0,
            pending: 0,
            draft: 0,
            changesRequested: 1,
            rejected: 0,
            canClaim: true,
            topSkills: [],
            recentClaims: [
              {
                ...claim,
                href: `/my-skills?claim=${claim.id}`,
                editHref: `/my-skills?editClaim=${claim.id}`,
              },
            ],
            recentCertificates: [
              {
                id: certificate.id,
                name: certificate.certificationName,
                issuer: certificate.provider,
                status: 'APPROVED',
                expiryDate: certificate.expiryDate,
                expired: true,
                href: `/certifications?record=${certificate.id}`,
                renewalHref: `/certifications?renew=${certificate.id}`,
              },
            ],
          },
        },
      },
    };
    return route.fulfill({
      contentType: 'application/x-ndjson',
      body: [
        { manifest: { ...overview, cardData: {} } },
        { card: 'capability', result: overview.cardData.capability },
        { complete: true },
      ]
        .map(event => JSON.stringify(event) + '\n')
        .join(''),
    });
  });
  await page.goto('/workspace');
  const claimsSection = page.getByRole('region', { name: 'Skill claim status and next actions' });
  await expect(
    claimsSection.getByRole('link', { name: `Edit and resubmit for ${claim.skillName}` }),
  ).toHaveAttribute('href', `/my-skills?editClaim=${claim.id}`);
  await expect(claimsSection).toContainText(claim.feedback);
  await page
    .getByRole('link', { name: `Renew certificate for ${certificate.certificationName}` })
    .click();
  await expect(page.getByRole('dialog', { name: 'Renew certificate', exact: true })).toBeVisible();
});
const choice = {
  id: '11111111-1111-4111-8111-000000000001',
  name: 'SQL',
  category: 'Databases',
  definitionRevision: 2,
  levels: commonLevels(),
};
async function mockIntake(page: Page) {
  await fixture(page, { role: 'employee', realistic: true });
  await page.route('**/api/capability-submissions/availability', r =>
    r.fulfill({ json: { aiAvailable: false, fileAvailable: true } }),
  );
  await page.route('**/api/capability-submissions/options', r =>
    r.fulfill({ json: { claims: [], certifications: [], definitions: [] } }),
  );
  await page.route('**/api/my-skills/catalogue?**', r =>
    r.fulfill({
      json: {
        skills: [choice],
        total: 1,
        page: 1,
        pageSize: 25,
        categories: [{ name: 'Databases', count: 1 }],
      },
    }),
  );
}
async function intake(page: Page) {
  await mockIntake(page);
  await page.goto('/test/e2e/harness.html?fixture=composer');
  return page.getByRole('dialog', { name: 'SQL', exact: true });
}
test('certificate upload waits for confirmed storage when availability fails', async ({ page }) => {
  await mockIntake(page);
  let available = false;
  await page.route('**/api/capability-submissions/availability', route =>
    available
      ? route.fulfill({ json: { fileAvailable: true, aiAvailable: false } })
      : route.fulfill({ status: 503, json: { error: { message: 'Storage check unavailable' } } }),
  );
  await page.goto('/my-skills');
  await page.getByRole('button', { name: 'Add skill', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add skill', exact: true });
  await dialog.getByRole('button', { name: 'Add certificate', exact: true }).click();
  await expect(dialog.locator('input[type="file"]')).toBeDisabled();
  await expect(
    dialog.getByRole('combobox', { name: 'Choose an approved credential definition' }),
  ).toBeEnabled();
  available = true;
  await dialog.getByRole('button', { name: 'Retry upload availability' }).click();
  await expect(dialog.locator('input[type="file"]')).toBeEnabled();
});
test('certificate-only intake saves and submits with background requests pending', async ({
  page,
}) => {
  await mockIntake(page);
  let release = () => {};
  const waiting = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/capability-submissions/{availability,options}', async route => {
    await waiting;
    await route
      .fulfill({ status: 503, json: { error: { message: 'Options unavailable' } } })
      .catch(() => {});
  });
  const calls: string[] = [];
  await page.route('**/api/capability-submissions', route => {
    const body = route.request().postDataJSON();
    expect(body.skills).toEqual([]);
    expect(body.certifications[0].skillIds).toEqual([]);
    calls.push('save');
    return route.fulfill({
      json: {
        id: body.id,
        revision: 1,
        status: 'DRAFT',
        skills: [],
        certifications: [{ id: body.certifications[0].id, revision: 1 }],
      },
    });
  });
  await page.route('**/api/certifications/*/image', route => {
    expect(route.request().method()).toBe('POST');
    calls.push('file');
    return route.fulfill({ json: { revision: 2 } });
  });
  await page.route('**/api/capability-submissions/submit', route => {
    const body = route.request().postDataJSON();
    expect(body.skills).toEqual([]);
    expect(body.certifications[0].revision).toBe(2);
    calls.push('submit');
    return route.fulfill({
      json: { id: body.id, revision: 2, status: 'SUBMITTED', skills: [], certifications: [] },
    });
  });
  try {
    await page.goto('/certifications');
    await page
      .getByRole('group', { name: 'Page actions' })
      .getByRole('button', { name: 'Add certificate' })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Add certificate', exact: true });
    await dialog
      .getByRole('combobox', { name: 'Choose an approved credential definition' })
      .fill('Unlisted certificate');
    await dialog.getByRole('option', { name: /Enter an unlisted certificate/ }).click();
    const note = dialog.getByText(/Your manager must request a catalogue entry/);
    await expect(note).toBeVisible();
    await dialog.getByLabel('Certification name').fill('Certificate-only test');
    await dialog.getByLabel('Issuer').fill('Test issuer');
    await dialog.getByLabel('Category').fill('Engineering');
    await dialog.getByLabel('Issue date').fill('2026-01-01');
    await dialog.getByLabel('Lifetime valid').check();
    await dialog.locator('input[type="file"]').setInputFiles({
      name: 'proof.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Certificate evidence'),
    });
    await dialog.getByRole('button', { name: 'Preview without skills' }).click();
    await expect(dialog.getByText('Preview your certifications')).toBeVisible();
    await expect(note).toBeVisible();
    await dialog.getByRole('button', { name: 'Submit for approval' }).click();
    await expect(dialog).toBeHidden();
    expect(calls).toEqual(['save', 'file', 'submit']);
  } finally {
    release();
  }
});
test('intake: proficiency and date validation keep drafts editable; discard requires explicit confirmation', async ({
  page,
}) => {
  const skill = await intake(page);
  await skill.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(skill).toContainText('Choose your proficiency.');
  await skill.getByRole('radio', { name: 'Experienced', exact: true }).check();
  await skill.getByLabel('Last used', { exact: true }).fill('2027-01-01');
  await skill.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(skill).toContainText(/today|future/i);
  await skill.getByLabel('Last used', { exact: true }).fill('2026-11-01');
  await skill.getByLabel('Experience in months', { exact: false }).fill('601');
  await skill.getByRole('button', { name: 'Close SQL', exact: true }).click();
  await expect(page.locator('.cap-skill-card')).toContainText('Needs details');
  await page
    .locator('.form-dialog-footer')
    .getByRole('button', { name: 'Preview', exact: true })
    .click();
  await expect(skill.getByRole('alert')).toContainText(
    'Enter experience between 0 and 600 months.',
  );
  await skill.getByLabel('Experience in months', { exact: false }).fill('18');
  await skill
    .getByLabel('Describe your experience', { exact: true })
    .fill(
      'Optimised monthly customer reporting queries using execution plans and window functions.',
    );
  await skill.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: /keep editing/i }).click();
  await expect(confirm).not.toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page.getByText('Form closed without saving', { exact: true })).toBeVisible();
});
test('intake: one skill submission carries exact revisions and follows save before submit', async ({
  page,
}) => {
  const catalogueReads: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/my-skills/catalogue')
      catalogueReads.push(url.searchParams.get('pageSize') ?? '');
  });
  const skill = await intake(page),
    calls: Record<string, unknown>[] = [];
  await page.route('**/api/capability-submissions', r => {
    const body = r.request().postDataJSON();
    calls.push({ path: 'save', ...body });
    return r.fulfill({
      json: {
        id: body.id,
        revision: 1,
        status: 'DRAFT',
        skills: body.skills.map((s: any) => ({
          ...s,
          revision: 1,
          name: choice.name,
          skillId: choice.id,
          levels: choice.levels,
        })),
        certifications: [],
        stagedFiles: [],
      },
    });
  });
  await page.route('**/api/capability-submissions/submit', r => {
    const body = r.request().postDataJSON();
    calls.push({ path: 'submit', ...body });
    return r.fulfill({
      json: { id: body.id, revision: 2, status: 'SUBMITTED', skills: [], certifications: [] },
    });
  });
  await skill.getByRole('radio', { name: 'Autonomous', exact: true }).check();
  await skill.getByLabel('Experience in months', { exact: false }).fill('12');
  expect(catalogueReads).toEqual(['25']);
  await skill.getByRole('button', { name: 'Done', exact: true }).click();
  await expect.poll(() => catalogueReads).toEqual(['25', '12']);
  await page
    .locator('.form-dialog-footer')
    .getByRole('button', { name: 'Preview', exact: true })
    .click();
  await expect(page.getByText('Preview your linked capabilities', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Submit for approval', exact: true }).click();
  await expect(page.getByText('Capability saved', { exact: true })).toBeVisible();
  expect(calls.map(c => c.path)).toEqual(['save', 'submit']);
  expect(calls[0].revision).toBe(0);
  expect(calls[1].revision).toBe(1);
  expect(calls[0]).not.toHaveProperty('actorId');
  expect(calls[0]).not.toHaveProperty('reviewerId');
});

test('Add skill defaults to Technical and can select a flat Functional skill by vendor', async ({
  page,
}) => {
  await mockIntake(page);
  await page.route('**/api/capability-submissions/options', route =>
    route.fulfill({ status: 503, json: { error: { message: 'Options unavailable' } } }),
  );
  await page.route('**/api/my-skills/domain-experience', route => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toMatchObject({
        domainId: 'domain-1',
        startOn: '2025-01-01',
        rank: 2,
      });
      return route.fulfill({ json: {} });
    }
    expect(route.request().method()).toBe('GET');
    return route.fulfill({
      json: { canClaim: true, terms: [{ id: 'domain-1', kind: 'DOMAIN', name: 'Testing' }] },
    });
  });
  await page.route('**/api/capability-submissions?view=mine', r =>
    r.fulfill({ json: { records: [] } }),
  );
  const requests: URLSearchParams[] = [];
  await page.route('**/api/my-skills/catalogue?**', route => {
    const query = new URL(route.request().url()).searchParams;
    requests.push(query);
    const functional = query.get('skillType') === 'FUNCTIONAL';
    return route.fulfill({
      json: {
        total: 1,
        skills: [
          functional
            ? {
                ...choice,
                id: '11111111-1111-4111-8111-000000000009',
                name: 'Oracle EPM',
                vendor: 'Oracle',
                category: 'Functional skills',
                skillType: 'FUNCTIONAL',
              }
            : choice,
        ],
      },
    });
  });
  await page.goto('/my-skills');
  await page.getByRole('button', { name: 'Add skill', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add skill', exact: true });
  await expect(dialog.getByLabel('Search related skills')).toBeEnabled();
  await expect(
    dialog.locator('.cap-skill-controls').getByRole('button', { name: 'Add certificate' }),
  ).toHaveCount(0);
  const support = dialog.locator('.cap-skill-support');
  await expect(support.getByRole('button', { name: 'Add certificate', exact: true })).toBeVisible();
  await expect(support.getByRole('button', { name: 'Link existing certificate' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Technical', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect.poll(() => requests.at(-1)?.get('skillType')).toBe('TECHNICAL');
  await dialog.getByRole('button', { name: 'Functional', exact: true }).click();
  await dialog.getByPlaceholder('Search skill or vendor…').fill('Oracle');
  await expect.poll(() => requests.at(-1)?.get('search')).toBe('Oracle');
  await expect.poll(() => requests.at(-1)?.get('skillType')).toBe('FUNCTIONAL');
  await dialog
    .locator('.cap-skill-results')
    .getByRole('button', { name: /Oracle EPM/ })
    .click();
  await expect(page.getByRole('dialog', { name: 'Oracle EPM', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close Oracle EPM' }).click();
  await dialog.getByRole('button', { name: 'Domain', exact: true }).click();
  const domain = dialog.getByRole('region', { name: 'Add domain experience' });
  await domain.getByLabel('Work domain').selectOption('domain-1');
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(
    dialog.locator('.form-dialog-footer').getByRole('button', { name: 'Submit to N+1' }),
  ).toBeVisible();
  await expect(domain.getByRole('button', { name: 'Submit to N+1' })).toHaveCount(0);
  await expect(dialog.getByLabel('Search related skills')).toBeHidden();
  await domain.getByRole('button', { name: 'Back to skills', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Functional', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(dialog.getByPlaceholder('Search skill or vendor…')).toHaveValue('Oracle');
  await expect(dialog.getByRole('button', { name: 'Remove Oracle EPM' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Domain', exact: true }).click();
  await expect(domain.getByLabel('Work domain')).toHaveValue('domain-1');
  await domain.getByLabel('Start date').fill('2025-01-01');
  await domain.getByLabel('Proposed level').selectOption('2');
  await dialog
    .locator('.form-dialog-footer')
    .getByRole('button', { name: 'Submit to N+1' })
    .click();
  await expect(dialog.getByLabel('Search related skills')).toBeVisible();
});

test('returning to Certificates opens the form and filters catalogue matches as you type', async ({
  page,
}) => {
  await mockIntake(page);
  await page.route('**/api/capability-submissions/options', route =>
    route.fulfill({
      json: {
        claims: [],
        certifications: [],
        definitions: [
          {
            id: 'scrum',
            name: 'Scrum Fundamentals',
            provider: 'Scrum Institute',
            category: 'Agile',
          },
          { id: 'azure', name: 'Azure Fundamentals', provider: 'Microsoft', category: 'Cloud' },
        ],
      },
    }),
  );
  await page.goto('/my-skills');
  await page.getByRole('button', { name: 'Add skill', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add skill', exact: true });
  await dialog.getByRole('button', { name: 'Certificates', exact: true }).click();
  const catalogue = dialog.getByRole('combobox', {
    name: 'Choose an approved credential definition',
  });
  await catalogue.fill('sc');
  await expect(dialog.getByRole('option', { name: /Scrum Fundamentals/ })).toBeVisible();
  await expect(dialog.getByRole('option', { name: /Azure Fundamentals/ })).toHaveCount(0);
  await dialog.getByRole('option', { name: /Scrum Fundamentals/ }).click();
  await expect(dialog.getByText(/Your manager must request a catalogue entry/)).toHaveCount(0);
  await expect(catalogue).toHaveValue('Scrum Fundamentals');
  const selectedCertificate = dialog.locator('.cap-selected-cert-card');
  await expect(selectedCertificate).toContainText('Scrum Fundamentals');
  await expect(selectedCertificate).toContainText('Scrum Institute · Agile');
  await expect(
    selectedCertificate.getByRole('button', { name: 'Clear selected certificate' }),
  ).toBeVisible();
  await expect(dialog.getByLabel('Certification name', { exact: true })).toHaveCount(0);
});

test('portfolio add actions open the right step and preserve the linked draft when switching', async ({
  page,
}) => {
  await mockIntake(page);
  await page.route('**/api/capability-submissions?view=mine', r =>
    r.fulfill({ json: { records: [] } }),
  );
  await page.goto('/certifications');
  await expect(page.getByRole('heading', { name: 'Certifications', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Filter credential validity' })).toBeVisible();
  const addCertificate = page
    .getByRole('group', { name: 'Page actions' })
    .getByRole('button', { name: 'Add certificate', exact: true });
  await expect(addCertificate).toHaveClass(/\badmin-primary\b/);
  await addCertificate.click();
  const certificateEntry = page.getByRole('dialog', { name: 'Add certificate', exact: true });
  await expect(
    certificateEntry.getByRole('button', { name: 'Certificates', exact: true }),
  ).toHaveAttribute('aria-current', 'step');
  await certificateEntry
    .getByRole('combobox', { name: 'Choose an approved credential definition' })
    .fill('Unlisted certificate');
  await certificateEntry.getByRole('option', { name: /Enter an unlisted certificate/ }).click();
  await certificateEntry.getByLabel('Certification name').fill('Certificate entered before upload');
  await certificateEntry.getByRole('button', { name: 'Skills', exact: true }).click();
  await certificateEntry.getByRole('button', { name: 'Certificates', exact: true }).click();
  await expect(certificateEntry.getByLabel('Certification name')).toHaveValue(
    'Certificate entered before upload',
  );
  await certificateEntry.getByRole('button', { name: 'Close Add certificate' }).click();
  await page.getByRole('button', { name: 'Discard', exact: true }).click();

  await page.goto('/my-skills');
  await expect(page.getByRole('heading', { name: 'Skills', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add skill', exact: true }).click();
  const composer = page.getByRole('dialog', { name: 'Add skill', exact: true });
  await expect(composer.getByRole('button', { name: 'Skills', exact: true })).toHaveAttribute(
    'aria-current',
    'step',
  );
  await composer
    .locator('.cap-skill-results')
    .getByRole('button', { name: 'SQL Databases' })
    .click();
  const skill = page.getByRole('dialog', { name: 'SQL', exact: true });
  await skill.getByRole('radio', { name: 'Autonomous', exact: true }).check();
  await skill.getByLabel('Experience in months').fill('12');
  await skill.getByRole('button', { name: 'Done', exact: true }).click();

  await composer.getByRole('button', { name: 'Add certificate', exact: true }).click();
  await expect(composer.getByRole('button', { name: 'Certificates', exact: true })).toHaveAttribute(
    'aria-current',
    'step',
  );
  await composer.locator('input[type="file"]').setInputFiles({
    name: 'sql-certificate.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Synthetic proof of SQL certification'),
  });
  await composer
    .getByRole('combobox', { name: 'Choose an approved credential definition' })
    .fill('Synthetic SQL credential');
  await composer.getByRole('option', { name: /Enter an unlisted certificate/ }).click();
  await composer.getByLabel('Certification name').fill('Synthetic SQL credential');
  await composer.getByLabel(/^Issuer/).fill('Example issuer');
  await composer.getByLabel('Category').fill('Databases');
  await composer.getByLabel('Issue date').fill('2026-01-01');
  await composer.getByLabel('Lifetime valid').check();
  await composer.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(composer.locator('.cap-skill-card')).toContainText('Autonomous · 12 mos');
  await composer.getByRole('button', { name: 'Edit SQL' }).click();
  await skill.getByRole('checkbox', { name: 'Synthetic SQL credential', exact: false }).check();
  await skill.getByRole('button', { name: 'Done', exact: true }).click();
  await composer
    .locator('.form-dialog-footer')
    .getByRole('button', { name: 'Preview', exact: true })
    .click();
  await expect(composer.getByRole('list', { name: 'Certificates linked to SQL' })).toContainText(
    'Synthetic SQL credential',
  );
  await composer.getByRole('button', { name: 'Edit certificates', exact: true }).click();
  await expect(composer.getByLabel('Certification name')).toHaveValue('Synthetic SQL credential');
});

test('certification renewal summaries exclude rejected credentials and links still open exact records', async ({
  page,
}) => {
  await mockIntake(page);
  const [approved, rejected] = certificates(ids.person);
  const record = { ...rejected, status: 'REJECTED', expiryDate: '2000-01-01' };
  await page.route('**/api/certifications?**', r =>
    r.fulfill({
      json: {
        records: [approved, record],
        snapshotRevision: 2,
        total: 2,
        page: 1,
        pageSize: 25,
        canManage: true,
        canUploadImage: true,
      },
    }),
  );
  await page.route(`**/api/certifications/${record.id}`, r => r.fulfill({ json: { record } }));
  await page.goto('/certifications');
  await expect(page.getByText('No renewals due in the next 90 days.')).toBeVisible();
  await page.goto(`/certifications?record=${record.id}`);
  const dialog = page.getByRole('dialog', { name: record.certificationName });
  await expect(dialog).toContainText('Not approved');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByText('No renewals due in the next 90 days.')).toBeVisible();
});

test('renewal from either portfolio tab preselects the same approved skill', async ({ page }) => {
  await mockIntake(page);
  const record = { ...certificates(ids.person)[0], expiryDate: '2026-01-31' };
  await page.route('**/api/certifications/' + record.id, route =>
    route.fulfill({ json: { record } }),
  );
  let failOptions = false;
  await page.route('**/api/capability-submissions/options', route =>
    failOptions
      ? route.fulfill({ status: 503, json: { error: { message: 'Options unavailable' } } })
      : route.fulfill({
          json: {
            claims: [{ ...claims[0], status: 'APPROVED', name: claims[0].skillName }],
            certifications: [],
            definitions: [],
          },
        }),
  );
  for (const path of ['/my-skills', '/certifications']) {
    failOptions = path === '/certifications';
    await page.goto(`${path}?renew=${record.id}`);
    const dialog = page.getByRole('dialog', { name: 'Renew certificate', exact: true });
    await dialog.locator('input[type="file"]').setInputFiles({
      name: 'renewal.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Sample renewal proof'),
    });
    await dialog.getByLabel('Issue date').fill('2026-02-01');
    await dialog.getByLabel('Valid till').fill('2027-02-01');
    await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(dialog.locator('.cap-skill-card')).toContainText('SQL');
    await expect(dialog.getByRole('button', { name: 'Save draft', exact: true })).toBeEnabled();
  }
});

test('late skill options keep inherited links on the original certificate only', async ({
  page,
}) => {
  await mockIntake(page);
  const record = {
    ...certificates(ids.person)[0],
    status: 'DRAFT',
    canEdit: true,
    activeSubmissionId: undefined,
    relatedSkills: [
      { id: claims[0].skillId, name: 'SQL' },
      { id: claims[1].skillId, name: 'Pending skill' },
    ],
  };
  await page.route('**/api/certifications/' + record.id, route =>
    route.fulfill({ json: { record } }),
  );
  let release = () => {};
  const waiting = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/capability-submissions/options', async route => {
    await waiting;
    await route.fulfill({ json: { claims, certifications: [], definitions: [] } }).catch(() => {});
  });
  try {
    await page.goto(`/certifications?editRecord=${record.id}`);
    const dialog = page.getByRole('dialog', { name: 'Add certificate', exact: true });
    await dialog.getByRole('button', { name: 'Add another certificate' }).click();
    await dialog
      .getByRole('combobox', { name: 'Choose an approved credential definition' })
      .last()
      .fill('Unrelated credential');
    await dialog.getByRole('option', { name: /Enter an unlisted certificate/ }).click();
    await dialog.getByLabel('Certification name').last().fill('Unrelated credential');
    const saved = page.waitForRequest(
      request =>
        request.url().endsWith('/capability-submissions/intake') && request.method() === 'POST',
    );
    await page.route('**/api/capability-submissions/intake', route =>
      route.fulfill({ json: { revision: 1 } }),
    );
    release();
    await dialog.getByRole('button', { name: 'Save draft', exact: true }).click();
    const payload = (await saved).postDataJSON();
    expect(payload.certifications).toEqual([
      expect.objectContaining({ id: record.id, skillIds: [claims[0].skillId, claims[1].skillId] }),
      expect.objectContaining({
        fields: expect.objectContaining({ certificationName: 'Unrelated credential' }),
        skillIds: [],
      }),
    ]);
    expect(payload.skills.map((skill: { choice: { id: string } }) => skill.choice.id)).toEqual([
      claims[0].skillId,
    ]);
  } finally {
    release();
  }
});

test('personal portfolios fetch only the requested server page and preserve global facets', async ({
  page,
}) => {
  await fixture(page, { role: 'employee', realistic: true });
  const requested: { kind: string; page: number; search: string }[] = [];
  const skills = Array.from({ length: 31 }, (_, i) => ({
    ...claims[0],
    id: `9e105227-8a6c-47aa-b25f-${String(i + 1).padStart(12, '0')}`,
    skillId: `11111111-1111-4111-8111-${String(i + 1).padStart(12, '0')}`,
    skillName: `Portfolio skill ${i + 1}`,
    category: i === 30 ? 'Last category' : 'Databases',
    linkedCertifications: i === 0 ? 1 : 0,
  }));
  const credentials = Array.from({ length: 31 }, (_, i) => ({
    ...certificates(ids.person)[0],
    id: `9e105227-8a6c-47aa-b25f-${String(i + 1).padStart(12, '0')}`,
    certificationName: `Portfolio certificate ${i + 1}`,
    category: i === 30 ? 'Last category' : 'Databases',
  }));
  const summary = {
    total: 31,
    approved: 31,
    pending: 0,
    drafts: 0,
    attention: 0,
    expired: 0,
    soon: 0,
    unlinked: 31,
    history: 0,
    categories: [
      { name: 'Databases', count: 30 },
      { name: 'Last category', count: 1 },
    ],
    levels: [{ rank: 3 }],
  };
  for (const kind of ['skills', 'certifications']) {
    await page.route(
      kind === 'skills' ? '**/api/my-skills?**' : '**/api/certifications?**',
      route => {
        const params = new URL(route.request().url()).searchParams;
        expect(params.get('portfolio')).toBe('1');
        const pageNumber = Number(params.get('page')),
          size = Number(params.get('size')),
          search = params.get('search') ?? '';
        requested.push({ kind, page: pageNumber, search });
        const records = kind === 'skills' ? skills : credentials;
        const filtered = records.filter(
          record =>
            ('skillName' in record ? record.skillName : record.certificationName)
              .toLowerCase()
              .includes(search.toLowerCase()) &&
            (!params.get('id') || params.get('id') === record.id),
        );
        const rows = filtered.slice((pageNumber - 1) * size, pageNumber * size);
        return route.fulfill({
          json: {
            total: filtered.length,
            page: pageNumber,
            pageSize: size,
            portfolioSummary: summary,
            ...(kind === 'skills'
              ? { claims: rows, canClaim: true }
              : {
                  records: rows,
                  snapshotRevision: 1,
                  canManage: true,
                  canUploadImage: true,
                  canReview: false,
                  canSubmitNew: true,
                }),
          },
        });
      },
    );
  }
  await page.goto('/my-skills');
  await expect(page.getByRole('button', { name: 'Skills: 31. Show skills' })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'View supporting certificates for Portfolio skill 1' }),
  ).toBeVisible();
  await expect(page.getByText('Showing 1–10 of 31 skills')).toBeVisible();
  expect(requested.filter(item => item.kind === 'skills').map(item => item.page)).toEqual([1]);
  await page.getByRole('button', { name: 'Next portfolio page' }).click();
  await expect(page.getByText('Showing 11–20 of 31 skills')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search skills' }).fill('Portfolio skill 31');
  await expect(page.getByRole('button', { name: 'Portfolio skill 31', exact: true })).toBeVisible();
  await expect(page.getByText('Showing 1–1 of 1 skill')).toBeVisible();
  await page.goto('/my-skills?claim=' + skills[30].id);
  await expect(page.getByRole('dialog', { name: 'Portfolio skill 31' })).toBeVisible();
  await expect(page.getByText('Showing 1–10 of 31 skills')).toBeVisible();
  await page.goto('/certifications');
  await expect(
    page.getByRole('button', { name: 'Certifications: 31. Show certifications' }),
  ).toBeVisible();
  expect(requested.filter(item => item.kind === 'certifications').map(item => item.page)).toEqual([
    1,
  ]);
  await page.getByRole('button', { name: 'Next portfolio page' }).click();
  await expect(page.getByText('Showing 11–20 of 31 certifications')).toBeVisible();
  await page
    .getByRole('searchbox', { name: 'Search certifications' })
    .fill('Portfolio certificate 31');
  await expect(page.getByRole('listitem', { name: 'Portfolio certificate 31' })).toBeVisible();
  await expect(page.getByText('Showing 1–1 of 1 certification')).toBeVisible();
  await page.getByText('Without linked skills (31)', { exact: true }).click();
  const renewalSummary = page.locator('.cap-renewal-summary');
  await expect(
    renewalSummary.getByRole('button', { name: 'Portfolio certificate 1 Approved', exact: true }),
  ).toBeVisible();
  await renewalSummary.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(
    renewalSummary.getByRole('button', { name: 'Portfolio certificate 11 Approved', exact: true }),
  ).toBeVisible();
});

for (const type of ['TECHNICAL', 'FUNCTIONAL']) {
  test(
    'unlisted skill submission uses the normal approval flow for ' + type,
    async ({ page }, testInfo) => {
      await mockIntake(page);
      await page.route('**/api/my-skills/catalogue?**', route =>
        route.fulfill({ json: { skills: [], total: 0, page: 1, pageSize: 12 } }),
      );
      const saved: any[] = [];
      await page.route('**/api/capability-submissions', route => {
        const body = route.request().postDataJSON();
        saved.push(body.skills[0]);
        return route.fulfill({
          json: {
            id: body.id,
            revision: 1,
            status: 'DRAFT',
            skills: [{ id: body.skills[0].id, revision: 1 }],
            certifications: [],
          },
        });
      });
      await page.route('**/api/capability-submissions/submit', route =>
        route.fulfill({
          json: {
            id: route.request().postDataJSON().id,
            revision: 2,
            status: 'SUBMITTED',
            skills: [],
            certifications: [],
          },
        }),
      );
      await page.goto('/my-skills');
      await page.getByRole('button', { name: 'Add skill', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Add skill', exact: true });
      if (type === 'FUNCTIONAL')
        await dialog.getByRole('button', { name: 'Functional', exact: true }).click();
      const button = dialog.getByRole('button', { name: 'Enter an unlisted skill' });
      await expect(button).toHaveCount(0);
      await dialog.getByRole('textbox', { name: 'Search related skills' }).fill('Missing skill');
      await button.click();
      const skill = page.getByRole('dialog', { name: 'Missing skill' });
      const note = skill.getByText(/Your manager must request/);
      await expect(note).toBeVisible();
      const layout = await note.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const parent = node.parentElement!;
        const style = getComputedStyle(parent);
        return {
          width: node.clientWidth,
          available:
            parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
          lines: range.getClientRects().length,
        };
      });
      expect(layout.width).toBeCloseTo(layout.available, 0);
      if (testInfo.project.name === 'desktop') expect(layout.lines).toBe(1);
      await testInfo.attach('Unlisted skill', {
        body: await skill.screenshot(),
        contentType: 'image/png',
      });
      if (type === 'FUNCTIONAL') await skill.getByLabel('Vendor').fill('Example');
      await skill.getByRole('radio', { name: 'Autonomous', exact: true }).check();
      await skill.getByRole('button', { name: 'Done', exact: true }).click();
      await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
      await expect(dialog.getByText(/Your manager must request/)).toBeVisible();
      await dialog.getByRole('button', { name: 'Submit for approval' }).click();
      await expect(dialog).toBeHidden();
      expect(saved).toHaveLength(1);
      expect(saved[0].skillId).toBe(saved[0].id);
      expect(saved[0].unlisted).toEqual({
        name: 'Missing skill',
        type,
        vendor: type === 'FUNCTIONAL' ? 'Example' : '',
      });
    },
  );
}

test('skill-only preview clears an earlier empty-selection error and submits without a certificate', async ({
  page,
}) => {
  await mockIntake(page);
  await page.route('**/api/capability-submissions?view=mine', route =>
    route.fulfill({ json: { records: [] } }),
  );
  let submitted = false;
  await page.route('**/api/capability-submissions', route => {
    const body = route.request().postDataJSON();
    expect(body.skills).toHaveLength(1);
    expect(body.certifications).toEqual([]);
    return route.fulfill({
      json: {
        id: body.id,
        revision: 1,
        status: 'DRAFT',
        skills: [{ id: body.skills[0].id, revision: 1 }],
        certifications: [],
      },
    });
  });
  await page.route('**/api/capability-submissions/submit', route => {
    const body = route.request().postDataJSON();
    expect(body.skills).toHaveLength(1);
    expect(body.certifications).toEqual([]);
    submitted = true;
    return route.fulfill({
      json: { id: body.id, revision: 2, status: 'SUBMITTED', skills: [], certifications: [] },
    });
  });
  await page.goto('/my-skills');
  await page.getByRole('button', { name: 'Add skill', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add skill', exact: true });
  await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(dialog.locator('.form-dialog-message')).toHaveText(
    'Add at least one skill or certification.',
  );
  await dialog.locator('.cap-skill-results').getByRole('button', { name: 'SQL Databases' }).click();
  const skill = page.getByRole('dialog', { name: 'SQL', exact: true });
  await skill.getByRole('radio', { name: 'Autonomous', exact: true }).check();
  await skill.getByRole('button', { name: 'Done', exact: true }).click();
  await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(dialog.getByText('Preview your linked capabilities')).toBeVisible();
  await expect(dialog.getByText('Add at least one skill or certification.')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Submit for approval', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(submitted).toBe(true);
});
