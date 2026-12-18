import test, { after, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { render, closeBrowser, settle, demoResponse } from './support/browser';
import {
  component,
  click,
  change,
  fill,
  refreshDevelopmentLogin,
  debounce,
} from './support/interactions';

const { PermissionEditor } =
  component<typeof import('../src/PermissionEditor')>('PermissionEditor.tsx');
const { RoleAssignments } =
  component<typeof import('../src/RoleAssignments')>('RoleAssignments.tsx');
let view: Awaited<ReturnType<typeof render>> | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  mock.restoreAll();
});

test('server assignment revision conflict reloads the parent snapshot before retrying the roster', async () => {
  let reloads = 0,
    reads = 0;
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    if (String(input) === '/api/dev-login') return demoResponse();
    if (String(input).startsWith('/api/access/assignments?')) {
      reads++;
      return Response.json({ revision: 2, people, roles, total: people.length, departments: [] });
    }
    throw Error('Unexpected request: ' + String(input));
  });
  await refreshDevelopmentLogin();
  function Matrix() {
    const [revision, setRevision] = useState(1);
    return (
      <RoleAssignments
        people={[]}
        roles={[]}
        departments={[]}
        membership={{}}
        department=""
        onDepartmentChange={() => {}}
        draft={{}}
        setDraft={() => {}}
        busy={false}
        canManage
        onSave={() => {}}
        actionsContainer={null}
        server={{
          url: '/api/access/assignments',
          revision,
          reload: async () => {
            reloads++;
            setRevision(2);
          },
        }}
      />
    );
  }
  view = await render(<Matrix />);
  await debounce();
  await click('Reload current configuration');
  await debounce();
  assert.equal(reloads, 1);
  assert.equal(reads, 2);
  assert.match(document.querySelector('.assignment-matrix')!.textContent!, /Priya Nair/);
});
after(closeBrowser);
const names = [
  'Priya Nair',
  'Rohan Mehta',
  'Aditi Menon',
  'Kabir Sinha',
  'Meera Joshi',
  'Neha Rao',
  'Vivek Kumar',
  'Sahil Singh',
  'Gunjan Joshi',
  'Jyoti Kumari',
  'Khushi Agrawal',
  'Utkarsh Patel',
];
const people = names.map((displayName, i) => ({
  id: 'person-' + i,
  displayName,
  employeeCode: String(710300 + i),
  active: i !== 4,
  roleIds: i === 0 ? ['role-0'] : [],
}));
const roles = [
  'Delivery Support',
  'Catalogue Administration',
  'People Administration',
  'Learning Coordination',
].map((name, i) => ({ id: 'role-' + i, name, permissions: [] }));

test('permission editor distinguishes supported and historical grants, scopes, expiry and removal', async () => {
  const edits: any[] = [];
  function Editor() {
    const [value, setValue] = useState<any[]>([
      { permission: 'reports.old', scope: 'ORGANIZATION', effect: 'ALLOW' },
    ]);
    return (
      <PermissionEditor
        label="Individual exceptions"
        individual
        value={value}
        onChange={next => {
          edits.push(next);
          setValue(next);
        }}
        catalogue={[
          { code: 'profile.view', label: 'View own profile', implemented: true, scopes: ['OWN'] },
          {
            code: 'skill.verify',
            label: 'Review skills',
            implemented: true,
            scopes: ['ORGANIZATION'],
          },
          { code: 'reports.old', label: 'Historical reporting', implemented: false, scopes: [] },
          ...Array.from({ length: 7 }, (_, i) => ({
            code: 'request.action' + i,
            label: 'Request action ' + i,
            implemented: true,
            scopes: ['OWN' as const],
          })),
          { code: 'custom.view', label: 'Custom view', implemented: true, scopes: ['OWN'] },
        ]}
      />
    );
  }
  view = await render(<Editor />);
  const checkbox = (label: string) =>
    document.querySelector<HTMLInputElement>('input[aria-label="' + label + '"]')!;
  assert.equal(checkbox('Review skills · Own records').disabled, true);
  await act(async () => checkbox('View own profile · Own records').click());
  await settle();
  await fill('Effect', 'DENY');
  await fill('Reason', 'Temporary account reconciliation');
  await fill('Expires', '2027-03-01T09:00');
  assert.equal(edits.at(-1).find((g: any) => g.permission === 'profile.view').effect, 'DENY');
  await click('Back to permissions');
  await fill('Scope', 'ORGANIZATION');
  assert.equal(checkbox('Historical reporting · Entire workspace').disabled, false);
  await click('Configure Historical reporting · Entire workspace');
  await click('Remove assignment');
  assert.ok(!edits.at(-1).some((g: any) => g.permission === 'reports.old'));
  await fill('Scope', 'OWN');
  await click('Next permissions');
  await click('Previous permissions');
  await fill('Category', 'other');
  assert.equal(checkbox('Custom view · Own records').disabled, false);
  await fill('Search', 'unmatched');
  assert.match(document.body.textContent ?? '', /No matching permissions/);
});

test('bulk assignment drafts preserve existing templates and revert exact toggles across pages', async () => {
  let draft: Record<string, string[]> = {},
    saves = 0;
  const actions = document.createElement('div');
  document.body.append(actions);
  const extraPeople = Array.from({ length: 30 }, (_, index) => ({
    ...people[0],
    id: `extra-${index}`,
    displayName: `Extra ${index}`,
    employeeCode: `extra-${index}`,
    roleIds: [],
  }));
  const extraRoles = Array.from({ length: 12 }, (_, index) => ({
    ...roles[0],
    id: `extra-${index}`,
    name: `Extra template ${index}`,
  }));
  function Matrix() {
    const [values, setValues] = useState<Record<string, string[]>>({});
    const [department, setDepartment] = useState('');
    draft = values;
    return (
      <RoleAssignments
        people={[...people, ...extraPeople]}
        roles={[...roles, ...extraRoles]}
        departments={[{ id: 'client', name: 'NHS SBS IT' }]}
        membership={Object.fromEntries(people.slice(0, 4).map(p => [p.id, 'client']))}
        department={department}
        onDepartmentChange={setDepartment}
        draft={values}
        setDraft={setValues}
        busy={false}
        canManage
        actionsContainer={actions}
        onSave={() => saves++}
      />
    );
  }
  try {
    view = await render(<Matrix />);
    assert.equal(
      document.querySelectorAll('.assignment-matrix input[type="checkbox"]').length,
      250,
    );
    await click('Next roster page');
    assert.match(document.querySelector('.assignment-matrix')!.textContent!, /Extra/);
    await click('Previous roster page');
    await click('Next templates');
    assert.doesNotMatch(
      document.querySelector('.assignment-matrix')!.textContent!,
      /Delivery Support/,
    );
    await click('Previous templates');
    await click('Edit assignments');
    const toggle = () =>
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Assign Delivery Support to Priya Nair"]',
      )!;
    await act(async () => toggle().click());
    await settle();
    assert.deepEqual(draft['person-0'], []);
    await act(async () => toggle().click());
    await settle();
    assert.deepEqual(draft, {});
    await click('Next roles');
    await click('Previous roles');
    await click('Next people');
    await click('Previous people');
    await fill('Accounts/Clients', 'client', document.querySelector('dialog')!);
    const field = document.querySelector<HTMLInputElement>(
      'dialog input[aria-label="Assign Catalogue Administration to Priya Nair"]',
    )!;
    await act(async () => field.click());
    await settle();
    assert.deepEqual(draft['person-0'], ['role-0', 'role-1']);
    await click('Save assignments');
    assert.equal(saves, 1);
    await click('Close');
    const search = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search role assignments"]',
    )!;
    await change(search, 'Nobody matches');
    assert.match(document.body.textContent ?? '', /No matching people/);
  } finally {
    actions.remove();
  }
});
