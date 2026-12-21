import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalAccessStore } from '../src/modules/access/local-access-store.js';
import { rolePresets } from '../src/modules/access/role-presets.js';
import { AssistantService } from '../src/modules/ai/assistant.js';
import { ToolRegistry } from '../src/modules/ai/tool-registry.js';
import {
  peopleSearchQuery,
  type BusinessDashboard,
  type BusinessStore,
} from '../src/modules/business/index.js';
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
test('conversational matching binds actor, supplies a server-backed result query and denies forged selectors', async () => {
  const access = await LocalAccessStore.open(),
    state = access.snapshot(),
    person = state.people[0];
  state.roles[0].permissions = structuredClone(rolePresets[0].permissions);
  person.business = {
    personalBaseline: true,
    systemAdmin: false,
    view: true,
    export: true,
    manage: false,
    amend: false,
    matchingView: true,
    matchingRun: true,
    scopes: [
      {
        id,
        bundle: 'BUSINESS_OPERATIONS',
        kind: 'ORGANIZATION',
        scopeId: null,
        label: 'Organization',
        effect: 'ALLOW',
        validUntil: null,
        reason: 'test',
      },
    ],
  };
  access.snapshot = () => structuredClone(state);
  let reads = 0;
  const query = peopleSearchQuery({ skills: [{ id, minRank: 2 }], certifications: [] });
  const business = {
    peopleSearch: async (actor: string, q: typeof query) => {
      assert.equal(actor, person.id);
      reads++;
      return {
        query: q,
        context: { asOf: '2026-10-14T00:00:00Z', scopes: [] },
        total: 0,
        eligibleTotal: 0,
        required: 1,
        page: 1,
        pageSize: 25,
        requirements: [],
        rows: [],
      };
    },
  } as unknown as BusinessStore;
  let rounds = 0;
  const provider = {
    name: 'fixture',
    complete: async () =>
      ++rounds === 1
        ? {
            content: '',
            calls: [
              {
                id: 'search',
                type: 'function' as const,
                function: { name: 'business_people_search', arguments: JSON.stringify(query) },
              },
            ],
          }
        : { content: 'No people meet these requirements based on the current records.', calls: [] },
  };
  const service = new AssistantService(
    access,
    undefined,
    provider,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    business,
  );
  const reply = await service.chat(person.id, { message: 'Find people for audit log work' });
  assert.match(reply.reply, /people meet/);
  assert.ok('peopleSearch' in reply);
  assert.deepEqual(reply.peopleSearch, { query });
  assert.equal(reads, 1);
  const registry = new ToolRegistry(
    access,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    business,
  );
  await assert.rejects(
    registry.execute(
      person.id,
      'business_people_search',
      { ...query, personId: id },
      AbortSignal.timeout(5000),
    ),
  );
  person.business.matchingRun = false;
  await assert.rejects(
    registry.execute(person.id, 'business_people_search', query, AbortSignal.timeout(5000)),
    /permission/,
  );
  assert.equal(reads, 1);
});

test('matching accepts a skill without a requested rank or additional filters', () => {
  assert.deepEqual(peopleSearchQuery({ skills: [{ id }] }).skills, [{ id, minRank: 1 }]);
  assert.deepEqual(peopleSearchQuery({ certifications: [id] }).skills, []);
  assert.throws(() => peopleSearchQuery({}), /at least one published skill or active certificate/);
});

test('an invalid matching call recovers with parallel exact skill and certificate reads', async () => {
  const access = await LocalAccessStore.open();
  const state = access.snapshot();
  const actor = state.people[0];
  actor.business = {
    personalBaseline: true,
    systemAdmin: false,
    view: true,
    export: false,
    manage: false,
    amend: false,
    matchingView: true,
    matchingRun: true,
    scopes: [
      {
        id,
        bundle: 'BUSINESS_OPERATIONS',
        kind: 'ORGANIZATION',
        scopeId: null,
        label: 'Organization',
        effect: 'ALLOW',
        validUntil: null,
        reason: 'test',
      },
    ],
  };
  state.roles[0].permissions = structuredClone(rolePresets[0].permissions);
  access.snapshot = () => structuredClone(state);
  const reads: string[] = [];
  let releaseReads!: () => void;
  const bothReadsStarted = new Promise<void>(resolve => {
    releaseReads = resolve;
  });
  const code = '000123';
  const context = {
    actorId: actor.id,
    revision: 1,
    asOf: '2026-11-30T00:00:00Z',
    canView: true,
    canExport: false,
    canManage: false,
    canAmend: false,
    canMatch: true,
    canApprove: false,
    personalBaseline: true,
    scopes: [],
  };
  const business: BusinessStore = {
    context: async () => context,
    administration: async () => assert.fail('No administration'),
    change: async () => assert.fail('No writes'),
    workflow: async () => assert.fail('No workflows'),
    peopleSearch: async () => assert.fail('Missing criteria must not execute matching.'),
    dashboard: async (actorId, query): Promise<BusinessDashboard> => {
      assert.equal(actorId, actor.id);
      assert.equal(query.search, code);
      assert.equal(query.exactEmployeeCode, code);
      reads.push(query.dataset);
      if (reads.length === 2) releaseReads();
      await bothReadsStarted;
      return {
        context,
        summary: { employees: 2, certified: 1, skilled: 1, pending: 0, expired: 0, expiring: 0 },
        coverage: [],
        distribution: [],
        expiry: [],
        activity: [],
        page: 1,
        pageSize: 25,
        total: 2,
        rows: [
          {
            employeeCode: code,
            name: query.dataset === 'skills' ? 'TypeScript' : 'Azure Fundamentals',
          },
          { employeeCode: code + '4', name: 'Different employee record' },
        ],
      };
    },
  };
  const call = (name: string, args: object) => ({
    id: name,
    type: 'function' as const,
    function: { name, arguments: JSON.stringify(args) },
  });
  let round = 0;
  const service = new AssistantService(
    access,
    undefined,
    {
      name: 'fixture',
      complete: async (messages, tools) => {
        if (++round === 1) return { content: '', calls: [call('business_people_search', {})] };
        if (round === 2) {
          assert.match(messages.at(-1)!.content, /ask one focused question/);
          assert.ok(tools.some(tool => tool.function.name === 'business_skills'));
          return {
            content: '',
            calls: [
              call('business_skills', { employeeCode: code, status: 'APPROVED' }),
              call('business_certifications', { employeeCode: code, status: 'APPROVED' }),
            ],
          };
        }
        const retrieved = messages.filter(message => message.role === 'tool');
        assert.deepEqual(
          retrieved.slice(-2).map(message => message.tool_call_id),
          ['business_skills', 'business_certifications'].map(id =>
            round === 3 ? id : id + '_repeat',
          ),
        );
        const facts = retrieved.map(message => message.content).join('\n');
        assert.match(facts, /TypeScript/);
        assert.match(facts, /Azure Fundamentals/);
        assert.doesNotMatch(facts, /Different employee record/);
        if (round === 3) {
          return {
            content: '',
            calls: [
              call('business_skills', { employeeCode: code, status: 'APPROVED' }),
              call('business_certifications', { employeeCode: code, status: 'APPROVED' }),
            ].map(toolCall => ({ ...toolCall, id: toolCall.id + '_repeat' })),
          };
        }
        return { content: 'TypeScript and Azure Fundamentals.', calls: [] };
      },
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    business,
  );
  const result = await service.chat(actor.id, {
    message: `can you search what skills certification do ${code} have`,
  });
  assert.equal(result.reply, 'TypeScript and Azure Fundamentals.');
  assert.deepEqual(reads.sort(), ['certifications', 'skills']);
  assert.ok(!('peopleSearch' in result));
});
