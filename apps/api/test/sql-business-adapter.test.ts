import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { sqlAdapterFixture } from './sql-adapter-fixture.js';
import { SqlBusinessStore } from '../src/modules/business/sql-store.js';
import { businessQuery } from '../src/modules/business/business.js';
import { peopleSearchQuery } from '../src/modules/business/people-search.js';
import { PrivateFileStorage } from '../src/shared/private-files.js';
const account = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  actor = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const context = {
  revision: 4,
  canView: true,
  canExport: true,
  canMatch: true,
  canManage: true,
  scopes: [{ id, kind: 'PROJECT', name: 'Customer Insights Modernisation' }],
};
test('person-scoped administration binds the requested person and fails closed on unsupported schema or revoked authority', async () => {
  const f = sqlAdapterFixture();
  const store = new SqlBusinessStore(account);
  const reply = (proc: string, value: unknown) => f.reply(proc, [{ json: JSON.stringify(value) }]);
  try {
    reply('dbo.BusinessAdministration', { revision: 4, people: [{ id, name: 'Rohan Mehta' }] });
    reply('dbo.CheckBusinessReadAccess', { revision: 4 });
    const result = await store.administration(actor, id);
    assert.deepEqual(result.people, [{ id, name: 'Rohan Mehta' }]);
    assert.deepEqual(f.calls[0].inputs, { account_id: account, actor_id: actor, person_id: id });
    f.reject('dbo.BusinessAdministration', { number: 8144, message: 'Too many arguments' });
    await assert.rejects(store.administration(actor, id), { status: 503 });
    assert.equal(f.calls.filter(call => call.procedure === 'dbo.BusinessAdministration').length, 2);
    reply('dbo.BusinessAdministration', { revision: 4, people: [{ id, name: 'Rohan Mehta' }] });
    f.reject('dbo.CheckBusinessReadAccess', { number: 51003 });
    await assert.rejects(store.administration(actor, id), { status: 403 });
  } finally {
    await f.finish();
  }
});
test('business adapter rechecks scope on dashboards, people matching, configuration and workflow reads', async () => {
  const f = sqlAdapterFixture(),
    store = new SqlBusinessStore(account),
    reply = (proc: string, value: unknown) => f.reply(proc, [{ json: JSON.stringify(value) }]),
    ctx = (value = context) => reply('dbo.BusinessContext', value);
  try {
    assert.throws(() => new SqlBusinessStore('other-workspace'));
    ctx();
    assert.equal((await store.context(actor)).revision, 4);
    reply('dbo.BusinessAdministration', { revision: 4 });
    reply('dbo.CheckBusinessReadAccess', { revision: 4 });
    assert.deepEqual((await store.administration(actor)).historicalGrantsForReview, []);
    reply('dbo.BusinessAdministration', { revision: 4 });
    f.reject('dbo.CheckBusinessReadAccess', { number: 51003 });
    await assert.rejects(store.administration(actor), { status: 403 });
    reply('dbo.BusinessAdministration', { revision: 3 });
    reply('dbo.CheckBusinessReadAccess', { revision: 4 });
    await assert.rejects(store.administration(actor), { status: 409 });
    const query = businessQuery({ dataset: 'skills' });
    reply('dbo.BusinessDashboard', { context });
    ctx();
    assert.deepEqual((await store.dashboard(actor, query, true)).rows, []);
    assert.equal(f.calls.at(-2)?.inputs.export, true);
    reply('dbo.BusinessDashboard', { context });
    ctx({ ...context, revision: 5 });
    await assert.rejects(store.dashboard(actor, query), { status: 409 });
    const search = peopleSearchQuery({ skills: [{ id, minRank: 2 }] });
    reply('dbo.BusinessPeopleSearch', { context });
    ctx();
    assert.deepEqual((await store.peopleSearch(actor, search)).rows, []);
    reply('dbo.BusinessPeopleSearch', { context });
    ctx({ ...context, canMatch: false });
    await assert.rejects(store.peopleSearch(actor, search, true), { status: 403 });
    const masters = { page: 1, includeInactive: true };
    reply('dbo.CheckBusinessReadAccess', { revision: 4 });
    reply('dbo.BusinessWorkflow', { revision: 4 });
    reply('dbo.CheckBusinessReadAccess', { revision: 4 });
    assert.deepEqual((await store.workflow(actor, 'MASTERS', masters)).skills, []);
    assert.equal(f.calls.at(-1)?.inputs.include_inactive, true);
    reply('dbo.CheckBusinessReadAccess', { revision: 4 });
    reply('dbo.BusinessWorkflow', { revision: 4 });
    f.reject('dbo.CheckBusinessReadAccess', { number: 51003 });
    await assert.rejects(store.workflow(actor, 'MASTERS', masters), { status: 403 });
    reply('dbo.CheckBusinessReadAccess', { revision: 4 });
    reply('dbo.BusinessWorkflow', { revision: 5 });
    reply('dbo.CheckBusinessReadAccess', { revision: 5 });
    await assert.rejects(store.workflow(actor, 'MASTERS', masters), { status: 409 });
    for (const operation of ['AMENDMENTS', 'AMENDMENT', 'DEMANDS', 'MATCHES']) {
      ctx();
      reply('dbo.BusinessWorkflow', {});
      ctx();
      const result = await store.workflow(actor, operation, { page: 1 });
      if (operation === 'AMENDMENTS') assert.deepEqual(result.rows, []);
    }
    ctx();
    reply('dbo.BusinessWorkflow', {});
    ctx({ ...context, revision: 5 });
    await assert.rejects(store.workflow(actor, 'AMENDMENTS', {}), { status: 409 });
    reply('dbo.SaveCatalogueMaster', { saved: true });
    assert.equal((await store.workflow(actor, 'SAVE_MASTER', { id })).saved, true);
    for (const operation of ['SAVE_MASTER', 'AMENDMENT']) {
      ctx();
      reply(
        operation === 'SAVE_MASTER' ? 'dbo.SaveCatalogueMaster' : 'dbo.BusinessWorkflowRecovery',
        { id },
      );
      ctx();
      assert.deepEqual(await store.recoverWorkflow(actor, operation, { id }), { id });
    }
    ctx();
    reply('dbo.BusinessWorkflowRecovery', { id });
    ctx({ ...context, revision: 5 });
    await assert.rejects(store.recoverWorkflow(actor, 'AMENDMENT', { id }), { status: 409 });
    ctx();
    reply('dbo.BusinessAmendmentNotifications', []);
    ctx();
    assert.deepEqual(await store.notifications(actor), []);
    ctx();
    reply('dbo.BusinessAmendmentNotifications', []);
    ctx({ ...context, revision: 5 });
    await assert.rejects(store.notifications(actor), { status: 409 });
    reply('dbo.BusinessAmendmentNotifications', []);
    assert.deepEqual(await store.notifications(actor, 4), []);
    assert.equal(f.calls.at(-1)?.inputs.expected_revision, 4);
    for (const [number, status] of [
      [51003, 403],
      [51009, 409],
      [51010, 409],
      [51004, 404],
      [51000, 400],
      [2601, 409],
      [2627, 409],
      [547, 400],
      [2812, 503],
      [208, 503],
      [207, 503],
    ]) {
      f.reject('dbo.BusinessContext', { number, message: 'Rejected current operation' });
      await assert.rejects(store.context(actor), { status });
    }
    const fault = new Error('offline');
    f.reject('dbo.BusinessContext', fault);
    await assert.rejects(store.context(actor), e => e === fault);
    f.reply('dbo.BusinessContext', []);
    await assert.rejects(store.context(actor), { status: 503 });
    for (const call of f.calls) {
      assert.equal(call.inputs.account_id, account);
      assert.equal(call.inputs.actor_id, actor);
    }
  } finally {
    await f.finish();
  }
});
test('business file projection binds scope and refuses changed access before private byte delivery', async () => {
  const f = sqlAdapterFixture(),
    store = new SqlBusinessStore(account, { provider: 'sql' }),
    read = mock.method(
      PrivateFileStorage.prototype,
      'read',
      async (_access: Parameters<PrivateFileStorage['read']>[0], _id: string) =>
        Buffer.from('credential'),
    );
  const reply = (proc: string, value: unknown) => f.reply(proc, [{ json: JSON.stringify(value) }]);
  try {
    await assert.rejects(store.recordFiles(actor, 'other', id), { status: 400 });
    reply('dbo.BusinessRecordFiles', { workspaceRevision: 4, revision: 2 });
    reply('dbo.BusinessContext', context);
    assert.deepEqual((await store.recordFiles(actor, 'skills', id)).items, []);
    reply('dbo.BusinessRecordFiles', { workspaceRevision: 4 });
    reply('dbo.BusinessContext', { ...context, revision: 5 });
    await assert.rejects(store.recordFiles(actor, 'certifications', id), { status: 409 });
    await assert.rejects(new SqlBusinessStore(account).file(actor, 'skills', id, id), {
      status: 503,
    });
    // Each metadata read is authorized again; a second request cannot reuse the first grant.
    for (const kind of ['skills', 'certifications']) {
      for (let i = 0; i < 2; i++) {
        reply('dbo.BusinessRecordFiles', {
          workspaceRevision: 4,
          revision: 2,
          items: [{ id, bytes: 10, blobName: 'private/credential', mimeType: 'text/plain' }],
        });
        reply('dbo.BusinessContext', context);
      }
      assert.equal((await store.file(actor, kind, id, id)).data.toString(), 'credential');
      assert.equal(
        read.mock.calls.at(-1)?.arguments[0].context,
        kind === 'skills' ? 'business-skill' : 'business-cert',
      );
    }
  } finally {
    read.mock.restore();
    await f.finish();
  }
});
test('identical overlapping analytics reads share SQL but each caller rechecks current scope', async () => {
  const f = sqlAdapterFixture(),
    store = new SqlBusinessStore(account);
  const query = businessQuery({ dataset: 'people' });
  try {
    f.reply('dbo.BusinessDashboard', [{ json: JSON.stringify({ context }) }]);
    f.reply('dbo.BusinessContext', [{ json: JSON.stringify(context) }]);
    f.reply('dbo.BusinessContext', [{ json: JSON.stringify({ ...context, canView: false }) }]);
    const reads = await Promise.allSettled([
      store.dashboard(actor, query),
      store.dashboard(actor, { ...query }),
    ]);
    assert.equal(reads.filter(r => r.status === 'fulfilled').length, 1);
    assert.ok(reads.some(r => r.status === 'rejected' && r.reason.status === 403));
    assert.equal(f.calls.filter(c => c.procedure === 'dbo.BusinessDashboard').length, 1);
    f.reply('dbo.BusinessDashboard', [{ json: JSON.stringify({ context }) }]);
    f.reply('dbo.BusinessContext', [{ json: JSON.stringify(context) }]);
    await store.dashboard(actor, query);
    assert.equal(f.calls.filter(c => c.procedure === 'dbo.BusinessDashboard').length, 2);
    f.reply('dbo.BusinessAdministration', [
      { json: JSON.stringify({ revision: 4, directoryTotal: 100 }) },
    ]);
    f.reply('dbo.CheckBusinessReadAccess', [{ json: JSON.stringify({ revision: 4 }) }]);
    await store.administration(actor, undefined, { page: 2, search: 'Example' });
    assert.equal(f.calls.at(-2)?.inputs.directory_page, 2);
    assert.equal(f.calls.at(-2)?.inputs.directory_search, 'Example');
  } finally {
    await f.finish();
  }
});
