import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/create-app.js';
import { LocalAccessStore } from '../src/modules/access/local-access-store.js';
import { previewAccessChange, recheckAccessChange } from '../src/modules/access/access-preview.js';
import { resolvedDirectReportManagers } from '../src/modules/access/effective-access.js';

const peak = process.env.WORKSPACE_PEAK_TEST === '1';
const size = peak ? 15000 : 8000;
test(
  size + '-person directory previews reporting changes and preserves the review policy',
  async () => {
    const state = (await LocalAccessStore.open()).snapshot();
    const admin = state.people[0];
    const employee = (index: number) => ({
      id: 'employee-' + index,
      displayName: 'Employee ' + index,
      employeeCode: 'E-' + index,
      active: true,
      roleIds: [],
      overrides: [],
    });
    state.people.push(...Array.from({ length: size - 1 }, (_, index) => employee(index + 1)));
    state.reporting = state.people.slice(1).map((person, index) => ({
      personId: person.id,
      managerId:
        index === 0 ? admin.id : index < 20 ? 'employee-1' : 'employee-' + ((index % 19) + 2),
    }));
    const originalManagers = resolvedDirectReportManagers(state);
    assert.equal(originalManagers.size, 21);
    for (const person of state.people) person.hasDirectReports = originalManagers.has(person.id);
    const manager = state.people[1];
    const input = {
      ...manager,
      kind: 'person',
      revision: state.revision,
      active: false,
    };
    const started = performance.now();
    const preview = await previewAccessChange(state, admin.id, input);
    assert.equal(preview.impacts.length, 21);
    assert.ok(preview.impacts.some(impact => impact.personId === admin.id));
    assert.ok(preview.impacts.some(impact => impact.personId === 'employee-2'));
    assert.ok(
      preview.impacts.every(impact =>
        impact.changes.some(change => change.action === 'skill.verify' && !change.allowed),
      ),
    );
    await recheckAccessChange(state, admin.id, { ...input, previewReceipt: preview.receipt });
    assert.equal(state.people.length, size);
    assert.equal(manager.active, true);
    console.log('Access preview and recheck: %d ms', Math.round(performance.now() - started));
    const store = LocalAccessStore.fromState(state);
    const app = createApp({
      verify: async header => {
        if (header !== 'Bearer trusted') throw Error();
        return { tenantId: 'fixture', objectId: 'fixture' };
      },
      profile: async () => undefined,
      resolveAccess: async () => admin.id,
      access: store,
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { Authorization: 'Bearer trusted', 'Content-Type': 'application/json' };
    try {
      const paths = [
        '/api/access',
        '/api/access?summary=1',
        '/api/access/directory?kind=people&search=Employee',
        '/api/effective-access',
        '/api/workspace',
        '/api/dashboard',
        '/api/notifications',
      ];
      const start = performance.now();
      const results = await Promise.all(
        paths.map(async path => {
          const response = await fetch(base + path, { headers });
          assert.equal(response.status, 200, path);
          return response.json();
        }),
      );
      assert.equal(results[0].people.length, size);
      assert.equal(results[1].people.length, 0);
      assert.equal(results[2].total, size - 1);
      assert.equal(results[2].items.length, 10);
      console.log('7 concurrent HTTP reads: %d ms', Math.round(performance.now() - start));
      if (peak) {
        for (const concurrency of [8, 16, 32, 64]) {
          const began = performance.now();
          const times = await Promise.all(
            Array.from({ length: concurrency }, async (_, index) => {
              const path = paths[index % paths.length];
              const t = performance.now();
              const response = await fetch(base + path, { headers });
              assert.equal(response.status, 200, path);
              const body = await response.json();
              if (path === '/api/access') assert.equal(body.people.length, size);
              if (path.includes('directory')) assert.equal(body.total, size - 1);
              return performance.now() - t;
            }),
          );
          times.sort((a, b) => a - b);
          console.log(
            'HTTP burst',
            concurrency,
            'p95 ms',
            Math.ceil(times[Math.ceil(concurrency * 0.95) - 1]),
            'requests/sec',
            ((concurrency * 1000) / (performance.now() - began)).toFixed(2),
          );
        }
      }
    } finally {
      server.close();
      await once(server, 'close');
    }
  },
);
