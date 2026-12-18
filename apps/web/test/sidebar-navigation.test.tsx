import './support/phase-two';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { BookOpen, LayoutDashboard, UserRound } from 'lucide-react';
import { SidebarNavigation } from '../src/SidebarNavigation';
import { workspaceFreshness, publishWorkspaceFreshness } from '../src/workspace-freshness';
import { personalNavigationItems, personalPageTitle } from '../src/WorkspaceNavigation';
import {
  DEFAULT_SIDEBAR_ORDER,
  normalizeSidebarOrder,
  orderSidebarItems,
  moveSidebarItem,
  readSidebarOrder,
  saveSidebarOrder,
} from '../src/sidebar-order';

test('workspace timestamps contain only confirmed checks and reset across sign-out', () => {
  publishWorkspaceFreshness();
  assert.equal(workspaceFreshness(), undefined);
  publishWorkspaceFreshness({ mode: 'live', checkedAt: 123 });
  assert.equal(workspaceFreshness()?.checkedAt, 123);
  publishWorkspaceFreshness({ mode: 'retrying', checkedAt: 123 });
  assert.equal(workspaceFreshness()?.mode, 'retrying');
  publishWorkspaceFreshness();
  assert.equal(workspaceFreshness(), undefined);
});
test('defaults prioritize daily work across permission combinations and put profile last', () => {
  const personal = personalNavigationItems({
    ownProfile: true,
    canPublishAnnouncements: true,
    ownSkills: true,
    learning: true,
    requests: true,
    reviewSkills: true,
  });
  const admin = [
    ...personal,
    { id: 'roles' },
    { id: 'organization' },
    { id: 'dashboard' },
    { id: 'skills' },
    { id: 'people' },
    { id: 'audit' },
    { id: 'assignments' },
  ];
  const ids = orderSidebarItems(admin, undefined).map(i => i.id);
  assert.deepEqual(ids, [
    'dashboard',
    'learning',
    'my-skills',
    'skill-reviews',
    'requests',
    'announcements',
    'skills',
    'organization',
    'people',
    'roles',
    'assignments',
    'audit',
    'profile',
  ]);
  assert.deepEqual(
    personalNavigationItems({
      ownProfile: true,
      ownSkills: false,
      learning: false,
      requests: true,
    }).map(i => i.id),
    ['requests', 'profile'],
  );
});
test('skills and certifications have independent authorized navigation and active states', () => {
  for (const pathname of ['/my-skills', '/certifications']) {
    const capabilities = {
      ownProfile: true,
      ownSkills: true,
      certifications: true,
      reviewSkills: true,
    };
    const items = personalNavigationItems(capabilities, pathname);
    assert.equal(items.find(item => item.id === 'my-skills')?.label, 'Skills');
    assert.equal(items.find(item => item.id === 'certifications')?.label, 'Certifications');
    assert.equal(
      personalPageTitle(pathname, capabilities),
      pathname === '/my-skills' ? 'Skills' : 'Certifications',
    );
    assert.equal(items.find(item => item.id === 'my-skills')?.active, pathname === '/my-skills');
    assert.equal(
      items.find(item => item.id === 'certifications')?.active,
      pathname === '/certifications',
    );
    assert.equal(items.find(item => item.id === 'skill-reviews')?.label, 'Approvals');
  }
  const limited = personalNavigationItems(
    { ownProfile: true, ownSkills: false, certifications: true, reviewSkills: false },
    '/certifications',
  );
  assert.equal(
    limited.some(item => item.id === 'my-skills'),
    false,
  );
  assert.equal(limited.find(item => item.id === 'certifications')?.href, '/certifications');
  assert.equal(limited.find(item => item.id === 'certifications')?.label, 'Certifications');
  assert.equal(personalPageTitle('/my-skills', { ownSkills: true }), 'Skills');
  assert.equal(
    limited.some(item => item.id === 'skill-reviews'),
    false,
  );
  assert.equal(personalNavigationItems({ ownProfile: false, ownSkills: false }).length, 0);
});
test('stored display preference cannot create links or restore revoked navigation', () => {
  const allowed = [{ id: 'dashboard' }, { id: 'learning' }, { id: 'profile' }];
  assert.deepEqual(
    orderSidebarItems(allowed, [
      'roles',
      'profile',
      'profile',
      'https://evil.test',
      'dashboard',
    ]).map(i => i.id),
    ['dashboard', 'learning', 'profile'],
  );
  assert.equal(
    normalizeSidebarOrder(['roles', 'roles', 'evil']).filter(id => id === 'roles').length,
    1,
  );
  for (const invalid of [{}, null, 'dashboard', Array(31).fill('profile')])
    assert.deepEqual(normalizeSidebarOrder(invalid), [...DEFAULT_SIDEBAR_ORDER]);
});
test('reordering moves visible items in either direction and retains hidden item positions', () => {
  const visible = ['dashboard', 'learning', 'my-skills', 'profile'];
  assert.deepEqual(moveSidebarItem(undefined, visible, 'profile', 'learning'), [
    ...DEFAULT_SIDEBAR_ORDER,
  ]);
  const next = moveSidebarItem(undefined, visible, 'my-skills', 'learning');
  assert.deepEqual(
    orderSidebarItems(
      visible.map(id => ({ id })),
      next,
    ).map(i => i.id),
    ['dashboard', 'my-skills', 'learning', 'profile'],
  );
  assert.equal(next.indexOf('roles'), DEFAULT_SIDEBAR_ORDER.indexOf('roles'));
  assert.deepEqual(moveSidebarItem(next, visible, 'profile', 'profile'), next);
  assert.deepEqual(moveSidebarItem(next, visible, 'roles', 'learning'), next);
  assert.deepEqual(
    orderSidebarItems(
      visible.map(id => ({ id })),
      moveSidebarItem(next, visible, 'dashboard', 'my-skills'),
    ).map(i => i.id),
    ['my-skills', 'dashboard', 'learning', 'profile'],
  );
  assert.deepEqual(normalizeSidebarOrder(undefined), [...DEFAULT_SIDEBAR_ORDER]);
});
test('preferences are actor-specific, bounded and resilient to corrupt or blocked storage', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  assert.equal(saveSidebarOrder(storage, 'employee', ['profile']), true);
  assert.equal(readSidebarOrder(storage, 'employee').at(-1), 'profile');
  assert.deepEqual(readSidebarOrder(storage, 'manager'), [...DEFAULT_SIDEBAR_ORDER]);
  assert.equal(saveSidebarOrder(storage, '', []), false);
  assert.equal(saveSidebarOrder(undefined, 'employee', []), false);
  const blocked = {
    getItem: () => {
      throw Error('Blocked');
    },
    setItem: () => {
      throw Error('Blocked');
    },
  };
  assert.equal(saveSidebarOrder(blocked, 'employee', []), false);
  assert.deepEqual(readSidebarOrder(blocked, 'employee'), [...DEFAULT_SIDEBAR_ORDER]);
  for (const raw of ['{broken', 'x'.repeat(2001), '{"href":"/access"}'])
    assert.deepEqual(readSidebarOrder({ getItem: () => raw }, 'employee'), [
      ...DEFAULT_SIDEBAR_ORDER,
    ]);
});
test('navigation separates actual destinations from focusable drag handles without invoking actions', () => {
  let calls = 0;
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <SidebarNavigation
        actorId="employee"
        label="Personal workspace sections"
        items={[
          { id: 'profile', label: 'My profile', href: '/profile', icon: UserRound },
          {
            id: 'dashboard',
            label: 'Dashboard',
            onSelect: () => calls++,
            icon: LayoutDashboard,
            active: true,
          },
          { id: 'learning', label: 'Learn & Grow', href: '/learning', icon: BookOpen },
        ]}
      />
    </MemoryRouter>,
  );
  assert.ok(html.indexOf('data-nav-id="dashboard"') < html.indexOf('data-nav-id="learning"'));
  assert.ok(html.indexOf('data-nav-id="learning"') < html.indexOf('data-nav-id="profile"'));
  assert.doesNotMatch(html, /aria-label="Reorder My profile"/);
  assert.match(html, /sidebar-profile-footer/);
  assert.match(html, /aria-label="Reorder Learn &amp; Grow"/);
  assert.match(html, /aria-label="Reset sidebar order"/);
  assert.match(html, /aria-current="page"/);
  assert.equal(calls, 0);
});

test('Analytics can move in both directions, including from a legacy preference', () => {
  const visible = ['business', 'dashboard', 'my-skills'];
  const previous = ['dashboard', 'my-skills'];
  const after = moveSidebarItem(previous, visible, 'business', 'my-skills');
  assert.deepEqual(
    after.filter(id => visible.includes(id)),
    ['dashboard', 'my-skills', 'business'],
  );
  const restored = moveSidebarItem(after, visible, 'business', 'dashboard');
  assert.deepEqual(
    restored.filter(id => visible.includes(id)),
    visible,
  );
});
