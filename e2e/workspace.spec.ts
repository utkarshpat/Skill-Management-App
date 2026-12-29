import { test, expect, fixture, ids, type State } from './browser-fixture';
import { certificates, people, plan, request as workforceRequest } from './workforce-data';

test('employee can safely retry a dated domain experience submission', async ({ page }) => {
  await fixture(page, { role: 'employee', realistic: true });
  await page.route('**/api/capability-submissions/options', route =>
    route.fulfill({
      status: 503,
      json: { error: { message: 'Capability options temporarily unavailable.' } },
    }),
  );
  const domainId = '1b69a841-5b6a-4cb1-a18f-cd84fa755d01';
  const industryId = '1b69a841-5b6a-4cb1-a18f-cd84fa755d02';
  const terms = [
    { id: domainId, kind: 'DOMAIN', name: 'Business Analysis' },
    { id: industryId, kind: 'INDUSTRY', name: 'Healthcare' },
  ];
  const entries: Record<string, unknown>[] = [
    {
      id: 'old',
      domain: 'Project delivery',
      startOn: '2019-01-01',
      endOn: '2020-01-01',
      rank: 2,
      status: 'REJECTED',
    },
    {
      id: 'recent',
      domain: 'Quality engineering',
      startOn: '2024-01-01',
      rank: 3,
      status: 'SUBMITTED',
    },
  ];
  let firstIntent: string | undefined;
  await page.route('**/api/me', route =>
    route.fulfill({ json: { profile: { id: ids.person, ...people.employee } } }),
  );
  await page.route('**/api/my-skills/domain-experience', route => {
    if (route.request().method() === 'GET')
      return route.fulfill({ json: { canClaim: true, terms, entries } });
    const submitted = route.request().postDataJSON();
    expect(submitted).toMatchObject({
      domainId,
      industryId,
      startOn: '2021-01-01',
      endOn: '2023-06-01',
      rank: 3,
    });
    expect(submitted.intentId).toMatch(/^[0-9a-f-]{36}$/i);
    if (!firstIntent) {
      firstIntent = submitted.intentId;
      entries.push({
        ...submitted,
        domain: 'Business Analysis',
        industry: 'Healthcare',
        id: firstIntent,
        revision: 1,
        status: 'SUBMITTED',
      });
      return route.fulfill({
        status: 503,
        json: { error: { message: 'The save response was interrupted.' } },
      });
    }
    expect(submitted.intentId).toBe(firstIntent);
    return route.fulfill({ json: { id: firstIntent } });
  });
  await page.goto('/my-skills');
  await page.getByRole('button', { name: 'Add skill', exact: true }).click();
  const composer = page.getByRole('dialog', { name: 'Add skill', exact: true });
  await expect(
    composer
      .locator('p[role="alert"]')
      .filter({ hasText: 'Capability options temporarily unavailable.' }),
  ).toBeVisible();
  await composer
    .getByRole('group', { name: 'Skill type' })
    .getByRole('button', { name: 'Domain', exact: true })
    .click();
  const dialog = composer.getByRole('region', { name: 'Add domain experience' });
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await dialog.getByLabel('Work domain').selectOption(domainId);
  await dialog.getByLabel('Industry (optional)').selectOption(industryId);
  await dialog.getByLabel('Start date').fill('2021-01-01');
  await dialog.getByLabel('End date (blank if ongoing)').fill('2023-06-01');
  await dialog.getByLabel('Proposed level').selectOption('3');
  await composer.getByRole('button', { name: 'Technical', exact: true }).click();
  await expect(dialog).toBeHidden();
  await composer.getByRole('button', { name: 'Domain', exact: true }).click();
  await expect(dialog.getByLabel('Work domain')).toHaveValue(domainId);
  await expect(dialog.getByLabel('Start date')).toHaveValue('2021-01-01');
  const submit = composer.getByRole('button', { name: 'Submit to N+1' });
  await submit.click();
  await expect(dialog.getByText('The save response was interrupted.', { exact: true })).toHaveCount(
    1,
  );
  await submit.click();
  await expect(dialog).toBeHidden();
  await expect(composer).toBeHidden();
  await page.goto('/profile');
  const region = page.getByRole('region', { name: 'Domain experience', exact: true });
  await expect(region.getByRole('button', { name: 'Add experience' })).toHaveCount(0);
  await expect(region.getByText('Business Analysis · Healthcare', { exact: true })).toHaveCount(1);
  await expect(region).toContainText('SUBMITTED');
  await expect(
    region.getByRole('list', { name: 'Experience timeline' }).getByRole('heading'),
  ).toHaveText(['Quality engineering', 'Business Analysis · Healthcare', 'Project delivery']);
});

for (const committed of [false, true]) {
  test(`an unconfirmed bulk assignment recovers after reload when the receipt is ${committed ? 'committed' : 'absent'}`, async ({
    page,
  }) => {
    await fixture(page, { role: 'admin' });
    const person = {
      id: ids.person,
      displayName: 'Aditi Menon',
      employeeCode: '710902',
      active: true,
      roleIds: [] as string[],
    };
    const role = { id: 'template-1', name: 'Delivery Support' };
    let revision = 1,
      receiptReads = 0;
    const writes: unknown[] = [];
    await page.route('**/api/access?summary=1', route =>
      route.fulfill({
        json: {
          revision,
          currentPerson: person,
          authentication: 'microsoft',
          people: [],
          roles: [],
          audit: [],
          catalogue: [],
          presets: [],
          canManageUsers: true,
          canViewSkills: true,
          canViewAudit: true,
        },
      }),
    );
    await page.route('**/api/access/assignments?**', route =>
      route.fulfill({
        json: { revision, people: [person], roles: [role], total: 1, departments: [] },
      }),
    );
    await page.route('**/api/access/assignments/preview', route =>
      route.fulfill({
        json: {
          receipt: 'reviewed-receipt',
          roles: [role],
          impacts: [
            {
              personId: person.id,
              displayName: person.displayName,
              employeeCode: person.employeeCode,
              beforeRoleIds: [],
              afterRoleIds: [role.id],
              changes: [],
              unsupportedAssignments: [],
            },
          ],
        },
      }),
    );
    await page.route('**/api/access/assignments/receipt?**', route => {
      receiptReads++;
      if (committed && receiptReads === 1)
        return route.fulfill({ status: 503, json: { error: { message: 'Status unavailable' } } });
      return route.fulfill({ json: { committed, ...(committed ? { savedCount: 1 } : {}) } });
    });
    await page.route('**/api/access/assignments', route => {
      writes.push(route.request().postDataJSON());
      if (writes.length === 1) {
        if (committed) {
          person.roleIds = [role.id];
          revision++;
        }
        return route.fulfill({
          status: 503,
          json: { error: { message: 'Connection interrupted' } },
        });
      }
      person.roleIds = [role.id];
      revision++;
      return route.fulfill({ json: { savedCount: 1 } });
    });
    await page.goto('/access?view=assignments');
    await page.getByRole('button', { name: 'Edit assignments', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Assign Delivery Support to Aditi Menon' }).check();
    await page.getByRole('button', { name: 'Save assignments', exact: true }).click();
    const preview = page.getByRole('dialog', { name: 'Preview template assignments' });
    await preview.getByRole('button', { name: 'Confirm assignments' }).click();
    await expect(preview.getByRole('button', { name: 'Retry or check save status' })).toBeEnabled();
    await expect(preview.getByRole('button', { name: 'Back to edit' })).toBeDisabled();
    await preview.getByRole('button', { name: 'Check later' }).click();
    await expect(preview).toBeHidden();
    await page.getByRole('button', { name: 'Review pending save' }).click();
    await expect(preview).toBeVisible();
    await page.reload();
    await expect(
      preview.getByText('A previous save of 1 assignments was interrupted.', { exact: false }),
    ).toBeVisible();
    await preview.getByRole('button', { name: 'Retry or check save status' }).click();
    await expect(preview).toBeHidden();
    expect(receiptReads).toBe(2);
    expect(writes).toHaveLength(committed ? 1 : 2);
    if (!committed) expect(writes[0]).toEqual(writes[1]);
  });
}

for (const role of ['employee', 'manager', 'admin'] as const) {
  test(`${role}: own profile, navigation and keyboard account menu`, async ({ page }) => {
    await fixture(page, { role });
    await page.route('**/api/me', route =>
      route.fulfill({
        json: {
          profile: {
            id: ids.person,
            ...people[role],
            organization: 'Aster Analytics',
            status: 'ACTIVE',
            organizationDetails: {
              workspace: 'Aster Analytics',
              placementStatus: 'ASSIGNED',
              deliveryUnit: 'India Delivery',
              portfolio: 'Financial Services',
              department: 'Northstar Bank',
              team: 'Analytics Platform',
              managerStatus: 'ASSIGNED',
              managerName: 'Maya Rao',
            },
            completeness: {
              filled: 5,
              total: 6,
              status: 'INCOMPLETE',
              items: [{ key: 'primaryCapability', label: 'Primary capability', state: 'MISSING' }],
            },
          },
        },
      }),
    );
    let accessReads = 0;
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/effective-access') accessReads++;
    });
    await page.goto('/profile');
    await expect(
      page.getByRole('heading', { name: people[role].displayName, exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Effective access/i)).toHaveCount(0);
    const organization = page.getByRole('region', { name: 'Organization and reporting' });
    const experience = page.getByRole('region', { name: 'Domain experience', exact: true });
    const completeness = page.getByRole('region', { name: 'Profile completeness' });
    await expect(organization.getByRole('heading', { name: 'Business role' })).toBeVisible();
    await expect(completeness).toContainText('5 of 6 required fields complete.');
    // The profile entrance translates the whole page. Read all cards in one
    // browser frame so their relative positions share the same animation offset.
    const [organizationBox, experienceBox, completenessBox] = await organization
      .or(experience)
      .or(completeness)
      .evaluateAll(cards =>
        cards.map(card => {
          const { x, y, width, height } = card.getBoundingClientRect();
          return { x, y, width, height };
        }),
      );
    expect(completenessBox.y).toBeGreaterThan(
      Math.max(organizationBox.y + organizationBox.height, experienceBox.y + experienceBox.height),
    );
    if (page.viewportSize()!.width > 850) {
      expect(Math.abs(experienceBox.y - organizationBox.y)).toBeLessThan(1);
      expect(experienceBox.x).toBeGreaterThanOrEqual(organizationBox.x + organizationBox.width);
      expect(
        Math.abs(
          completenessBox.width - (experienceBox.x + experienceBox.width - organizationBox.x),
        ),
      ).toBeLessThan(1);
    } else {
      expect(experienceBox.y).toBeGreaterThan(organizationBox.y + organizationBox.height);
    }
    const menu = page.getByRole('button', { name: 'Account menu for ' + people[role].displayName });
    await expect(page.getByRole('region', { name: 'Account menu', exact: true })).toBeHidden();
    await menu.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('region', { name: 'Account menu', exact: true })).toBeHidden();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBeTruthy();
    expect(accessReads).toBe(0);
  });
}
test('sidebar uses slim theme scrollbars in light and dark mode', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 450 });
  await fixture(page, { role: 'admin' });
  await page.goto('/profile');
  const sidebar = page.locator('.sidebar-scroll');
  await expect(sidebar).toBeVisible();
  const readScrollbar = () =>
    sidebar.evaluate(element => {
      const thumb = getComputedStyle(element, '::-webkit-scrollbar-thumb');
      return {
        width: getComputedStyle(element, '::-webkit-scrollbar').width,
        thumb: thumb.backgroundImage,
        nativeColor: getComputedStyle(element).scrollbarColor,
        thumbInset: thumb.borderLeftWidth,
        thumbClip: thumb.backgroundClip,
      };
    });
  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  const dark = await readScrollbar();
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  const light = await readScrollbar();
  expect(light.width).toBe('6px');
  expect(dark.width).toBe('6px');
  expect(light.thumb).toContain('linear-gradient');
  expect(dark.thumb).toContain('linear-gradient');
  expect(dark.thumb).not.toBe(light.thumb);
  expect(light.nativeColor).toBe('auto');
  expect(dark.nativeColor).toBe('auto');
  expect(light.thumbInset).toBe('2px');
  expect(dark.thumbInset).toBe('2px');
  expect(light.thumbClip).toBe('content-box');
  expect(dark.thumbClip).toBe('content-box');
});

test('collapsed desktop navigation keeps named icons and restores the full mobile drawer', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await fixture(page, { role: 'admin' });
  await page.goto('/access?view=overview');
  const sidebar = page.locator('.desktop-sidebar');
  const dashboard = sidebar.getByRole('button', { name: 'Dashboard', exact: true });
  const expand = sidebar.getByRole('button', { name: 'Expand sidebar' });
  const collapse = sidebar.getByRole('button', { name: 'Collapse sidebar' });
  const brandImage = sidebar.getByRole('link', { name: 'SkillEDGE' }).locator('img');
  await expect(brandImage).toHaveAttribute('src', '/brand/skilledge-lockup.webp');
  await expect(brandImage).toHaveJSProperty('naturalWidth', 1000);
  await expect(dashboard).toHaveAttribute('aria-current', 'page');
  const expandedWidth = (await sidebar.boundingBox())!.width;
  const expandedToggle = (await collapse.boundingBox())!;
  await collapse.press('Enter');
  await expect(expand).toBeFocused();
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  expect((await sidebar.boundingBox())!.width).toBeLessThan(expandedWidth / 2);
  const collapsedToggle = (await expand.boundingBox())!;
  expect(collapsedToggle.y).toBe(expandedToggle.y);
  expect(collapsedToggle.x).toBeLessThan(expandedToggle.x);
  await expect(brandImage).toHaveAttribute('src', '/brand/skilledge-mark.webp');
  await expect(brandImage).toHaveJSProperty('naturalWidth', 256);
  await expect(brandImage).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(brandImage).toHaveCSS('border-top-color', 'rgb(212, 165, 53)');
  await expect(dashboard).toHaveAttribute('title', 'Dashboard');
  await expect(dashboard.locator('span')).toBeHidden();
  await expect(sidebar.getByRole('link', { name: 'My profile' }).locator('span')).toBeHidden();
  await expect(sidebar.getByRole('button', { name: 'Reorder Dashboard' })).toHaveCount(0);
  await page.reload();
  await expect(expand).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  const drawer = page.getByRole('dialog', { name: 'Workspace navigation' });
  await expect(drawer.getByText('Dashboard', { exact: true })).toBeVisible();
  await expect(drawer.getByRole('link', { name: 'SkillEDGE' }).locator('img')).toHaveAttribute(
    'src',
    '/brand/skilledge-lockup.webp',
  );
  await page.setViewportSize({ width: 1280, height: 850 });
  await expand.click();
  await expect(collapse).toHaveAttribute('aria-expanded', 'true');
  await expect(dashboard.locator('span')).toBeVisible();
  const people = sidebar.getByRole('button', { name: 'People & Access', exact: true });
  await people.press('Enter');
  await expect(people).toHaveAttribute('aria-current', 'page');
  await expect(expand).toBeVisible();
  await expand.click();
  await sidebar.getByRole('link', { name: 'My profile' }).click();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(expand).toBeVisible();
});

test('navigation drawer keeps focus and toasts across the tablet breakpoint', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 850 });
  await fixture(page, { role: 'employee' });
  await page.goto('/profile');
  await page.getByRole('button', { name: 'Open navigation' }).click();
  const drawer = page.getByRole('dialog', { name: 'Workspace navigation' });
  await expect(drawer).toBeVisible();
  await page.setViewportSize({ width: 760, height: 850 });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Close navigation' }).focus();
  await page.keyboard.press('Shift+Tab');
  expect(await drawer.evaluate(element => element.contains(document.activeElement))).toBe(true);
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('app-toast', {
        detail: { kind: 'info', message: 'Drawer notification' },
      }),
    ),
  );
  await expect(drawer.getByText('Drawer notification', { exact: true })).toBeVisible();
  await expect(page.getByText('Drawer notification', { exact: true })).toHaveCount(1);
  await page.setViewportSize({ width: 900, height: 850 });
  await expect(drawer).toHaveCount(0);
  await expect(page.getByText('Drawer notification', { exact: true })).toBeVisible();
});
test('workspace error stops spinner; retry recovers and sign out ends session', async ({
  page,
}) => {
  const state: State = { role: 'employee', failure: 500 };
  await fixture(page, state);
  await page.goto('/profile');
  await expect(page.getByRole('heading', { name: 'Workspace unavailable' })).toBeVisible();
  await expect(page.locator('.session-loading')).toHaveCount(0);
  state.failure = undefined;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(
    page.getByRole('heading', { name: people.employee.displayName, exact: true }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Account menu for ' + people.employee.displayName })
    .click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\?signin=signed-out$/);
  await page.reload();
  await expect(page.getByText('You’ve signed out of SkillEDGE.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue with Microsoft' })).toBeVisible();
});
test('signed-out page waits for a click while a clean new tab starts SSO', async ({
  page,
  context,
}) => {
  await context.route('**/api/auth/config', route =>
    route.fulfill({
      json: {
        enabled: true,
        tenantId: ids.tenant,
        webClientId: ids.api,
        apiClientId: ids.api,
        cookieSession: true,
        backendSignIn: true,
        sessionActive: false,
      },
    }),
  );
  await context.route('**/api/auth/login?*', route =>
    route.fulfill({ contentType: 'text/html', body: '<title>Microsoft sign-in</title>' }),
  );
  await page.goto('/?signin=signed-out');
  await page.reload();
  await expect(page.getByText('You’ve signed out of SkillEDGE.')).toBeVisible();
  const tab = await context.newPage();
  await tab.goto('/profile');
  await expect(tab).toHaveURL(/\/api\/auth\/login\?mode=silent&returnTo=%2Fprofile$/);
  await page.getByRole('button', { name: 'Continue with Microsoft' }).click();
  await expect(page).toHaveURL(/\/api\/auth\/login\?mode=default&returnTo=%2F$/);
});
test('one Microsoft button retries a failed sign-in with account selection', async ({ page }) => {
  await page.route('**/api/auth/config', route =>
    route.fulfill({
      json: {
        enabled: true,
        tenantId: ids.tenant,
        webClientId: ids.api,
        apiClientId: ids.api,
        cookieSession: true,
        backendSignIn: true,
        sessionActive: false,
      },
    }),
  );
  await page.route('**/api/auth/login?*', route =>
    route.fulfill({ contentType: 'text/html', body: '<title>Microsoft sign-in</title>' }),
  );
  await page.goto('/profile?signin=failed');
  const card = page.getByRole('region', { name: /^(Welcome back|SkillEDGE)$/ });
  const signIn = card.getByRole('button', { name: 'Continue with Microsoft' });
  await expect(card.getByRole('button')).toHaveCount(1);
  const login = page.waitForRequest(
    request => new URL(request.url()).pathname === '/api/auth/login',
  );
  await signIn.click();
  const params = new URL((await login).url()).searchParams;
  expect(params.get('mode')).toBe('choose');
  expect(params.get('returnTo')).toBe('/profile');
});
test('unprovisioned identity card: verified IDs, no overflow, retry after activation', async ({
  page,
}) => {
  const state: State = { role: 'employee', failure: 403, pending: true };
  await fixture(page, state);
  await page.goto('/profile');
  await expect(page.getByRole('heading', { name: 'Your access is not set up yet' })).toBeVisible();
  await expect(page.getByText(ids.person, { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBeTruthy();
  state.failure = undefined;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(
    page.getByRole('heading', { name: people.employee.displayName, exact: true }),
  ).toBeVisible();
});
test('generic errors never display identity-binding instructions', async ({ page }) => {
  await fixture(page, { role: 'employee', failure: 500 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Workspace unavailable' })).toBeVisible();
  await expect(page.getByText(/identity is verified/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
});
test('failed sign out on recovery card shows feedback and permits retry', async ({ page }) => {
  await fixture(page, { role: 'employee', failure: 500 });
  await page.goto('/profile');
  await expect(page.getByRole('heading', { name: 'Workspace unavailable' })).toBeVisible();
  await page.evaluate(() => {
    (window as any).__syntheticSignoutFailure = true;
  });
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByText('Sign out could not finish. Please try again.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeEnabled();
  await page.evaluate(() => {
    (window as any).__syntheticSignoutFailure = false;
  });
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Continue with Microsoft' })).toBeVisible();
});
test('unknown route offers working return without pretending to be dashboard', async ({ page }) => {
  await fixture(page, { role: 'employee' });
  await page.goto('/unknown-synthetic');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Return to your workspace' })).toHaveAttribute(
    'href',
    '/workspace',
  );
});
test('picker: external value, deselection, selection, search and retry controls', async ({
  page,
}) => {
  await fixture(page, { role: 'employee' });
  await page.goto('/test/e2e/harness.html?fixture=picker');
  await page.getByRole('button', { name: 'Load existing value' }).click();
  await expect(
    page.getByRole('radio', { name: 'Associate certifications', exact: true }),
  ).toBeChecked();
  await expect(page.getByRole('button', { name: 'Remove Existing certificate' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove Existing certificate' }).click();
  await expect(page.getByText('0/20 selected')).toBeVisible();
  await page.getByRole('checkbox').check();
  await expect(page.getByText('1/20 selected')).toBeVisible();
  await page.getByRole('radio', { name: 'No associated certifications' }).check();
  await expect(page.getByRole('searchbox')).toHaveCount(0);
});
test('amendments: approver starts at type selection and can edit Provider', async ({ page }) => {
  await fixture(page, { role: 'admin' });
  let masterReads = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/business/workflow/masters') masterReads++;
  });
  await page.goto('/test/e2e/harness.html?fixture=business');
  const create = page.getByRole('button', { name: 'Add catalogue entry' });
  await expect(create).toBeEnabled();
  expect(masterReads).toBe(0);
  await create.click();
  await expect(page.getByRole('heading', { name: 'What would you like to change?' })).toBeVisible();
  await page.getByRole('button', { name: 'Provider', exact: true }).click();
  await page.getByRole('button', { name: /Update an existing entry/ }).click();
  await page.getByRole('combobox').selectOption('issuer');
  expect(masterReads).toBe(1);
  await page.getByRole('button', { name: /Next: entry details/ }).click();
  await expect(page.getByText('Update provider: Synthetic issuer')).toBeVisible();
});

test('catalogue tabs share page actions and admins review pending amendments', async ({ page }) => {
  await fixture(page, { role: 'admin' });
  await page.route('**/api/skills/experience-catalogue', route =>
    route.fulfill({ json: { terms: [], requests: [], canDecide: true } }),
  );
  await page.route('**/api/business/workflow/amendments?**', route =>
    route.fulfill({
      json: {
        page: 1,
        pageSize: 25,
        total: 1,
        canApprove: true,
        rows: [
          {
            id: 'request-1',
            type: 'SKILL',
            employee: 'Manager',
            status: 'SUBMITTED',
            revision: 1,
            definition: { name: 'Data Quality' },
            reason: 'New skill',
          },
        ],
      },
    }),
  );
  await page.goto('/skills');
  const actions = page.getByRole('group', { name: 'Page actions' });
  const tabs = page.getByRole('navigation', { name: 'Catalogue sections' });
  await expect(actions.getByRole('button', { name: 'Add skill' })).toBeVisible();
  await expect(actions.getByRole('button', { name: 'Add certification' })).toHaveCount(0);
  await tabs.getByRole('button', { name: 'Certifications' }).click();
  await expect(actions.getByRole('button', { name: 'Add certification' })).toBeEnabled();
  await expect(actions.getByRole('button', { name: 'Bulk action' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add skill' })).toHaveCount(0);
  await tabs.getByRole('button', { name: 'Domains & industries' }).click();
  await expect(actions.getByRole('button', { name: 'Add term' })).toBeVisible();
  await tabs.getByRole('button', { name: 'Amendments' }).click();
  await expect(actions.getByRole('button', { name: 'Refresh requests' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'New catalogue request' })).toHaveCount(0);
  await expect(page.getByText('Pending admin approval')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open approval' })).toBeVisible();
});

test('the domain catalogue groups searchable terms and places Amendments last', async ({
  page,
}) => {
  await fixture(page, { role: 'admin' });
  await page.route('**/api/skills/experience-catalogue', route =>
    route.fulfill({
      json: {
        canDecide: true,
        terms: [
          { id: 'testing', kind: 'DOMAIN', name: 'Software Testing' },
          { id: 'retail', kind: 'INDUSTRY', name: 'Retail' },
        ],
      },
    }),
  );
  await page.goto('/skills?tab=experience');
  const tabs = page.getByRole('navigation', { name: 'Catalogue sections' });
  await expect(tabs.getByRole('button')).toHaveText([
    'Skills',
    'Certifications',
    'Domains & industries',
    'Amendments',
  ]);
  const catalogue = page.getByRole('region', { name: 'Domain and industry catalogue' });
  await expect(catalogue.getByText('Software Testing', { exact: true })).toBeVisible();
  await catalogue.getByRole('searchbox').fill('retail');
  await expect(catalogue.getByText('Retail', { exact: true })).toBeVisible();
  await expect(catalogue.getByText('Software Testing', { exact: true })).toBeHidden();
  await expect(catalogue.getByText('No matching terms.')).toBeVisible();
  await expect(
    catalogue.getByRole('heading', { name: 'Pending catalogue requests' }),
  ).toBeVisible();
});

test('review search and category keep the assigned approvals workbench visible', async ({
  page,
}) => {
  await fixture(page, { role: 'manager' });
  await page.goto('/test/e2e/harness.html?fixture=reviews');
  await expect(page.getByRole('region', { name: 'Assigned skill approvals' })).toBeVisible();
  await page
    .getByRole('searchbox', { name: 'Search approvals by employee or skill' })
    .fill('Synthetic');
  await expect(page.getByRole('region', { name: 'Assigned skill approvals' })).toBeVisible();
  await page.getByLabel('Approval category').selectOption('Synthetic');
  await expect(page.getByRole('region', { name: 'Assigned skill approvals' })).toBeVisible();
});

test('workforce: employee filters delivered skills and reads approval feedback', async ({
  page,
}) => {
  await fixture(page, { role: 'employee', realistic: true });
  await page.goto('/my-skills');
  await expect(page.getByRole('button', { name: 'View SQL claim' })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search skills', exact: true }).fill('Python');
  await expect(page.getByRole('button', { name: 'View SQL claim' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit Python draft' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear portfolio filters' }).click();
  await page.getByRole('button', { name: 'View SQL claim' }).click();
  await expect(
    page.getByText('Rohan confirmed the query optimisation and data-quality work.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
});

test('workforce: learning plan pause and resume persist through refreshed reads', async ({
  page,
}) => {
  const state: State = { role: 'employee', realistic: true, mutations: [] };
  await fixture(page, state);
  await page.goto('/learning');
  await expect(page.getByRole('heading', { name: plan.title, exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  expect(state.mutations?.map(x => x.action)).toEqual(['PAUSE', 'RESUME']);
  expect(state.mutations?.map(x => [x.id, x.revision])).toEqual([
    [plan.id, 2],
    [plan.id, 3],
  ]);
  await page.getByRole('button', { name: 'Continue learning', exact: true }).click();
  await expect(page.getByPlaceholder('What did you learn? What needs more practice?')).toHaveValue(
    'Compare joins using representative transaction data.',
  );
  await page
    .getByPlaceholder('What did you learn? What needs more practice?')
    .fill('Used partitioned window functions to compare monthly customer totals.');
  await page.getByRole('button', { name: 'Save session', exact: true }).click();
  await expect(page.getByText('Session saved. Completion is logged separately.')).toBeVisible();
  expect(state.mutations?.at(-1)).toMatchObject({
    planId: plan.id,
    taskId: plan.tasks[1].id,
    revision: 1,
    minutes: 40,
    notes: 'Used partitioned window functions to compare monthly customer totals.',
  });
  await page.getByRole('button', { name: 'Resources', exact: true }).click();
  await expect(page.getByRole('link', { name: 'SQL window functions reference' })).toHaveAttribute(
    'href',
    /learn.microsoft.com/,
  );
});

test('workforce: employee opens workshop request with the correct reporting manager', async ({
  page,
}) => {
  const state: State = { role: 'employee', realistic: true, mutations: [] };
  await fixture(page, state);
  await page.goto('/requests');
  await page.getByRole('button', { name: 'Open REQ-2026-0142' }).click();
  await expect(
    page.getByRole('heading', { name: workforceRequest.title, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('definition').filter({ hasText: people.manager.displayName }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel request', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start work', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Post comment' })).toBeDisabled();
  await page
    .getByLabel('Your comment', { exact: true })
    .fill('The workshop exercises match our customer reporting queries.');
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(
    page.getByText('The workshop exercises match our customer reporting queries.', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Cancel request', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Confirm cancellation' })).toBeDisabled();
  await page
    .getByLabel('Cancellation reason', { exact: true })
    .fill('The delivery team has arranged an internal SQL workshop.');
  await page.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(page.getByRole('button', { name: 'Cancel request', exact: true })).toHaveCount(0);
  await expect(
    page.getByText('The delivery team has arranged an internal SQL workshop.', { exact: true }),
  ).toBeVisible();
  expect(state.mutations?.map(x => [x.action, x.revision])).toEqual([
    ['COMMENT', 1],
    ['CANCEL', 2],
  ]);
});

test('workforce: expired reviewed credential remains visible with renewal context', async ({
  page,
}) => {
  await fixture(page, { role: 'employee', realistic: true });
  await page.goto('/certifications');
  await page.getByText('1 need attention', { exact: true }).click();
  await page.getByRole('button', { name: /Microsoft Power BI Data Analyst.*Expired/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Credential ID: MS-PL300-1042', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/^Expired.*2026-07-10$/)).toBeVisible();
  await expect(
    dialog.getByText('Credential details reviewed by Rohan Mehta.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
});

test('separate sidebar destinations show only their portfolio type and retain status filters', async ({
  page,
}) => {
  await fixture(page, { role: 'employee', realistic: true });
  let skillsReads = 0,
    certificateReads = 0;
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/my-skills') skillsReads++;
    if (path === '/api/certifications') certificateReads++;
  });
  const records = certificates(ids.person);
  await page.route('**/api/capability-submissions?**', route =>
    route.fulfill({ json: { records: [] } }),
  );
  let failCertificateReads = true;
  await page.route('**/api/certifications?**', route => {
    if (failCertificateReads)
      return route.fulfill({
        status: 503,
        json: { error: { message: 'Certification service temporarily unavailable.' } },
      });
    return route.fulfill({
      json: {
        snapshotRevision: 1,
        records: [
          ...records,
          {
            ...records[0],
            id: '66666666-6666-4666-8666-000000000003',
            certificationName: 'Pending AWS credential',
            status: 'SUBMITTED',
          },
        ],
        total: 3,
        page: 1,
        pageSize: 25,
        canManage: true,
      },
    });
  });
  await page.goto('/my-skills');
  const pending = page.getByRole('listitem', { name: 'Pending AWS credential' });
  const skill = page.getByRole('button', { name: 'View SQL claim' });
  await expect(skill).toBeVisible();
  expect(certificateReads).toBe(0);
  await expect(pending).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Portfolio type' })).toHaveCount(0);
  const chips = page.getByRole('group', { name: 'Status quick filters' });
  await chips.getByRole('button', { name: /^Needs action/ }).click();
  await expect(skill).toHaveCount(0);
  await chips.getByRole('button', { name: /^Approved/ }).click();
  await expect(pending).toHaveCount(0);
  await expect(skill).toBeVisible();
  await page.getByRole('button', { name: 'Clear portfolio filters' }).click();
  const priorSkillsReads = skillsReads;
  if (page.viewportSize()!.width < 600)
    await page.getByRole('button', { name: 'Open navigation' }).click();
  const sidebar = page.locator('nav[aria-label="Personal workspace sections"]:visible');
  await expect(sidebar.getByRole('link', { name: 'Skills', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await sidebar.getByRole('link', { name: 'Certifications', exact: true }).click();
  await expect(page).toHaveURL(/\/certifications$/);
  await expect(page.getByRole('heading', { name: 'Certifications', exact: true })).toBeVisible();
  const certificateError = page
    .locator('section[role="alert"]')
    .filter({ hasText: 'Certification service temporarily unavailable.' });
  await expect(certificateError).toBeVisible();
  await expect(page.getByRole('region', { name: 'My certifications portfolio' })).toHaveCount(0);
  failCertificateReads = false;
  await certificateError.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(pending).toBeVisible();
  expect(skillsReads).toBe(priorSkillsReads);
  await expect(skill).toHaveCount(0);
  const expired = page.getByRole('listitem', { name: 'Microsoft Power BI Data Analyst' });
  await expect(expired.getByText('Expired', { exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: /^Pending:.*Filter pending items/ }).click();
  await expect(pending).toBeVisible();
  await expect(expired).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
});

test('admin home opens the dashboard, catalogue marks the active destination, and unavailable tabs explain access', async ({
  page,
}) => {
  await fixture(page, { role: 'admin', businessAdministration: false });
  await page.goto('/');
  await expect(page).toHaveURL(/\/access\?view=overview$/);
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await page.goto('/access?view=profiles');
  await expect(page.getByRole('heading', { name: 'Access is not assigned' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Return to your workspace' })).toBeVisible();
  const mobile = page.viewportSize()!.width < 600;
  if (mobile) await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('button', { name: 'Skill catalogue', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Skill catalogue', exact: true })).toBeVisible();
  if (mobile) await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(page.getByRole('button', { name: 'Skill catalogue', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.getByRole('link', { name: 'SkillEDGE' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  if (mobile) await expect(page.getByRole('dialog', { name: 'Workspace navigation' })).toBeHidden();
});

test('admin dashboard counts the built-in templates and displays readable domain activity', async ({
  page,
}) => {
  await fixture(page, { role: 'admin' });
  await page.route('**/api/access/audit?**', route =>
    route.fulfill({
      json: {
        items: [
          {
            revision: 1,
            action: 'domain-experience.submitted',
            at: '2026-12-18T12:00:00Z',
            actorId: ids.person,
            targetId: 'experience',
            actorName: 'Aditi Menon',
            targetName: 'Healthcare · Aditi Menon',
          },
        ],
        nextCursor: null,
        hasMore: false,
      },
    }),
  );
  await page.goto('/access?view=overview');
  const metric = page.locator('.metric-card').filter({ hasText: 'Templates' });
  await expect(metric.locator('strong')).toHaveText('3');
  await expect(
    page.getByText('Domain experience sent for approval', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Healthcare · Aditi Menon', { exact: true })).toBeVisible();
  await metric.click();
  await expect(page.getByRole('heading', { name: '3 templates', exact: true })).toBeVisible();
});

test('request history closes record actions and preserves the filtered inbox page', async ({
  page,
}) => {
  await fixture(page, { role: 'employee', realistic: true });
  const a = { ...workforceRequest, reference: 'INC-1', kind: 'INCIDENT', title: 'First incident' };
  const b = {
    ...a,
    id: '44444444-4444-4444-8444-000000000002',
    reference: 'INC-2',
    title: 'Second incident',
  };
  const rows = [a, b];
  await page.route('**/api/workflows?**', route => {
    const query = new URL(route.request().url()).searchParams;
    const current = Number(query.get('page'));
    return route.fulfill({
      json: {
        items: [rows[current - 1]],
        total: 2,
        page: current,
        pageSize: 1,
        summary: { total: 2, submitted: 2, myTotal: 2, assignedTotal: 2 },
      },
    });
  });
  for (const record of rows) {
    await page.route('**/api/workflows/' + record.id, route =>
      route.fulfill({ json: { record, events: [] } }),
    );
  }
  await page.goto('/requests?inbox=true&kind=INCIDENT&status=SUBMITTED');
  await page.getByRole('button', { name: 'Next request page' }).click();
  await page.getByRole('button', { name: 'Open INC-2' }).click();
  await page.getByRole('button', { name: 'Cancel incident', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Cancel record' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Open INC-2' })).toBeVisible();
  await expect(page.getByLabel('Type filter')).toHaveValue('INCIDENT');
  await expect(page.getByLabel('Status filter')).toHaveValue('SUBMITTED');
  await page.getByRole('button', { name: 'Previous request page' }).click();
  await page.getByRole('button', { name: 'Open INC-1' }).click();
  await expect(page.getByRole('heading', { name: 'First incident' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Cancel record' })).toHaveCount(0);
});

test('closing a request draft asks before discarding and Escape preserves the entered details', async ({
  page,
}) => {
  await fixture(page, { role: 'employee', realistic: true });
  await page.goto('/requests');
  await page.getByRole('button', { name: 'New request', exact: true }).click();
  const draft = page.getByRole('dialog', { name: 'New request', exact: true });
  await draft.locator('.request-category-choice').first().click();
  await draft.getByRole('button', { name: 'Next', exact: true }).click();
  await draft.getByLabel('Subject').fill('Pending request');
  await draft.getByLabel('Description').fill('Keep this description.');
  await page.keyboard.press('Escape');
  const confirm = page.getByRole('dialog', { name: 'Discard request draft?' });
  await confirm.getByRole('button', { name: 'Keep editing' }).click();
  await expect(draft.getByLabel('Subject')).toHaveValue('Pending request');
  await expect(draft.getByLabel('Description')).toHaveValue('Keep this description.');
  await draft.getByRole('button', { name: 'Close New request' }).click();
  await confirm.getByRole('button', { name: 'Discard draft', exact: true }).click();
  await expect(draft).toHaveCount(0);
});
