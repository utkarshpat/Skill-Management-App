import test, { after, afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { render, settle, closeBrowser, demoResponse } from './support/browser';
import { refreshDevelopmentLogin } from '../src/auth';
import { click, fill, change } from './support/interactions';
const css = registerHooks({
  load(url, context, next) {
    return url.endsWith('.css')
      ? { format: 'module', source: '', shortCircuit: true }
      : next(url, context);
  },
});
const { AccessAdmin } = await import('../src/AccessAdmin');
const person = {
  id: 'aditi',
  displayName: 'Aditi Menon',
  employeeCode: '710902',
  active: true,
  roleIds: ['support'],
  overrides: [],
  jobTitle: 'Delivery Analyst',
  grade: 'B2',
};
const original = {
  revision: 15,
  storage: 'sql',
  authentication: 'local-demo',
  currentPerson: person,
  people: [person],
  roles: [
    {
      id: 'support',
      name: 'Delivery Support',
      permissions: [{ permission: 'request.view', scope: 'OWN', effect: 'ALLOW' }],
    },
  ],
  presets: [
    {
      key: 'coordination',
      name: 'Learning coordination',
      description: 'Coordinate personal learning records',
      permissions: [{ permission: 'learning.view', scope: 'OWN', effect: 'ALLOW' }],
      pending: [{ permission: 'future.report', scope: 'PORTFOLIO' }],
    },
  ],
  catalogue: [
    { code: 'request.view', label: 'View requests', implemented: true, scopes: ['OWN'] },
    { code: 'learning.view', label: 'View learning', implemented: true, scopes: ['OWN'] },
    { code: 'future.report', label: 'Future reporting', implemented: false, scopes: [] },
  ],
  canManageUsers: true,
  canViewAudit: true,
  audit: [],
};
let state: any, view: Awaited<ReturnType<typeof render>> | undefined;
let previews: any[] = [],
  saves: any[] = [],
  failReadAfterSave = false,
  saveFailure = 0,
  failPerson = '',
  previewFailure = 0,
  auditReads: string[] = [],
  auditFailure = 0;
beforeEach(async () => {
  state = structuredClone(original);
  previews = [];
  saves = [];
  failReadAfterSave = false;
  saveFailure = 0;
  failPerson = '';
  previewFailure = 0;
  auditReads = [];
  auditFailure = 0;
  mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input),
      method = init?.method ?? 'GET';
    if (url === '/api/dev-login') return demoResponse();
    if (url === '/api/notifications') return Response.json({ items: [], unread: 0, total: 0 });
    if (url === '/api/access/organization')
      return Response.json({ revision: 15, nodes: [], people: [person], assignments: [] });
    if (url.startsWith('/api/dev-access/primary-capabilities?'))
      return Response.json({ items: [], total: 0, pageSize: 10 });
    if (url.startsWith('/api/dev-access/audit?')) {
      auditReads.push(url);
      if (auditFailure)
        return Response.json(
          { error: { message: 'Activity access is unavailable' } },
          { status: auditFailure },
        );
      const q = new URL(url, 'http://localhost').searchParams;
      const before = q.has('before');
      return Response.json({
        items:
          q.has('q') && q.get('q')
            ? []
            : [
                {
                  revision: before ? 12 : 14,
                  action: before ? 'template.created' : 'person.updated',
                  at: '2026-11-08T10:00:00Z',
                  actorId: 'aditi',
                  actorName: 'Aditi Menon',
                  targetId: 'rohan',
                  targetName: 'Rohan Mehta',
                },
              ],
        nextCursor: before ? null : 14,
        hasMore: !before,
      });
    }
    if (url === '/api/dev-access/preview' || url === '/api/dev-access/assignments/preview') {
      const body = JSON.parse(String(init?.body));
      previews.push(body);
      if (body.revision !== state.revision)
        return Response.json(
          { error: { message: 'Access revision changed. Preview again.' } },
          { status: 409 },
        );
      return previewFailure
        ? Response.json(
            { error: { message: 'Current access cannot preview this change' } },
            { status: previewFailure },
          )
        : Response.json({
            receipt: 'reviewed-access-change',
            before: person,
            after: body,
            roles: state.roles,
            impacts:
              body.kind === 'roleAssignments'
                ? body.changes.map((change: { id: string; roleIds: string[] }) => {
                    const selected = state.people.find(
                      (person: { id: string }) => person.id === change.id,
                    );
                    return {
                      personId: selected.id,
                      displayName: selected.displayName,
                      employeeCode: selected.employeeCode,
                      beforeRoleIds: selected.roleIds,
                      afterRoleIds: change.roleIds,
                      changes: [
                        {
                          action: 'request.view',
                          allowed: true,
                          resolvedScope: { kind: 'OWN' },
                          reasonCode: 'EXPLICIT_ALLOW',
                        },
                      ],
                      unsupportedAssignments: [
                        { permission: 'reports.historical', scope: 'PORTFOLIO' },
                      ],
                    };
                  })
                : [],
          });
    }
    if ((url === '/api/dev-access' || url === '/api/dev-access/assignments') && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      saves.push(body);
      if (
        saveFailure ||
        (failPerson && body.changes?.some((change: { id: string }) => change.id === failPerson)) ||
        body.revision !== state.revision
      )
        return Response.json(
          { error: { message: 'Access revision changed. Preview again.' } },
          { status: saveFailure || 409 },
        );
      state.revision++;
      if (body.kind === 'role') {
        const changed = { ...body, id: body.id ?? 'created-template' };
        state.roles = [...state.roles.filter((role: any) => role.id !== changed.id), changed];
      }
      if (body.kind === 'person') {
        state.people = state.people.map((item: typeof person) =>
          item.id === body.id ? { ...item, roleIds: body.roleIds } : item,
        );
      }
      if (body.kind === 'roleAssignments') {
        state.revision += body.changes.length - 1;
        state.people = state.people.map((item: typeof person) => {
          const change = body.changes.find((change: { id: string }) => change.id === item.id);
          return change ? { ...item, roleIds: change.roleIds } : item;
        });
      }
      return Response.json({ ok: true });
    }
    if (url.startsWith('/api/dev-access'))
      return failReadAfterSave && saves.length
        ? Response.json({}, { status: 500 })
        : Response.json(state);
    throw Error('Unexpected administration request ' + url);
  });
  await refreshDevelopmentLogin();
});
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  mock.restoreAll();
});
after(async () => {
  css.deregister();
  await closeBrowser();
});
async function mount(path = '/access?view=roles') {
  view = await render(
    <MemoryRouter initialEntries={[path]}>
      <AccessAdmin />
    </MemoryRouter>,
  );
  await settle();
  await settle();
}
const editor = () => document.querySelector('.form-dialog')!;
const review = () => document.querySelector('[aria-label="Preview access change"]')!;

test('new access template previews its permission set and returns to the same draft before receipt save', async () => {
  await mount();
  await click('Create template');
  await fill('Template name', 'Reporting support');
  await click('Customize individual permissions');
  const allowed = editor().querySelector<HTMLInputElement>(
    '[aria-label="View requests · Own records"]',
  )!;
  await act(async () => allowed.click());
  await click('Preview change');
  assert.equal(saves.length, 0);
  assert.equal(previews[0].kind, 'role');
  assert.equal(previews[0].revision, 15);
  assert.deepEqual(previews[0].permissions, [
    { permission: 'request.view', scope: 'OWN', effect: 'ALLOW' },
  ]);
  assert.equal(document.querySelectorAll('.form-dialog').length, 1);
  await click('Back to edit', review());
  assert.equal(
    document.querySelector<HTMLInputElement>('#role-editor input')!.value,
    'Reporting support',
  );
  await click('Preview change');
  await click('Confirm & save', review());
  assert.deepEqual(saves[0], { ...previews[1], previewReceipt: 'reviewed-access-change' });
  assert.match(document.body.textContent!, /Saved and audited/);
  assert.equal(document.querySelector('.form-dialog'), null);
});

test('failed access recheck preserves the edited template and requires a new preview', async () => {
  await mount();
  await click('Edit template Delivery Support');
  await fill('Template name', 'Client delivery support');
  await click('Preview change');
  state.revision++;
  await click('Confirm & save', review());
  assert.equal(document.querySelector('[aria-label="Preview access change"]'), null);
  assert.match(document.body.textContent!, /Access revision changed/);
  assert.equal(
    document.querySelector<HTMLInputElement>('#role-editor input')!.value,
    'Client delivery support',
  );
  await click('Preview change');
  await click('Confirm & save', review());
  assert.deepEqual(
    previews.map(change => change.revision),
    [15, 16],
  );
  assert.deepEqual(
    saves.map(change => change.revision),
    [15, 16],
  );
});

test('retry preserves a template draft and refuses to overwrite a concurrent edit to the same template', async () => {
  await mount();
  await click('Edit template Delivery Support');
  await fill('Template name', 'My unsaved edit');
  state.roles[0].name = 'Updated by another administrator';
  state.revision++;
  await click('Preview change');
  await click('Preview change');
  assert.match(editor().textContent!, /This template changed/);
  assert.equal(
    document.querySelector<HTMLInputElement>('#role-editor input')!.value,
    'My unsaved edit',
  );
  assert.equal(previews.length, 1);
  assert.equal(saves.length, 0);
});

test('a saved template stays saved when the follow-up read fails', async () => {
  await mount();
  await click('Edit template Delivery Support');
  await fill('Template name', 'Updated delivery support');
  await click('Preview change');
  failReadAfterSave = true;
  await click('Confirm & save', review());
  assert.equal(document.querySelector('.form-dialog'), null);
  assert.match(document.body.textContent!, /The template was saved/);
  failReadAfterSave = false;
  await click('Reload current configuration');
  assert.match(document.body.textContent!, /Updated delivery support/);
  assert.equal(saves.length, 1);
});

test('individual customization remains available and failed preview never writes', async () => {
  await mount();
  await click('Create template');
  await fill('Template name', 'Personal learning coordination');
  await click('Customize individual permissions');
  const allowed = editor().querySelector<HTMLInputElement>(
    '[aria-label="View learning · Own records"]',
  )!;
  await act(async () => allowed.click());
  previewFailure = 403;
  await click('Preview change');
  assert.match(document.body.textContent!, /cannot preview this change/);
  assert.equal(saves.length, 0);
  assert.equal(previews[0].permissions[0].permission, 'learning.view');
  await click('Cancel');
});

test('bulk template assignments preview and save one atomic revision-bound batch', async () => {
  state.people.push({
    ...person,
    id: 'rohan',
    displayName: 'Rohan Mehta',
    employeeCode: '710903',
    roleIds: [],
  });
  await mount();
  await click('Bulk template assignments');
  await click('Edit assignments');
  for (const name of ['Aditi Menon', 'Rohan Mehta']) {
    const checkbox = editor().querySelector<HTMLInputElement>(
      `[aria-label="Assign Delivery Support to ${name}"]`,
    )!;
    await act(async () => checkbox.click());
  }
  await click('Save assignments');
  const assignmentsReview = () =>
    document.querySelector('[aria-label="Preview template assignments"]')!;
  assert.match(assignmentsReview().textContent!, /Aditi Menon.*Rohan Mehta/);
  assert.match(assignmentsReview().textContent!, /710902.*View requests.*reports.historical/);
  assert.deepEqual(previews, [
    {
      kind: 'roleAssignments',
      revision: 15,
      changes: [
        { id: 'aditi', roleIds: [] },
        { id: 'rohan', roleIds: ['support'] },
      ],
    },
  ]);
  await click('Back to edit', assignmentsReview());
  await click('Save assignments');
  failPerson = 'rohan';
  await click('Confirm assignments', assignmentsReview());
  assert.equal(state.revision, 15);
  assert.deepEqual(state.people[0].roleIds, ['support']);
  assert.deepEqual(state.people[1].roleIds, []);
  failPerson = '';
  await click('Save assignments');
  await click('Confirm assignments', assignmentsReview());
  assert.deepEqual(
    saves.map(({ previewReceipt, ...body }) => [previewReceipt, body]),
    [
      ['reviewed-access-change', previews[1]],
      ['reviewed-access-change', previews[2]],
    ],
  );
  assert.equal(state.revision, 17);
  assert.match(document.body.textContent!, /Saved 2 people/);
});

test('stale role selections require discarding before a new preview', async () => {
  await mount();
  await click('Bulk template assignments');
  await click('Edit assignments');
  const checkbox = editor().querySelector<HTMLInputElement>(
    '[aria-label="Assign Delivery Support to Aditi Menon"]',
  )!;
  await act(async () => checkbox.click());
  state.revision++;
  await click('Save assignments');
  assert.equal(saves.length, 0);
  assert.match(document.body.textContent!, /Access revision changed/);
  await click('Save assignments');
  assert.match(document.body.textContent!, /Discard selections/);
  assert.equal(previews.length, 1);
  await click('Discard selections');
  assert.equal(
    editor().querySelector<HTMLInputElement>(
      '[aria-label="Assign Delivery Support to Aditi Menon"]',
    )!.checked,
    true,
  );
});
test('activity log follows the current cursor, resets on search and keeps denied rows hidden until retry', async () => {
  await mount('/access?view=overview');
  const currentAudit = () => new URL(auditReads.at(-1)!, 'http://localhost').searchParams;
  const ready = async () => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 15));
    });
    await settle();
  };
  await ready();
  assert.equal(currentAudit().get('pageSize'), '5');
  await click('View all', document.querySelector('.overview-activity')!);
  await ready();
  assert.equal(currentAudit().get('pageSize'), '25');
  assert.match(
    document.querySelector('.audit-scroll')!.textContent!,
    /person updated.*Aditi Menon.*Rohan Mehta/,
  );
  await click('Older');
  await ready();
  assert.equal(currentAudit().get('before'), '14');
  assert.match(document.querySelector('.audit-scroll')!.textContent!, /template created/);
  await click('Newer');
  await ready();
  assert.equal(currentAudit().has('before'), false);
  auditFailure = 403;
  await change(
    document.querySelector<HTMLInputElement>('[aria-label="Search activity"]')!,
    'Northstar',
  );
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 270));
  });
  await settle();
  assert.match(document.body.textContent!, /Activity access is unavailable/);
  assert.equal(document.querySelector('.audit-scroll'), null);
  assert.equal(currentAudit().get('q'), 'Northstar');
  assert.equal(currentAudit().get('details'), 'false');
  auditFailure = 0;
  await click('Retry activity');
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 270));
  });
  await settle();
  assert.match(
    document.querySelector('.audit-scroll')!.textContent!,
    /No matching changes recorded/,
  );
  assert.equal(currentAudit().has('before'), false);
});

test('creation is in People & Access templates and closing discards the unsaved request', async () => {
  await mount('/access?view=overview');
  assert.doesNotMatch(
    document.querySelector('[aria-label="Page actions"]')!.textContent!,
    /Create template/,
  );
  await click('Templates');
  await click('Create template');
  const dialog = document.querySelector('dialog[aria-label="Create access template"]');
  assert.ok(dialog);
  await fill('Template name', 'Reporting support', dialog);
  await click('Close Create access template', dialog);
  assert.equal(document.querySelector('dialog'), null);
  assert.equal(previews.length, 0);
  assert.equal(saves.length, 0);
});

test('people and overview leave profile creation to the organization directory', async () => {
  for (const tab of ['people', 'overview']) {
    await mount('/access?view=' + tab);
    const actions = document.querySelector('[aria-label="Page actions"]')!;
    assert.doesNotMatch(actions.textContent!, /Add person|New person/);
    await view!.unmount();
    view = undefined;
  }
  assert.equal(previews.length, 0);
  assert.equal(saves.length, 0);
});
