import { test, expect, fixture, ids } from './browser-fixture';
import type { Page } from '@playwright/test';
const skill = '11111111-1111-4111-8111-000000000001',
  scope = '99999999-9999-4999-8999-000000000001';
const context = {
  hierarchy: [
    {
      id: '90000000-0000-4000-8000-000000000001',
      kind: 'DELIVERY_UNIT',
      name: 'India Delivery',
      parentId: null,
    },
    {
      id: '90000000-0000-4000-8000-000000000002',
      kind: 'PORTFOLIO',
      name: 'Financial Services',
      parentId: '90000000-0000-4000-8000-000000000001',
    },
    {
      id: '90000000-0000-4000-8000-000000000003',
      kind: 'DEPARTMENT',
      name: 'Northstar Bank',
      parentId: '90000000-0000-4000-8000-000000000002',
    },
  ],
  actorId: ids.person,
  revision: 4,
  asOf: '2026-11-05T03:30:00Z',
  canView: true,
  canExport: true,
  canManage: false,
  canAmend: false,
  canMatch: true,
  personalBaseline: true,
  scopes: [
    {
      id: scope,
      kind: 'PROJECT',
      scopeId: scope,
      label: 'Customer Insights Modernisation',
      effect: 'ALLOW',
      bundle: 'BUSINESS_OPERATIONS',
    },
  ],
};
const data = {
  context,
  summary: { employees: 2, skilled: 2, certified: 1, pending: 1, expired: 1, expiring: 0 },
  coverage: [
    { id: skill, label: 'SQL', category: 'Databases', holders: 1, rank: 3 },
    { id: skill, label: 'SQL', category: 'Databases', holders: 1, rank: 2 },
  ],
  coverageComplete: true,
  credentialCoverage: [
    {
      id: skill,
      name: 'Oracle SQL',
      issuer: 'Oracle',
      category: 'Databases',
      reviewedHolders: 1,
      currentHolders: 1,
      expiredHolders: 0,
    },
  ],
  uncataloguedCredentials: [
    {
      name: 'Power BI',
      issuer: 'Microsoft',
      reviewedHolders: 1,
      currentHolders: 0,
      expiredHolders: 1,
    },
  ],
  categories: [{ label: 'Databases', value: 2 }],
  comparisons: [
    {
      id: scope,
      label: 'Customer Insights Modernisation',
      kind: 'PROJECT',
      employees: 2,
      skilled: 2,
      certified: 1,
    },
  ],
  distribution: [{ label: 'Oracle', value: 1 }],
  expiry: [{ label: 'Expired', value: 1 }],
  activity: [{ label: '2026-11', submissions: 2, decisions: 1 }],
  rows: [
    {
      id: ids.person,
      employee: 'Aditi Menon',
      employeeCode: 'EMP-1042',
      project: 'Customer Insights Modernisation',
      reviewedSkills: 1,
      currentCertifications: 1,
      primaryCapability: 'SQL',
      department: 'Analytics',
    },
  ],
  total: 1,
  page: 1,
  pageSize: 25,
};
async function analytics(page: Page, state: { failure?: number }, queries: URLSearchParams[]) {
  await fixture(page, { role: 'admin' });
  await page.route('**/api/business/context', r => r.fulfill({ json: context }));
  await page.route('**/api/business/dashboard?**', r => {
    const q = new URL(r.request().url()).searchParams;
    queries.push(q);
    const rows =
      q.get('dataset') === 'people' || !q.get('dataset')
        ? data.rows
        : [
            {
              id: skill,
              name: 'SQL',
              employee: 'Aditi Menon',
              employeeCode: 'EMP-1042',
              status: 'APPROVED',
              rank: 3,
              updatedAt: '2026-11-04T10:00:00Z',
              validity: 'CURRENT',
              canViewFiles: false,
            },
          ];
    return state.failure
      ? r.fulfill({
          status: state.failure,
          json: { error: { message: 'Current scope access is unavailable' } },
        })
      : r.fulfill({ json: { ...data, rows, page: Number(q.get('page') ?? 1) } });
  });
  await page.route('**/api/business/export?**', r =>
    r.fulfill({ contentType: 'text/csv', body: 'employee,skill\nAditi Menon,SQL' }),
  );
  await page.route('**/api/business/report?**', r => r.fulfill({ json: data }));
  await page.goto('/test/e2e/harness.html?fixture=analytics');
}

function aditiRecord(page: Page) {
  return page.getByRole('row', { includeHidden: true }).filter({
    has: page.getByRole('cell', { name: 'EMP-1042', exact: true, includeHidden: true }),
  });
}

test('domain analytics combines optional filters within the current scope', async ({ page }) => {
  await analytics(page, {}, []);
  const domainId = '88df366a-63ce-4b2e-8c52-bf5220577a9d';
  const industryId = '88df366a-63ce-4b2e-8c52-bf5220577a9e';
  const requests: URLSearchParams[] = [];
  await page.route('**/api/business/domain-experience?**', route => {
    const query = new URL(route.request().url()).searchParams;
    requests.push(query);
    return route.fulfill({
      json: {
        total: 31,
        terms: [
          { id: domainId, kind: 'DOMAIN', name: 'Business Analysis' },
          { id: industryId, kind: 'INDUSTRY', name: 'Healthcare' },
        ],
        rows: [
          {
            employee: 'Aditi Menon',
            employeeCode: 'EMP-1042',
            domain: 'Business Analysis',
            rank: 3,
            months: 38,
            latestOn: '2026-09-01',
            industries: [{ name: 'Healthcare' }],
          },
        ],
      },
    });
  });
  await page.getByRole('combobox', { name: 'Scope filter' }).selectOption(scope);
  await page
    .getByRole('navigation', { name: 'Analytics views' })
    .getByRole('button', { name: 'Domain experience' })
    .click();
  const analyticsPanel = page.getByRole('region', { name: 'Domain experience analytics' });
  await expect(
    page
      .getByRole('region', { name: 'Workforce Analytics Filters' })
      .getByText('More filters', { exact: true }),
  ).toBeHidden();
  await expect(analyticsPanel.getByLabel('Approved skill')).toBeHidden();
  await analyticsPanel.getByText('More filters', { exact: true }).click();
  const domain = analyticsPanel.getByRole('combobox', { name: 'Work domain', exact: true });
  await domain.fill('business');
  await domain.press('ArrowDown');
  await domain.press('Enter');
  await expect(domain).toHaveValue('Business Analysis');
  const industry = analyticsPanel.getByRole('combobox', { name: 'Industry', exact: true });
  await industry.fill('heal');
  await expect(analyticsPanel.getByRole('button', { name: 'Apply filters' })).toBeDisabled();
  await analyticsPanel.getByRole('option', { name: 'Healthcare', exact: true }).click();
  await analyticsPanel.getByLabel('Approved skill').fill('Oracle EPM');
  await analyticsPanel.getByLabel('Skill type').selectOption('FUNCTIONAL');
  await analyticsPanel.getByLabel('Skill vendor').fill('Oracle');
  await analyticsPanel.getByLabel('Minimum years').fill('3');
  await analyticsPanel.getByLabel('Sort by').selectOption('recent');
  await analyticsPanel.getByRole('button', { name: 'Apply filters' }).click();
  await expect
    .poll(() => Object.fromEntries(requests.at(-1) ?? []))
    .toMatchObject({
      scopeId: scope,
      domainId,
      industryId,
      skill: 'Oracle EPM',
      minMonths: '36',
      sort: 'recent',
      skillType: 'FUNCTIONAL',
      vendor: 'Oracle',
    });
  await expect(analyticsPanel.getByText('3 yr 2 mo')).toBeVisible();
  await expect(
    analyticsPanel.getByRole('table', { name: 'Approved domain experience' }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(() => {
    window.addEventListener(
      'assistant-context-request',
      event => {
        document.body.dataset.testAnalyticsFilters = JSON.stringify(
          (event as CustomEvent).detail.analyticsFilters,
        );
      },
      { once: true },
    );
  });
  await analyticsPanel.getByLabel('Skill vendor').fill('Unapplied vendor');
  await analyticsPanel.getByRole('button', { name: 'Ask Genie about domain experience' }).click();
  await expect
    .poll(async () =>
      JSON.parse((await page.locator('body').getAttribute('data-test-analytics-filters')) ?? '{}'),
    )
    .toMatchObject({
      view: 'domain-experience',
      scopeId: scope,
      skillType: 'FUNCTIONAL',
      vendor: 'Oracle',
      minMonths: '36',
      domainId,
      industryId,
    });
  await page.keyboard.press('Escape');
  await analyticsPanel.getByRole('button', { name: 'Next', exact: true }).click();
  await expect.poll(() => requests.at(-1)?.get('page')).toBe('2');
  await page.getByRole('combobox', { name: 'Scope filter' }).selectOption('');
  await expect
    .poll(() => ({
      ...Object.fromEntries(requests.at(-1) ?? []),
      scopeId: requests.at(-1)?.get('scopeId'),
    }))
    .toMatchObject({
      domainId,
      industryId,
      skill: 'Oracle EPM',
      minMonths: '36',
      sort: 'recent',
      page: '1',
      scopeId: null,
    });
  await analyticsPanel.getByRole('button', { name: 'Clear filters' }).click();
  await expect.poll(() => requests.at(-1)?.get('industryId')).toBeNull();
  await expect(industry).toHaveValue('');
});

test('employee card opens beside the employee name and retains the Analytics scope', async ({
  page,
}) => {
  await analytics(page, {}, []);
  const requests: URLSearchParams[] = [];
  await page.route('**/api/business/people/EMP-1042/card?**', route => {
    const query = new URL(route.request().url()).searchParams;
    requests.push(query);
    return route.fulfill({
      json: {
        profile: { name: 'Aditi Menon', employeeCode: 'EMP-1042', reportingManager: 'Maya Singh' },
        rows:
          query.get('dataset') === 'skills'
            ? [
                {
                  id: skill,
                  name: 'SQL',
                  chartRank: 3,
                  status: 'APPROVED',
                  submittedAt: '2026-11-04',
                },
              ]
            : [{ id: skill, name: 'Oracle SQL', status: 'APPROVED', validity: 'CURRENT' }],
        total: 1,
        page: 1,
        pageSize: 25,
      },
    });
  });
  await page.getByRole('combobox', { name: 'Scope filter' }).selectOption(scope);
  await page
    .getByRole('navigation', { name: 'Analytics views' })
    .getByRole('button', { name: 'People & records' })
    .click();
  const opener = page.getByRole('button', { name: 'View employee card for Aditi Menon' });
  await expect(opener).toHaveAttribute('aria-haspopup', 'dialog');
  await opener.focus();
  await page.keyboard.press('Enter');
  const card = page.getByRole('dialog', { name: 'Aditi Menon' });
  await expect(card.getByText('Maya Singh')).toBeVisible();
  const skills = card.getByRole('list', { name: 'Skill claims' });
  await expect(skills.getByRole('heading', { name: 'SQL' })).toBeVisible();
  await expect(card.getByText('Experienced', { exact: true })).toBeVisible();
  await expect(card.getByText('4 Nov 2026')).toBeVisible();
  const certifications = card.getByRole('button', { name: 'Certifications' });
  await certifications.click();
  await expect(certifications).toHaveAttribute('aria-pressed', 'true');
  await expect(card.getByText('Oracle SQL', { exact: true })).toBeVisible();
  expect(
    await card
      .getByRole('region', { name: 'Aditi Menon content' })
      .evaluate(body => body.scrollWidth <= body.clientWidth),
  ).toBe(true);
  expect(requests.map(q => q.get('dataset'))).toEqual(['skills', 'certifications']);
  expect(requests.every(q => q.get('scopeId') === scope)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await expect(opener).toBeFocused();
});
test('analytics: scope, chart perspectives, dataset filters and export use the current query', async ({
  page,
}) => {
  const queries: URLSearchParams[] = [];
  await analytics(page, {}, queries);
  const views = page.getByRole('navigation', { name: 'Analytics views' });
  await expect(views.getByRole('button', { name: 'Overview', exact: true })).toBeVisible();
  const scopeFilter = page.getByRole('combobox', { name: 'Scope filter' });
  const hierarchyFilter = page.getByRole('combobox', { name: 'Organization hierarchy filter' });
  await expect(hierarchyFilter).toBeVisible();
  if (page.viewportSize()!.width > 850) {
    const scopeBox = (await scopeFilter.boundingBox())!;
    const hierarchyBox = (await hierarchyFilter.boundingBox())!;
    const searchBox = (await page.getByPlaceholder('Search employee or code…').boundingBox())!;
    expect(Math.abs(hierarchyBox.y - scopeBox.y)).toBeLessThan(1);
    expect(Math.abs(hierarchyBox.y - searchBox.y)).toBeLessThan(1);
  }
  await scopeFilter.selectOption(scope);
  await expect.poll(() => queries.at(-1)?.get('scopeId')).toBe(scope);
  await hierarchyFilter.selectOption('90000000-0000-4000-8000-000000000002');
  await expect
    .poll(() => queries.at(-1)?.get('hierarchyId'))
    .toBe('90000000-0000-4000-8000-000000000002');
  await views.getByRole('button', { name: 'Skill coverage', exact: true }).click();
  await page.getByLabel('Coverage skill type').selectOption('FUNCTIONAL');
  await page.getByLabel('Coverage vendor').fill('Oracle');
  await expect
    .poll(() => Object.fromEntries(queries.at(-1) ?? []))
    .toMatchObject({
      skillType: 'FUNCTIONAL',
      vendor: 'Oracle',
    });
  await page.getByLabel('Coverage skill type').selectOption('');
  await page.getByLabel('Coverage vendor').fill('');
  await expect(
    page.getByRole('button', {
      name: 'SQL, Experienced: 1 approved holders',
      exact: true,
    }),
  ).toBeVisible();
  await views.getByRole('button', { name: 'Certificates & renewals', exact: true }).click();
  await expect(page.getByRole('cell').filter({ hasText: 'Oracle SQL' }).first()).toBeVisible();
  await views.getByRole('button', { name: 'People & records', exact: true }).click();
  await expect(aditiRecord(page).getByText('Aditi Menon', { exact: true })).toBeVisible();
  const filters = page.locator('.bo-record-filters');
  await filters.getByRole('combobox', { name: 'Dataset', exact: true }).selectOption('skills');
  await filters
    .getByRole('combobox', { name: 'Approval status', exact: true })
    .selectOption('APPROVED');
  await expect.poll(() => queries.at(-1)?.get('status')).toBe('APPROVED');
  expect(queries.at(-1)?.get('scopeId')).toBe(scope);
  expect(queries.at(-1)?.get('hierarchyId')).toBe('90000000-0000-4000-8000-000000000002');
  await filters
    .getByRole('combobox', { name: 'Dataset', exact: true })
    .selectOption('certifications');
  await filters.getByRole('combobox', { name: 'Validity', exact: true }).selectOption('EXPIRED');
  await expect.poll(() => queries.at(-1)?.get('validity')).toBe('EXPIRED');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV', exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);
  await filters.getByRole('combobox', { name: 'Dataset', exact: true }).selectOption('submissions');
  await expect.poll(() => queries.at(-1)?.get('dataset')).toBe('submissions');
});
test('analytics: denied query clears loaded employee rows and retry reloads current authorized data', async ({
  page,
}) => {
  const state: { failure?: number } = {},
    queries: URLSearchParams[] = [];
  await analytics(page, state, queries);
  await page
    .getByRole('navigation', { name: 'Analytics views' })
    .getByRole('button', { name: 'People & records', exact: true })
    .click();
  const record = aditiRecord(page);
  await expect(record.getByText('Aditi Menon', { exact: true })).toBeVisible();
  state.failure = 403;
  await page.getByRole('combobox', { name: 'Scope filter' }).selectOption(scope);
  await expect(
    page.getByRole('alert').filter({
      has: page.getByRole('button', { name: 'Retry query', exact: true }),
    }),
  ).toContainText('Current scope access is unavailable');
  await expect(record).toHaveCount(0);
  state.failure = undefined;
  await page.getByRole('button', { name: 'Retry query', exact: true }).click();
  await expect(record.getByText('Aditi Menon', { exact: true })).toBeVisible();
});
