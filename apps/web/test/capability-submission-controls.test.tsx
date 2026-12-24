import test, { after, afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { render, settle, closeBrowser, demoResponse } from './support/browser';
import { component, MemoryRouter, refreshDevelopmentLogin, click } from './support/interactions';
const { CapabilitySubmissions } = component<
  typeof import('../src/capabilities/CapabilitySubmissions')
>('capabilities/CapabilitySubmissions.tsx');

const root = '/api/capability-submissions';
const draft = {
  id: 'submission-1',
  label: 'SQL reporting and Azure',
  status: 'DRAFT',
  canEdit: true,
  revision: 7,
  skills: 1,
  certifications: 1,
};
let records: (typeof draft)[], view: Awaited<ReturnType<typeof render>> | undefined;
let readFailure: number;
beforeEach(async () => {
  records = [{ ...draft }];
  readFailure = 0;
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input);
    if (url === '/api/dev-login') return demoResponse();
    if (url === root + '?view=mine')
      return readFailure
        ? Response.json(
            { error: { message: 'Current draft access denied' } },
            { status: readFailure },
          )
        : Response.json({ records });
    throw Error('Unexpected submission request ' + url);
  });
  await refreshDevelopmentLogin();
});
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  mock.restoreAll();
});
after(closeBrowser);
async function mount() {
  view = await render(
    <MemoryRouter>
      <CapabilitySubmissions />
    </MemoryRouter>,
  );
  await settle();
  await settle();
}
test('submission cards retain Continue and leave deletion to the personal record', async () => {
  await mount();
  assert.ok(document.querySelector('.cap-submission-card'));
  assert.doesNotMatch(document.body.textContent!, /Delete draft/);
  assert.equal(document.querySelector('[aria-label^="Delete"]'), null);
  assert.match(document.body.textContent!, /Continue/);
});

test('fresh permission denial hides the submission until retry', async () => {
  await mount();
  readFailure = 403;
  await act(async () => window.dispatchEvent(new Event('own-skills-updated')));
  await settle();
  assert.equal(document.querySelector('.cap-submission-card'), null);
  assert.match(document.body.textContent!, /Current draft access denied/);
  readFailure = 0;
  await click('Retry');
  assert.ok(document.querySelector('.cap-submission-card'));
});

test('recent draft expansion does not expose submitted records in the personal draft list', async () => {
  records = Array.from({ length: 7 }, (_, i) => ({
    ...draft,
    id: 'submission-' + (i + 1),
    label: 'Reporting draft ' + (i + 1),
    status: i === 6 ? 'SUBMITTED' : 'DRAFT',
  }));
  await mount();
  const count = () => document.querySelectorAll('.cap-submission-card').length;
  assert.equal(count(), 5);
  await click('Show all recent submissions');
  assert.equal(count(), 6);
  assert.doesNotMatch(document.body.textContent!, /Reporting draft 7/);
  await click('Show fewer');
  assert.equal(count(), 5);
});
