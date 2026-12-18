import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { transformSync } from 'esbuild';

test('saved-draft bootstrap stays locked on failure or locked status, supports retry and ignores cancellation', async () => {
  const source = await fs.readFile(
    new URL('../src/capabilities/CapabilityComposer.tsx', import.meta.url),
    'utf8',
  );
  const start = source.indexOf('    async function restoreSavedDraft()'),
    end = source.indexOf('    void restoreSavedDraft();', start);
  const code = transformSync(source.slice(start, end) + '\nrestoreSavedDraft();', {
    loader: 'ts',
  }).code;
  const state = { ready: false, initializing: true, error: '', restored: 0 };
  let mode = 'fail';
  const abort = new AbortController();
  const scope: any = {
    abort,
    root: '/api/capability-submissions',
    submissionId: 'saved',
    json: async (path: string) => {
      assert.equal(path, '/api/capability-submissions/saved');
      if (mode === 'fail') throw Error('Temporary read failure');
      if (mode === 'cancel') abort.abort();
      return { status: mode === 'locked' ? 'SUBMITTED' : 'DRAFT' };
    },
    sync: () => state.restored++,
    setDraftReady: (v: boolean) => (state.ready = v),
    setDraftLoading: (v: boolean) => (state.initializing = v),
    setError: (v: string) => (state.error = v),
  };
  await vm.runInNewContext(code, scope);
  assert.equal(state.ready, false);
  assert.equal(state.initializing, false);
  assert.equal(state.restored, 0);
  mode = 'locked';
  await vm.runInNewContext(code, scope);
  assert.equal(state.ready, false);
  assert.match(state.error, /already locked/);
  mode = 'success';
  await vm.runInNewContext(code, scope);
  assert.equal(state.ready, true);
  assert.equal(state.restored, 1);
  assert.equal(state.error, '');
  mode = 'cancel';
  state.ready = false;
  await vm.runInNewContext(code, scope);
  assert.equal(state.ready, false);
  assert.equal(state.restored, 1);
});
