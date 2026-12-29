import { test, expect, fixture, ids } from './browser-fixture';
import { claims, certificates } from './workforce-data';
import { commonLevels } from '../apps/web/src/proficiency';
import type { Page } from '@playwright/test';

test('a received certification recommendation link works without portfolio access', async ({
  page,
}) => {
  await fixture(page, { role: 'employee' });
  await page.route('**/api/workspace', route =>
    route.fulfill({
      json: {
        person: { id: ids.person, displayName: 'Employee', employeeCode: '100', roles: [] },
        capabilities: {
          ownProfile: true,
          certifications: false,
          receivedCertificationRecommendations: true,
        },
        upcoming: [],
        authentication: 'microsoft',
      },
    }),
  );
  const recommendation = '88888888-8888-4888-8888-000000000099';
  const requested: string[] = [];
  await page.route('**/api/certification-recommendations?**', route => {
    const params = new URL(route.request().url()).searchParams;
    requested.push(params.get('view') ?? '', params.get('id') ?? '');
    return route.fulfill({
      json: {
        items: [
          {
            id: recommendation,
            revision: 1,
            personId: ids.person,
            personName: 'Employee',
            employeeCode: '100',
            senderName: 'Manager',
            certificationName: 'Cloud Architect',
            provider: 'Example',
            category: 'Cloud',
            reason: 'Build cloud architecture skills.',
            credentialUrl: '',
            status: 'PENDING',
            response: '',
            canRespond: false,
            updatedAt: '2026-11-30T10:00:00Z',
          },
        ],
        total: 1,
        page: 1,
        pageSize: 25,
        canSend: false,
      },
    });
  });
  const portfolioReads: string[] = [];
  await page.route('**/api/certifications?**', route => {
    portfolioReads.push(route.request().url());
    return route.fulfill({ status: 403 });
  });
  await page.goto('/certifications?tab=recommendations&recommendation=' + recommendation);
  await expect(page.getByRole('dialog', { name: 'Cloud Architect' })).toBeVisible();
  await expect.poll(() => requested).toEqual(['received', recommendation]);
  expect(portfolioReads).toEqual([]);

  await page.goto('/certifications');
  await expect(page.getByRole('heading', { name: 'Access is not assigned' })).toBeVisible();
  await page.goto('/certifications?tab=recommendations&direction=sent');
  await expect(page.getByRole('heading', { name: 'Access is not assigned' })).toBeVisible();
  expect(requested).toEqual(['received', recommendation]);
});

const submission = '88888888-8888-4888-8888-000000000001';
const submitted = {
  id: submission,
  reviewerId: ids.person,
  revision: 5,
  status: 'SUBMITTED',
  canReroute: true,
  skills: claims.map((s, i) => ({
    ...s,
    name: s.skillName,
    needsReview: i === 0,
    levels: commonLevels(),
    lastUsedTiming: 'ON_OR_BEFORE_TODAY',
  })),
  certifications: certificates(ids.person).map((c, i) => ({
    ...c,
    needsReview: i === 0,
    skillIds: [claims[0].skillId],
  })),
};
async function review(
  page: Page,
  state: { fail?: boolean; competitorWon?: boolean; changedPending?: boolean },
  mode = 'capability-review',
) {
  await fixture(page, { role: 'manager' });
  await page.route('**/api/capability-submissions/' + submission, r =>
    r.fulfill({
      json: state.competitorWon
        ? {
            ...submitted,
            revision: 6,
            status: 'REVIEWED',
            skills: submitted.skills.map(row => ({
              ...row,
              status: 'APPROVED',
              needsReview: false,
            })),
            certifications: submitted.certifications.map(row => ({
              ...row,
              status: 'APPROVED',
              needsReview: false,
            })),
          }
        : state.changedPending
          ? {
              ...submitted,
              revision: submitted.revision + 1,
              skills: submitted.skills.map(row =>
                row.needsReview ? { ...row, revision: row.revision + 1 } : row,
              ),
            }
          : submitted,
    }),
  );
  await page.route('**/api/capability-submissions/' + submission + '/files/**', r =>
    r.fulfill({ json: { items: [] } }),
  );
  const writes: Record<string, any>[] = [];
  await page.route('**/api/capability-submissions/decision', r => {
    writes.push(r.request().postDataJSON());
    return state.fail
      ? r.fulfill({
          status: 409,
          json: {
            error: { message: 'The saved submission version changed. Reload before deciding.' },
          },
        })
      : r.fulfill({ json: { saved: true } });
  });
  await page.goto('/test/e2e/harness.html?fixture=' + mode);
  return writes;
}
test('manager can request a skill correction and a new credential without deciding the claim', async ({
  page,
}) => {
  const decisions = await review(page, {});
  const credential = submitted.certifications[0];
  let catalogueStatus = 'UNLISTED';
  await page.route('**/api/capability-submissions/' + submission, route =>
    route.fulfill({
      json: {
        ...submitted,
        certifications: submitted.certifications.map((item, index) =>
          index ? item : { ...item, catalogueStatus },
        ),
      },
    }),
  );
  await page.reload();
  const certificate = page.getByRole('radiogroup', {
    name: 'Decision for ' + credential.certificationName,
  });
  await certificate.getByRole('radio', { name: 'Approve', exact: true }).click();
  await expect(page.getByText(/This certificate is not in the approved catalogue/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Save approval decisions/ })).toHaveCount(0);
  const skill = submitted.skills[0];
  const writes: any[] = [];
  await page.route('**/api/business/workflow/masters?**', route =>
    route.fulfill({
      json: {
        revision: 1,
        page: 1,
        pageSize: 25,
        skillTotal: 1,
        providerTotal: 1,
        certificationTotal: 0,
        skills: [
          {
            id: skill.skillId,
            name: skill.name,
            category: skill.category,
            description: 'Catalogue description',
            active: true,
          },
        ],
        certifications: [],
        providers: [{ id: 'issuer', name: credential.provider, active: true }],
      },
    }),
  );
  await page.route('**/api/business/workflow/preview', route => {
    const command = route.request().postDataJSON();
    return route.fulfill({
      json: { receipt: 'receipt', command, details: command.payload, revision: 1 },
    });
  });
  await page.route('**/api/business/workflow', route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: 'request' } });
  });
  const row = page
    .locator('article')
    .filter({ has: page.getByRole('radiogroup', { name: 'Decision for SQL' }) });
  await row.getByRole('radio', { name: 'Request changes', exact: true }).click();
  const note = row.getByRole('textbox', { name: /Feedback notes/ });
  await note.fill('Keep this review note');
  for (const [index, item] of [skill, credential].entries()) {
    const scope = index ? page.locator('.form-dialog-footer') : row;
    await scope.getByRole('button', { name: 'Request catalogue amendment' }).click();
    const dialog = page.getByRole('dialog', {
      name: index ? 'Add certification' : 'Amend technical skill',
    });
    await expect(dialog.getByLabel(/^Name/)).toHaveValue(
      index ? credential.certificationName : skill.name,
    );
    await expect(dialog.getByLabel(/^Category/)).toHaveValue(item.category);
    if (index) await expect(dialog.getByLabel(/^Provider/)).toHaveValue('issuer');
    await dialog.getByRole('button', { name: 'Preview request' }).click();
    await page.getByRole('button', { name: 'Submit amendment request' }).click();
    await expect(note).toHaveValue('Keep this review note');
  }
  expect(
    writes.map(write => [write.operation, write.payload.type, write.payload.targetId]),
  ).toEqual([
    ['PROPOSE', 'SKILL', skill.skillId],
    ['PROPOSE', 'CERTIFICATION', null],
  ]);
  expect(decisions).toHaveLength(0);
  await expect(page.getByText(/Request already pending/)).toBeVisible();
  const footer = page.locator('.form-dialog-footer');
  await expect(footer.getByRole('button', { name: 'Request catalogue amendment' })).toHaveCount(0);
  const check = footer.getByRole('button', { name: 'Check amendment status' });
  catalogueStatus = 'SUBMITTED';
  await check.click();
  await expect(note).toHaveValue('Keep this review note');
  await expect(page.getByText(/Request already pending/)).toBeVisible();
  await certificate.getByRole('radio', { name: 'Reject', exact: true }).click();
  await expect(footer.getByRole('button', { name: /Save approval decisions/ })).toBeVisible();
  await certificate.getByRole('radio', { name: 'Approve', exact: true }).click();
  catalogueStatus = 'LISTED';
  await check.click();
  await expect(note).toHaveValue('Keep this review note');
  await footer.getByRole('button', { name: /Save approval decisions/ }).click();
  await expect(page.getByText('Approval decision confirmed')).toBeVisible();
  expect(decisions).toHaveLength(1);
  expect(decisions[0].decisions.map((item: any) => item.action)).toEqual([
    'REQUEST_CHANGES',
    'APPROVE',
  ]);
});
test('manager requests an unlisted skill before the combined approval', async ({ page }) => {
  const decisions = await review(page, {});
  const skill = submitted.skills[0];
  let catalogueStatus = 'UNLISTED';
  await page.route('**/api/capability-submissions/' + submission, route =>
    route.fulfill({
      json: {
        ...submitted,
        skills: submitted.skills.map((item, index) =>
          index
            ? item
            : {
                ...item,
                catalogueStatus,
                unlisted: { name: item.name, type: 'TECHNICAL', vendor: '' },
              },
        ),
      },
    }),
  );
  await page.reload();
  const decision = page.getByRole('radiogroup', { name: 'Decision for ' + skill.name });
  await decision.getByRole('radio', { name: 'Approve', exact: true }).click();
  await expect(page.getByText(/This skill is missing/)).toBeVisible();
  const credential = submitted.certifications[0];
  const writes: any[] = [];
  await page.route('**/api/business/workflow/masters?**', route =>
    route.fulfill({
      json: {
        revision: 1,
        page: 1,
        pageSize: 25,
        skillTotal: 0,
        providerTotal: 1,
        certificationTotal: 0,
        skills: [],
        certifications: [],
        providers: [{ id: 'issuer', name: credential.provider, active: true }],
      },
    }),
  );
  await page.route('**/api/business/workflow/preview', route => {
    const command = route.request().postDataJSON();
    return route.fulfill({
      json: { receipt: 'receipt', command, details: command.payload, revision: 1 },
    });
  });
  await page.route('**/api/business/workflow', route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: 'request' } });
  });
  const footer = page.locator('.form-dialog-footer');
  await footer.getByRole('button', { name: 'Request catalogue amendment' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add technical skill' });
  await expect(dialog.getByLabel(/^Name/)).toHaveValue(skill.name);
  await dialog.getByLabel(/^Description/).fill('New skill for this role');
  await dialog.getByRole('button', { name: 'Preview request' }).click();
  await page.getByRole('button', { name: 'Submit amendment request' }).click();
  await expect(page.getByText(/Request already pending/)).toBeVisible();
  expect(writes[0].payload.targetId).toBeNull();
  await expect(footer.getByRole('button', { name: /Save approval decisions/ })).toHaveCount(0);
  catalogueStatus = 'LISTED';
  await footer.getByRole('button', { name: 'Check amendment status' }).click();
  await expect(footer.getByRole('button', { name: /Save approval decisions/ })).toBeEnabled();
  expect(decisions).toHaveLength(0);
});

test('manager review: change requests require notes and approvals can be saved without them', async ({
  page,
}) => {
  const writes = await review(page, {}),
    save = page.getByRole('button', { name: 'Save approval decisions (2)', exact: true });
  const sql = page
    .locator('article')
    .filter({ has: page.getByRole('radiogroup', { name: 'Decision for SQL' }) });
  await sql.getByRole('radio', { name: 'Request changes', exact: true }).click();
  await save.click();
  await expect(page.locator('.form-dialog-message').getByRole('alert')).toContainText(
    'Add feedback for each rejection or change request.',
  );
  expect(writes).toHaveLength(0);
  await sql
    .getByRole('textbox', { name: /Feedback notes/ })
    .fill('Add the execution-plan example and distinguish your contribution.');
  await expect(
    page.getByRole('radiogroup', { name: 'Decision for Power BI', exact: true }),
  ).toHaveCount(0);
  await save.click();
  await expect(page.getByText('Approval decision confirmed', { exact: true })).toBeVisible();
  const confirmation = page.getByRole('dialog', { name: 'Approval decision confirmed' });
  await expect(confirmation).toContainText('Approved (1)');
  await expect(confirmation).toContainText('Changes requested (1)');
  await expect(confirmation).toContainText('SQL');
  await confirmation.getByRole('button', { name: 'Done' }).click();
  await expect(confirmation).toBeHidden();
  expect(writes).toHaveLength(1);
  expect(writes[0].revision).toBe(5);
  expect(writes[0].decisions.map((d: any) => [d.kind, d.action, d.revision])).toEqual([
    ['SKILL', 'REQUEST_CHANGES', 3],
    ['CERTIFICATION', 'APPROVE', 2],
  ]);
  expect(writes[0].decisions[1].feedback).toBe('');
});
test('manager review: stale write shows conflict and retains notes without false success', async ({
  page,
}) => {
  const state = { fail: true },
    writes = await review(page, state);
  await page
    .getByRole('textbox', { name: /Feedback notes/ })
    .nth(0)
    .fill('Query work needs one more example.');
  await page
    .getByRole('textbox', { name: /Feedback notes/ })
    .nth(1)
    .fill('Credential details reviewed.');
  await page.getByRole('button', { name: 'Save approval decisions (2)', exact: true }).click();
  await expect(page.locator('.form-dialog-message').getByRole('alert')).toContainText(
    'submission version changed',
  );
  await expect(page.getByRole('textbox', { name: /Feedback notes/ }).nth(0)).toHaveValue(
    'Query work needs one more example.',
  );
  await expect(page.getByText('Approval decision confirmed', { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Save approval decisions (2)', exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Refresh request', exact: true })).toBeEnabled();
  expect(writes).toHaveLength(1);
});
test('manager review: a concurrent winning decision is displayed after the stale save', async ({
  page,
}) => {
  const state = { fail: true, competitorWon: false };
  const writes = await review(page, state);
  const save = page.getByRole('button', { name: 'Save approval decisions (2)' });
  await expect(save).toBeEnabled();
  state.competitorWon = true;
  await save.click();
  await expect(page.getByText('Decision recorded', { exact: true })).toBeVisible();
  await expect(save).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: /Feedback notes/ })).toHaveCount(0);
  expect(writes).toHaveLength(1);
});
test('manager review requires a fresh decision on a changed item while keeping untouched notes', async ({
  page,
}) => {
  const state = { fail: true, changedPending: false };
  const writes = await review(page, state);
  const sql = page.getByRole('radiogroup', { name: 'Decision for SQL' });
  await sql.getByRole('radio', { name: 'Approve', exact: true }).press('ArrowLeft');
  await expect(sql.getByRole('radio', { name: 'Reject', exact: true })).toBeFocused();
  const notes = page.getByRole('textbox', { name: /Feedback notes/ });
  await notes.nth(0).fill('More evidence needed.');
  await notes.nth(1).fill('Issuer details checked.');
  state.changedPending = true;
  const save = page.getByRole('button', { name: 'Save approval decisions (2)' });
  await save.click();
  await expect(sql.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(save).toBeDisabled();
  await expect(notes.nth(1)).toHaveValue('Issuer details checked.');
  state.fail = false;
  await sql.getByRole('radio', { name: 'Reject', exact: true }).check();
  await notes.nth(0).fill('Updated evidence still insufficient.');
  await save.click();
  await expect
    .poll(() => writes.map(write => [write.decisions[0].action, write.decisions[0].revision]))
    .toEqual([
      ['REJECT', 3],
      ['REJECT', 4],
    ]);
});

test('an exact legacy link opens the authorized certificate approval and a conflict refreshes the queue', async ({
  page,
}) => {
  await fixture(page, { role: 'manager', realistic: true });
  const record = { ...certificates(ids.person)[0], canReview: true, status: 'SUBMITTED' };
  let revision = record.revision;
  const writes: number[] = [];
  await page.route('**/api/certifications?**', route =>
    route.fulfill({
      json: {
        page: 1,
        pageSize: 25,
        total: 1,
        records: [{ ...record, revision }],
        canReview: true,
      },
    }),
  );
  await page.route('**/api/certifications', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    writes.push(route.request().postDataJSON().revision);
    if (writes.length > 1) return route.fulfill({ json: { saved: true } });
    revision++;
    return route.fulfill({
      status: 409,
      json: { error: { message: 'Certification revision changed.' } },
    });
  });
  await page.goto(`/certifications?tab=queue&certification=${record.id}`);
  const dialog = page.getByRole('dialog', { name: 'Open certification approval' });
  const approve = dialog.getByRole('button', { name: 'Approve', exact: true });
  await approve.click();
  await expect(approve).toBeDisabled();
  await dialog.getByRole('button', { name: 'Refresh approval queue' }).click();
  await page.getByRole('button', { name: 'Open certification approval', exact: true }).click();
  await approve.click();
  await expect.poll(() => writes).toEqual([record.revision, record.revision + 1]);
});
test('certification search can be cleared after zero results and notification links ignore the filter', async ({
  page,
}) => {
  await fixture(page, { role: 'manager', realistic: true });
  const record = { ...certificates(ids.person)[0], canReview: true, status: 'SUBMITTED' };
  await page.route('**/api/certifications?**', route => {
    const params = new URL(route.request().url()).searchParams;
    const pageNumber = Number(params.get('page'));
    const filtered = Boolean(params.get('search'));
    return route.fulfill({
      json: {
        page: pageNumber,
        pageSize: 1,
        total: filtered ? 0 : 2,
        records: filtered ? [] : [pageNumber === 1 ? { ...record, id: ids.person } : record],
        canReview: true,
      },
    });
  });
  await page.route('**/api/notifications', route =>
    route.fulfill({
      json: {
        personId: ids.person,
        items: [
          {
            id: 'approval-needed',
            at: new Date().toISOString(),
            title: 'Certification approval requested',
            body: 'A certification is ready for approval.',
            href: '/skill-reviews?certification=' + record.id,
            actionLabel: 'Open certification approval',
          },
        ],
      },
    }),
  );
  await page.goto('/skill-reviews');
  const search = page.getByRole('searchbox', { name: 'Search employee or certification' });
  await search.fill('no-match');
  await expect(page.getByText('No matching certifications')).toBeVisible();
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await page.getByRole('link', { name: 'Open certification approval' }).click();
  const dialog = page.getByRole('dialog', { name: 'Open certification approval' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /close/i }).click();
  await expect(search).toHaveValue('no-match');
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(
    page.getByRole('button', { name: 'Open certification approval', exact: true }),
  ).toBeVisible();
});

test('certification recommendation: search and select inside each picker', async ({ page }) => {
  await fixture(page, { role: 'manager' });
  await page.route('**/api/certification-recommendations/analytics', route =>
    route.fulfill({ json: { canRecommend: true, categories: [] } }),
  );
  await page.route('**/api/certification-recommendations?**', route =>
    route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20, canSend: true } }),
  );
  await page.route('**/api/certification-recommendations/people?**', route =>
    route.fulfill({
      json: { people: [{ id: ids.person, name: 'Aditi Menon', employeeCode: 'EMP-1042' }] },
    }),
  );
  await page.route('**/api/capability-submissions/catalogue?**', route =>
    route.fulfill({
      json: {
        total: 21,
        pageSize: 10,
        credentials: [
          {
            id: 'oracle-sql',
            name: 'Oracle Database SQL',
            provider: 'Oracle',
            category: 'Databases',
          },
          ...Array.from({ length: 9 }, (_, index) => ({
            id: 'fixture-' + index,
            name: 'Catalogue certificate ' + (index + 1),
            provider: 'Fixture issuer',
            category: 'Cloud',
          })),
        ],
      },
    }),
  );
  await page.goto('/skill-reviews?tab=recommendations');
  await page.getByRole('button', { name: 'Recommend a certification' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Recommend a certification' });
  const report = dialog.getByRole('combobox', { name: 'Direct report' });
  const catalogue = dialog.getByRole('combobox', { name: 'Certification catalogue' });
  const [reportBox, catalogueBox] = await Promise.all([
    report.boundingBox(),
    catalogue.boundingBox(),
  ]);
  expect(reportBox).not.toBeNull();
  expect(catalogueBox).not.toBeNull();
  if (page.viewportSize()!.width > 600) {
    expect(catalogueBox!.x).toBeGreaterThan(reportBox!.x);
    expect(catalogueBox!.y).toBe(reportBox!.y);
  } else {
    expect(catalogueBox!.x).toBe(reportBox!.x);
    expect(catalogueBox!.y).toBeGreaterThan(reportBox!.y + reportBox!.height);
  }
  await expect(dialog.getByRole('textbox', { name: /Certification name/ })).toBeHidden();
  await expect(dialog.getByRole('textbox', { name: 'Credential information link' })).toBeHidden();
  await report.fill('1042');
  await expect(dialog.getByRole('option', { name: /Aditi Menon.*EMP-1042/ })).toBeVisible();
  await report.press('ArrowDown');
  await report.press('Enter');
  await expect(report).toHaveValue('Aditi Menon');
  const reason = dialog.getByRole('textbox', { name: /Why are you recommending it/ });
  const closedDialog = (await dialog.boundingBox())!;
  const closedReason = (await reason.boundingBox())!;
  await catalogue.fill('Oracle');
  const results = dialog.getByRole('listbox', { name: 'Certification catalogue' });
  await expect(results.getByRole('option')).toHaveCount(10);
  await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeVisible();
  expect(await dialog.boundingBox()).toEqual(closedDialog);
  expect(await reason.boundingBox()).toEqual(closedReason);
  expect(await results.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  const body = (await dialog.locator('.form-dialog-body').boundingBox())!;
  const panel = (await results.locator('..').boundingBox())!;
  expect(panel.y).toBeGreaterThanOrEqual(body.y);
  expect(panel.y + panel.height).toBeLessThanOrEqual(body.y + body.height);
  await dialog.getByRole('option', { name: /Oracle Database SQL.*Databases/ }).click();
  await expect(catalogue).toHaveValue('Oracle Database SQL');
  await dialog.getByText('Edit certification details', { exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: /Certification name/ })).toHaveValue(
    'Oracle Database SQL',
  );
  await expect(dialog.getByRole('textbox', { name: 'Issuer' })).toHaveValue('Oracle');
  await catalogue.click();
  await catalogue.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
});

test('employee history: view-only snapshots show saved proficiency and can reroute only the approved record set', async ({
  page,
}) => {
  const writes = await review(page, {}, 'capability-history');
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Save approval decisions/ })).toHaveCount(0);
  await expect(page.getByText(/Experienced/).first()).toBeVisible();
  await page.route('**/api/capability-submissions/reroute', r => {
    writes.push(r.request().postDataJSON());
    return r.fulfill({ json: { saved: true } });
  });
  await page.getByRole('button', { name: 'Send to current manager', exact: true }).click();
  await expect(
    page.getByText('Request sent to your current manager.', { exact: true }),
  ).toBeVisible();
  expect(writes[0].revision).toBe(5);
  expect(writes[0].skills).toHaveLength(3);
  expect(writes[0]).not.toHaveProperty('managerId');
});
