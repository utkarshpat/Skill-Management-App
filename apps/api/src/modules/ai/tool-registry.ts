import {
  businessExperienceQuery,
  businessQuery,
  identifier,
  peopleSearchQuery,
  type BusinessStore,
} from '../business/index.js';
import { readActorAccess, readReviewAccess } from '../access/index.js';
import { AccessError } from '../../shared/errors.js';

import {
  can,
  canReviewAssigned,
  permissionCatalogue,
  actionRegistry,
  effectiveAccessSummary,
  templateFeatureAvailable,
  type AccessStore,
  type LocalAccessState,
  type LocalPerson,
} from '../access/index.js';

import type { OrganizationStore, OwnOrganization } from '../organization/index.js';

import type { WorkflowStore } from '../workflows/index.js';

import type { LearningStore } from '../learning/index.js';

import {
  teamGapArguments,
  teamGapReport,
  type ClaimsStore,
  type CatalogueStore,
  type CertificationStore,
  type CapabilitySubmissionStore,
  type SqlDomainExperience,
  certificationAccess,
  personalPortfolioQuery,
  skillType,
} from '../skills/index.js';

import { assistantCapabilities } from './capabilities.js';

export interface ToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: object };
}

interface Source {
  label: string;
  url?: string;
}

interface ToolContext {
  state: LocalAccessState;
  person: LocalPerson;
  signal: AbortSignal;
  args: Record<string, unknown>;
}

interface RegisteredTool {
  definition: ToolDefinition;

  permission: (state: LocalAccessState, person: LocalPerson) => boolean;

  source: Source;

  validate?: (args: unknown) => Record<string, unknown>;

  read: (context: ToolContext) => Promise<object>;
}

export class MatchingCriteriaError extends AccessError {}

function assistantRecordDestination(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const id = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  return [
    new RegExp(`^/requests\\?record=${id}$`, 'i'),
    new RegExp(`^/my-skills\\?claim=${id}$`, 'i'),
    new RegExp(`^/my-skills\\?submission=${id}$`, 'i'),
    new RegExp(`^/certifications\\?record=${id}$`, 'i'),
    new RegExp(`^/skill-reviews\\?claim=${id}$`, 'i'),
    new RegExp(`^/skill-reviews\\?submission=${id}&tab=queue$`, 'i'),
    new RegExp(`^/skill-reviews\\?type=certifications&certification=${id}$`, 'i'),
  ].some(pattern => pattern.test(value))
    ? value
    : undefined;
}

function withAssistantNavigation(data: Record<string, unknown>, destination: string | undefined) {
  return destination ? { ...data, assistantNavigation: destination } : data;
}

const definition = (name: string, description: string): ToolDefinition => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
});

function skillSearchArguments(value: unknown, allowSkill = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AccessError(400, 'Enter valid search arguments.');
  const { skillType: requestedType, ...search } = value as Record<string, unknown>;
  const type = skillType(requestedType);
  return { ...searchArguments(search, allowSkill), ...(type ? { skillType: type } : {}) };
}

function searchArguments(value: unknown, allowSkill = false): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AccessError(400, 'Enter valid search arguments.');

  const args = value as Record<string, unknown>;

  if (
    Object.keys(args).some(
      key => !['search', 'page', ...(allowSkill ? ['skillId'] : [])].includes(key),
    ) ||
    (args.search !== undefined && (typeof args.search !== 'string' || args.search.length > 100)) ||
    (args.page !== undefined &&
      (!Number.isSafeInteger(args.page) || Number(args.page) < 1 || Number(args.page) > 100))
  )
    throw new AccessError(400, 'Choose a valid search and page.');

  if (
    args.skillId !== undefined &&
    (typeof args.skillId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(args.skillId))
  )
    throw new AccessError(400, 'Choose a valid published skill.');

  return {
    search: typeof args.search === 'string' ? args.search.trim().replace(/\s+/g, ' ') : '',
    page: args.page ?? 1,
    ...(args.skillId !== undefined ? { skillId: String(args.skillId).toLowerCase() } : {}),
  };
}

const searchSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    search: { type: 'string', maxLength: 100 },
    page: { type: 'integer', minimum: 1, maximum: 100 },
  },
};

// Provider-independent tool registry and policy gateway. No tool can choose an actor,

// workspace, SQL query, URL or write action; the authenticated application supplies these.

export class ToolRegistry {
  private entries = new Map<string, RegisteredTool>();

  constructor(
    private access: AccessStore,
    organization?: OrganizationStore,
    claims?: ClaimsStore,
    catalogue?: CatalogueStore,
    learning?: LearningStore,
    workflows?: WorkflowStore,
    business?: BusinessStore,
    certifications?: CertificationStore,
    ownOrganization?: (actor: string) => Promise<OwnOrganization>,
    capabilitySubmissions?: CapabilitySubmissionStore,
    domainExperience?: Pick<SqlDomainExperience, 'readOwn'>,
  ) {
    if (business?.peopleSearch)
      this.entries.set('business_people_search', {
        definition: {
          type: 'function',
          function: {
            name: 'business_people_search',
            description:
              'Find candidates who meet requirements for work. For a specified employee use record tools. Requires at least one skill or certificate resolved with business_matching_options. Minimum level and other filters are optional. Uses reviewed skills and current approved credentials. Missing evidence is not established; availability is not assessed. eligibleTotal and total are exact; rows are a page.',
            parameters: {
              type: 'object',
              additionalProperties: false,
              properties: {
                scopeId: {
                  type: 'string',
                  format: 'uuid',
                  description:
                    'Only an authorizedScopes.id responsibility ID; omit for authorized union.',
                },
                hierarchyId: {
                  type: 'string',
                  format: 'uuid',
                  description:
                    'Optional authorizedHierarchy.id returned by analytics. Narrows authorized people to a Delivery Unit, Portfolio/Division or Accounts/Clients placement. Never guess IDs.',
                },
                skills: {
                  type: 'array',
                  maxItems: 20,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['id'],
                    properties: {
                      id: { type: 'string', format: 'uuid' },
                      minRank: { type: 'integer', minimum: 1, maximum: 4 },
                    },
                  },
                },
                certifications: {
                  type: 'array',
                  maxItems: 20,
                  items: { type: 'string', format: 'uuid' },
                },
                headcount: { type: 'integer', minimum: 1, maximum: 10000 },
                onlyEligible: { type: 'boolean' },
                page: { type: 'integer', minimum: 1, maximum: 10000 },
              },
            },
          },
        },
        permission: (s, p) => can(s, p, 'matching.view') && can(s, p, 'matching.run'),
        validate: args => {
          try {
            return { ...peopleSearchQuery(args) };
          } catch (error) {
            if (!(error instanceof AccessError) || error.status !== 400) throw error;
            throw new MatchingCriteriaError(error.status, error.message);
          }
        },
        source: { label: 'Find people · Authorized matching' },
        read: async ({ person, args }) => {
          const result = await business.peopleSearch!(person.id, peopleSearchQuery(args));
          return {
            query: result.query,
            required: result.required,
            total: result.total,
            eligibleTotal: result.eligibleTotal,
            asOf: result.context.asOf,
            context: { canExport: result.context.canExport },
            hierarchy: result.query.hierarchyId
              ? result.context.hierarchy?.find(n => n.id === result.query.hierarchyId)?.name
              : undefined,
            page: result.page,
            pageSize: result.pageSize,
            requirements: result.requirements,
            scope: result.query.scopeId
              ? result.context.scopes.find(s => s.id === result.query.scopeId)?.label
              : 'All authorized scopes',
            rows: result.rows.slice(0, 3).map(row => ({
              ...row,
              criteria: row.criteria.map(({ name, matched }) => ({ name, matched })),
            })),
            previewOnly: true,
          };
        },
      });
    if (capabilitySubmissions)
      for (const view of ['mine', 'queue'] as const)
        this.entries.set(
          view === 'mine' ? 'my_capability_submissions' : 'assigned_capability_submissions',
          {
            definition: definition(
              view === 'mine' ? 'my_capability_submissions' : 'assigned_capability_submissions',
              view === 'mine'
                ? 'Read recent own linked skill/certificate submissions and their review progress. No uploaded file contents.'
                : 'Read combined pending approval requests assigned to the current direct manager. These requests are excluded from standalone skill/certificate queues; include this tool when answering pending approval questions. No uploaded file contents.',
            ),
            permission: (s, p) =>
              can(s, p, 'profile.view', true) &&
              (view === 'mine' ? can(s, p, 'skill.view', true) : canReviewAssigned(s, p)),
            source: {
              label:
                view === 'mine' ? 'Linked capability submissions' : 'Combined capability reviews',
              url: view === 'mine' ? '/my-skills' : '/skill-reviews',
            },
            read: async ({ person }) => {
              const value = await capabilitySubmissions.run(
                person.id,
                view === 'mine' ? 'MINE' : 'QUEUE',
                {},
              );
              const data = {
                records: (value.records ?? []).slice(0, 20),
                hasMore: (value.records ?? []).length > 20,
                policy:
                  'One request may contain multiple skill and credential items. A linked certificate does not automatically establish proficiency; approval decisions remain independent.',
              };
              const onlyRecord = value.records?.length === 1 ? value.records[0] : undefined;
              return withAssistantNavigation(
                data,
                onlyRecord
                  ? view === 'mine'
                    ? `/my-skills?submission=${encodeURIComponent(onlyRecord.id)}`
                    : `/skill-reviews?submission=${encodeURIComponent(onlyRecord.id)}&tab=queue`
                  : undefined,
              );
            },
          },
        );
    if (capabilitySubmissions)
      this.entries.set('credential_catalogue_search', {
        definition: {
          type: 'function',
          function: {
            name: 'credential_catalogue_search',
            description:
              'Search active published credential definitions and related published skills for your own learning next steps. Suggest only returned names and issuers; catalogue presence does not establish exam eligibility, achievement or proficiency. No personal files, claims or writes.',
            parameters: searchSchema,
          },
        },
        validate: args => searchArguments(args),
        permission: (s, p) =>
          can(s, p, 'profile.view', true) &&
          can(s, p, 'skill.view', true) &&
          can(s, p, 'skill.claim', true) &&
          can(s, p, 'skill.view', false),
        source: { label: 'Published credential catalogue', url: '/my-skills' },
        read: async ({ person, args }) => {
          const page = Number(args.page);
          const value = await capabilitySubmissions.run(person.id, 'CATALOGUE', {
            search: String(args.search),
            page,
          });
          return {
            total: Number(value.total),
            page,
            pageSize: 10,
            hasMore: page * 10 < Number(value.total),
            credentials: (value.credentials ?? []).slice(0, 10).map((d: any) => ({
              id: d.id,
              name: d.name,
              provider: d.provider,
              category: d.category,
              description: d.description,
              relatedSkills: (d.relatedSkills ?? [])
                .slice(0, 10)
                .map((s: any) => ({ id: s.id, name: s.name, category: s.category })),
            })),
            policy:
              'Learning completion is recorded activity, not certification achievement or verified skill proficiency. Recommend a returned catalogue option as a possible next step without asserting exam eligibility; the employee must confirm experience and upload an earned certificate before review. Related skills are limited to ten catalogue matches per credential; do not infer proficiency levels.',
          };
        },
      });
    if (certifications) {
      for (const view of ['mine', 'queue'] as const) {
        const name = view === 'mine' ? 'my_certifications' : 'assigned_certification_reviews';
        this.entries.set(name, {
          definition: {
            type: 'function',
            function: {
              name,
              description:
                view === 'mine'
                  ? 'Read your saved certifications and validity. When both are requested, call this alongside my_skills or my_skill_status in the same round. Search and paginate; total is all matches. Page validity counts are not portfolio totals. Cannot choose another person or read files.'
                  : 'Read submitted certifications assigned to you for current direct-manager review. Not all team credentials; does not include other reviewers or private drafts. Read-only.',
              parameters: searchSchema,
            },
          },
          validate: searchArguments,
          permission: (state, person) =>
            can(state, person, 'skill.view', true) &&
            (view === 'mine' || canReviewAssigned(state, person)),
          source: {
            label: view === 'mine' ? 'Your certifications' : 'Assigned certification reviews',
            url: view === 'mine' ? '/certifications' : '/skill-reviews?type=certifications',
          },
          read: async ({ person, args }) => {
            const page = Number(args.page),
              today = new Date().toISOString().slice(0, 10);
            const result = await certifications.read(person.id, {
              view,
              page,
              search: String(args.search),
            });
            if (view === 'mine' && result.records.some(record => record.personId !== person.id))
              throw new AccessError(403, 'Personal certification scope changed.');
            if (view === 'queue') {
              const fresh = await readReviewAccess(this.access, person.id);
              const reviewer = fresh.people.find(item => item.id === person.id && item.active);
              if (
                !reviewer ||
                result.records.some(
                  record => !certificationAccess(fresh, reviewer, record).canReview,
                )
              )
                throw new AccessError(403, 'Review assignments changed. Refresh the queue.');
            }
            const data = {
              total: result.total,
              page,
              pageSize: 25,
              hasMore: page * 25 < result.total,
              asOfUtc: today,
              records: result.records.map(record => ({
                certification: record.certificationName,
                ...(record.relatedSkills
                  ? { relatedSkills: record.relatedSkills.map(s => s.name) }
                  : {}),
                provider: record.provider,
                category: record.category,
                reviewStatus: record.status,
                portfolioState: record.supersededById
                  ? 'Renewed — previous version retained in history'
                  : 'Current portfolio record',
                issued: record.certificationDate,
                expires: record.expiryDate,
                ...(view === 'queue' ? { person: record.name } : {}),
                validity: record.supersededById
                  ? 'Historical — replaced by an approved renewal'
                  : !record.expiryDate
                    ? 'No expiry'
                    : record.expiryDate < today
                      ? 'Expired'
                      : (Date.parse(record.expiryDate + 'T12:00:00Z') -
                            Date.parse(today + 'T12:00:00Z')) /
                            86400000 <=
                          90
                        ? 'Expires soon'
                        : 'Current',
              })),
              policy:
                'Total includes retained renewal history. Superseded records are not current holdings or renewal attention. Approved is an internal decision, not issuer verification or proof of current validity. Expiry is independent. Expires soon means within 90 days, including today. Page results are not aggregate validity counts. Reminder milestones are evaluated on notification reads; do not promise background email or scheduled delivery.',
            };
            const onlyRecord = result.records.length === 1 ? result.records[0] : undefined;
            return withAssistantNavigation(
              data,
              onlyRecord
                ? view === 'mine'
                  ? `/certifications?record=${encodeURIComponent(onlyRecord.id)}`
                  : `/skill-reviews?type=certifications&certification=${encodeURIComponent(onlyRecord.id)}`
                : undefined,
            );
          },
        });
      }
    }
    if (business) {
      if (business.domainExperience)
        this.entries.set('business_domain_experience', {
          definition: {
            type: 'function',
            function: {
              name: 'business_domain_experience',
              description:
                'Read approved work-domain experience in current Analytics scope. Combine optional work domain, industry, duration, recency, level, employee, skill, vendor or certificate filters. Months are distinct worked calendar months per employee and domain. Highest level is based on approved entries. Results do not establish staffing availability.',
              parameters: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  ...Object.fromEntries(
                    ['domain', 'industry', 'employee', 'skill', 'vendor', 'certificate'].map(
                      key => [key, { type: 'string', maxLength: 100 }],
                    ),
                  ),
                  scopeId: {
                    type: 'string',
                    format: 'uuid',
                    description:
                      'Use a known authorized Analytics responsibility ID, or omit for the authorized union.',
                  },
                  hierarchyId: {
                    type: 'string',
                    format: 'uuid',
                    description: 'Use a known authorized hierarchy ID to narrow placement.',
                  },
                  skillType: { type: 'string', enum: ['TECHNICAL', 'FUNCTIONAL'] },
                  minRank: { type: 'integer', minimum: 1, maximum: 4 },
                  minMonths: { type: 'integer', minimum: 0, maximum: 1200 },
                  withinMonths: { type: 'integer', minimum: 0, maximum: 1200 },
                  page: { type: 'integer', minimum: 1, maximum: 10000 },
                  sort: { type: 'string', enum: ['experience', 'level', 'recent', 'employee'] },
                },
              },
            },
          },
          permission: (state, person) => can(state, person, 'reports.view'),
          source: {
            label: 'Analytics · Approved domain experience',
            url: '/business?view=domain-experience',
          },
          validate: businessExperienceQuery,
          read: async ({ person, args }) => {
            const query = businessExperienceQuery(args);
            const result = await business.domainExperience!(person.id, query);
            return {
              ...result,
              filters: query,
              hasMore: result.page * result.pageSize < result.total,
            };
          },
        });
      for (const [name, description, dataset] of [
        [
          'business_insights',
          'Read current authorized Analytics counts, approved skill coverage, credential distribution and submission/review trends. Coverage is an as-of snapshot; activity dates apply only to event trends. Private drafts, notes and files are excluded.',
          'people',
        ],
        [
          'credential_expiry',
          'Read the scoped credential renewal queue and expiry buckets. Manager review and calendar validity are independent; expired approved records are not current certification. Never claim issuer validation.',
          'certifications',
        ],
        [
          'business_skills',
          'Read submitted skill claims and their review status, recorded level and dates within authorized Analytics scope. Use search with the employee name or code for a specified person. Use status APPROVED for approved holdings. chartRank is the shared four-level scale; a missing chartRank means the recorded level is not comparable. Private drafts, notes and files are excluded.',
          'skills',
        ],
        [
          'business_certifications',
          'Read a bounded page of submitted credential records in your authorized Analytics scope, including credential name, issuer, employee, approval status and dates. Use for follow-ups asking which certificate or whose credential, including records behind an expiry count. Set status APPROVED for approved holdings; use validity EXPIRED for expired credentials. This does not read private notes or files or grant approval authority.',
          'certifications',
        ],
        [
          'business_people',
          'Read a bounded page of currently authorized people and reviewed holding counts. Multi-project unions are deduplicated. No private profile fields.',
          'people',
        ],
      ] as const) {
        const employeeRecords = name === 'business_skills' || name === 'business_certifications';
        this.entries.set(name, {
          definition: {
            type: 'function',
            function: {
              name,
              description,
              parameters: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  ...(name === 'business_insights'
                    ? {
                        dataset: {
                          type: 'string',
                          enum: ['people', 'skills', 'certifications', 'submissions'],
                        },
                      }
                    : {}),
                  scopeId: {
                    type: 'string',
                    format: 'uuid',
                    description:
                      'Optional authorizedScopes.id returned by a business tool. This is a responsibility ID, never a Delivery Unit, account/client, project or employee ID. Omit for your authorized scope union; never guess an ID.',
                  },
                  hierarchyId: {
                    type: 'string',
                    format: 'uuid',
                    description:
                      'Optional authorizedHierarchy.id from analytics; narrowing placement filter only. Never guess IDs.',
                  },
                  search: {
                    type: 'string',
                    maxLength: 100,
                    description:
                      'Employee name or employee code only; this does not search credential names.',
                  },
                  ...(employeeRecords
                    ? {
                        employeeCode: {
                          type: 'string',
                          maxLength: 40,
                          description: 'Exact employee code. Use instead of search when known.',
                        },
                      }
                    : {}),
                  page: { type: 'integer', minimum: 1, maximum: 10000 },
                  validity: {
                    type: 'string',
                    enum: [
                      '',
                      'CURRENT',
                      'EXPIRED',
                      '14',
                      '30',
                      '60',
                      '90',
                      '15_30',
                      '31_60',
                      '61_90',
                      'NO_EXPIRY',
                      'LATER',
                    ],
                  },
                  issuer: { type: 'string', maxLength: 120 },
                  category: { type: 'string', maxLength: 80 },
                  skillId: { type: 'string', format: 'uuid' },
                  ...(name === 'business_skills' || name === 'business_insights'
                    ? {
                        skillType: { type: 'string', enum: ['TECHNICAL', 'FUNCTIONAL'] },
                        vendor: { type: 'string', maxLength: 100 },
                        skillName: { type: 'string', maxLength: 100 },
                      }
                    : {}),
                  minRank: { type: 'integer', minimum: 1, maximum: 4 },
                  maxRank: { type: 'integer', minimum: 1, maximum: 4 },
                  status: {
                    type: 'string',
                    enum: ['', 'SUBMITTED', 'APPROVED', 'CHANGES_REQUESTED', 'REJECTED'],
                  },
                  from: { type: 'string', format: 'date' },
                  to: { type: 'string', format: 'date' },
                },
              },
            },
          },
          permission: (state, person) => can(state, person, 'reports.view'),
          source: { label: 'Analytics · Authorized analytics', url: '/business' },
          validate: args => {
            const q = args as Record<string, unknown>;
            if (
              Object.keys(q).some(
                key =>
                  !(key === 'dataset' && name === 'business_insights') &&
                  !(key === 'employeeCode' && employeeRecords) &&
                  !(
                    ['skillType', 'vendor', 'skillName'].includes(key) &&
                    (name === 'business_skills' || name === 'business_insights')
                  ) &&
                  ![
                    'scopeId',
                    'hierarchyId',
                    'search',
                    'page',
                    'validity',
                    'issuer',
                    'from',
                    'to',
                    'category',
                    'skillId',
                    'minRank',
                    'maxRank',
                    'status',
                  ].includes(key),
              )
            )
              throw new AccessError(400, 'Unsupported business filter.');
            const { employeeCode, ...filters } = q;
            if (employeeCode !== undefined) {
              if (
                typeof employeeCode !== 'string' ||
                !employeeCode.trim() ||
                employeeCode.length > 40 ||
                filters.search !== undefined
              )
                throw new AccessError(400, 'Use one exact employee code or a name search.');
              return {
                ...businessQuery({ dataset, ...filters, search: employeeCode.trim() }),
                employeeCode: employeeCode.trim(),
              };
            }
            return { ...businessQuery({ dataset, ...filters }) };
          },
          read: async ({ person, args }) => {
            const { employeeCode, ...filters } = args;
            const query = {
              ...businessQuery(filters),
              ...(typeof employeeCode === 'string' ? { exactEmployeeCode: employeeCode } : {}),
            };
            const result = await business.dashboard(person.id, query);
            const rows =
              typeof employeeCode === 'string'
                ? result.rows.filter(
                    row =>
                      typeof row.employeeCode === 'string' &&
                      row.employeeCode.toUpperCase() === employeeCode.toUpperCase(),
                  )
                : result.rows;
            const hasMore = result.page * result.pageSize < result.total;
            const scopes = result.context.scopes.filter(scope => scope.effect === 'ALLOW');
            const hierarchy = result.context.hierarchy ?? [];
            return {
              asOf: result.context.asOf,
              scopeLabel: query.scopeId
                ? (scopes.find(scope => scope.id === query.scopeId)?.label ??
                  'Selected authorized scope')
                : scopes.some(scope => scope.kind === 'ORGANIZATION')
                  ? 'Organization'
                  : 'All authorized scopes',
              placementLabel: hierarchy.find(node => node.id === query.hierarchyId)?.name,
              filters: args,
              authorizedHierarchy: hierarchy,
              authorizedScopes: scopes.map(scope => ({
                id: scope.id,
                kind: scope.kind,
                label: scope.label,
              })),
              summary: result.summary,
              ...(name === 'business_insights'
                ? {
                    coverage: result.coverage,
                    coverageComplete: result.coverageComplete === true,
                    credentialCoverage: result.credentialCoverage ?? [],
                    uncataloguedCredentials: result.uncataloguedCredentials ?? [],
                    distribution: result.distribution,
                    categories: result.categories ?? [],
                    comparisons: result.comparisons?.slice(0, 10) ?? [],
                    expiry: result.expiry,
                    activity: result.activity.slice(-12),
                  }
                : {
                    rows,
                    ...(name === 'credential_expiry' ? { expiry: result.expiry } : {}),
                  }),
              ...(employeeCode === undefined || rows.length === result.rows.length
                ? { total: result.total }
                : result.page === 1 && !hasMore
                  ? { total: rows.length }
                  : {}),
              page: result.page,
              pageSize: result.pageSize,
              hasMore,
              limits: [
                'Current scope only',
                result.coverageComplete
                  ? 'Skill coverage includes the full filtered published four-level catalogue, including zero-holder skills. Credential counts are distinct people per credential and overlap across credentials; current holders exclude expired/superseded records. Uncatalogued or retired credentials are reported separately. Issuer/category charts show at most 15 groups. Legacy skill frameworks do not establish equivalent proficiency.'
                  : 'Coverage charts show at most 10 skills; full catalogue/credential headcount is unavailable. Issuer/category charts show at most 15 groups. Legacy skill frameworks do not establish equivalent proficiency.',
                'No private drafts or certificate downloads',
                'Coverage denominator includes authorized people without approved claims',
                'Business access never grants manager-approval authority',
              ],
            };
          },
        });
      }
      for (const [name, operation, permission, description] of [
        [
          'business_amendment_options',
          'MASTERS',
          'skill.catalogue.propose',
          'Read current master skill, credential and provider choices before drafting an amendment. Only a current direct manager or authorized Analytics person may propose; the administrator applies an explicitly reviewed amendment.',
        ],
        [
          'business_demand_options',
          'MASTERS',
          'demand.create',
          'Read published skill and active credential requirements for a scoped demand draft. Human selection of canonical requirements and scope is mandatory; no demand is created.',
        ],
        [
          'business_matching_options',
          'MASTERS',
          'matching.run',
          'Read published catalogue skills and active credentials for conversational people matching. Search names, respect totals/pagination and resolve canonical IDs. No demand creation is necessary.',
        ],
        [
          'business_demands',
          'DEMANDS',
          'demand.view',
          'Read a bounded page of currently authorized demand definitions. No employee private drafts or availability assumptions.',
        ],
      ] as const)
        this.entries.set(name, {
          definition: {
            type: 'function',
            function: {
              name,
              description,
              parameters: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  page: { type: 'integer', minimum: 1, maximum: 10000 },
                  ...(operation === 'MASTERS'
                    ? { search: { type: 'string', maxLength: 100 } }
                    : {}),
                },
              },
            },
          },
          permission: (state, person) => can(state, person, permission),
          validate: args => {
            const q = args as Record<string, unknown>;
            if (
              Object.keys(q).some(
                k => k !== 'page' && (operation !== 'MASTERS' || k !== 'search'),
              ) ||
              (q.search !== undefined && (typeof q.search !== 'string' || q.search.length > 100)) ||
              (q.page !== undefined &&
                (!Number.isSafeInteger(q.page) || Number(q.page) < 1 || Number(q.page) > 10000))
            )
              throw new AccessError(400, 'Choose a valid page.');
            return {
              page: q.page ?? 1,
              ...(operation === 'MASTERS' ? { search: q.search ?? '' } : {}),
            };
          },
          source: {
            label:
              name === 'business_matching_options'
                ? 'Find people · Published requirements'
                : operation === 'MASTERS'
                  ? 'Catalogue · Master definitions'
                  : 'Analytics · Demand',
            ...(operation === 'MASTERS' && name !== 'business_matching_options'
              ? { url: '/skills?tab=amendments' }
              : {}),
          },
          read: async ({ person, args }) => {
            const result = await business.workflow(person.id, operation, args);
            if (operation !== 'MASTERS') return result;
            return {
              ...result,
              ...(name === 'business_matching_options'
                ? {
                    proficiencyLevels: [
                      { rank: 1, name: 'Beginner' },
                      { rank: 2, name: 'Autonomous' },
                      { rank: 3, name: 'Experienced' },
                      { rank: 4, name: 'Expert' },
                    ],
                  }
                : {}),
              skills: (result.skills as Record<string, unknown>[]).map(
                ({ id, name, category }) => ({ id, name, category }),
              ),
              certifications: (result.certifications as Record<string, unknown>[]).map(
                ({ id, name, providerId, provider, category }) => ({
                  id,
                  name,
                  providerId,
                  provider,
                  category,
                }),
              ),
            };
          },
        });
      this.entries.set('business_demand_matches', {
        definition: {
          type: 'function',
          function: {
            name: 'business_demand_matches',
            description:
              'Read explainable current matches for a known authorized demand ID. Approved skill proficiency and current approved exact-name/provider credentials only. Missing evidence means not established; matching does not assess availability or make a staffing decision.',
            parameters: {
              type: 'object',
              additionalProperties: false,
              required: ['id'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                page: { type: 'integer', minimum: 1, maximum: 10000 },
              },
            },
          },
        },
        permission: (state, person) =>
          can(state, person, 'matching.view') && can(state, person, 'matching.run'),
        validate: args => {
          const q = args as Record<string, unknown>;
          if (
            Object.keys(q).some(k => !['id', 'page'].includes(k)) ||
            (q.page !== undefined &&
              (!Number.isSafeInteger(q.page) || Number(q.page) < 1 || Number(q.page) > 10000))
          )
            throw new AccessError(400, 'Choose an authorized demand and page.');
          return { id: identifier(q.id), page: q.page ?? 1 };
        },
        source: { label: 'Demand matching' },
        read: async ({ person, args }) => {
          const result = await business.workflow(person.id, 'MATCHES', args);
          const rows = result.rows as Record<string, unknown>[];
          return {
            ...result,
            criteria: rows[0]?.criteria ?? [],
            rows: rows.map(row => ({
              ...row,
              criteria: (row.criteria as Record<string, unknown>[]).map(c => ({
                type: c.type,
                id: c.id,
                matched: c.matched,
              })),
            })),
          };
        },
      });
      this.entries.set('business_report_options', {
        definition: definition(
          'business_report_options',
          'Read your current report/export scopes and available formats. Exports are explicitly downloaded from Analytics with a fresh authorization check; this tool never exports or sends employee data.',
        ),
        permission: (state, person) => can(state, person, 'reports.export'),
        source: { label: 'Analytics · Reports', url: '/business' },
        read: async ({ person }) => {
          const context = await business.context(person.id);
          if (!context.canExport) throw new AccessError(403, 'Export denied.');
          return {
            asOf: context.asOf,
            scopes: context.scopes,
            formats: ['CSV', 'XLSX'],
            datasets: ['people', 'skills', 'certifications', 'submissions'],
            maximumRows: 50000,
            open: '/business',
            instruction:
              'Choose filters and explicitly download the report. Results are authorized again before delivery.',
          };
        },
      });
    }

    this.entries.set('my_permissions', {
      definition: definition(
        'my_permissions',
        'Explain the signed-in person’s current effective own/workspace permissions. Role labels confer no authority; does not alter access.',
      ),
      permission: () => true,
      source: { label: 'Your current permissions', url: '/workspace' },

      read: async ({ state, person }) => ({
        decisions: effectiveAccessSummary(state, person)
          .decisions.filter(d => d.allowed || d.reasonCode === 'EXPLICIT_DENY')
          .map(({ action, allowed, reasonCode, resolvedScope, constraints, sources }) => ({
            action,
            allowed,
            reasonCode,
            scope: resolvedScope.kind,
            constraints,
            sources: sources.map(({ kind, label, effect, scope, validUntil }) => ({
              kind,
              label,
              effect,
              scope,
              validUntil,
            })),
          })),
        permissions: permissionCatalogue
          .filter(([code]) => can(state, person, code, true) || can(state, person, code))
          .map(([code, label]) => ({
            code,
            label,
            own: can(state, person, code, true),
            workspace: can(state, person, code),
          })),
        guide: assistantCapabilities(state, person),
        workflowPolicy:
          'OWN workflow permissions are participant-scoped, not permission to perform every action on your own request. Only the current recipient can Start a submitted record or Resolve an in-progress record. The requester can cancel an active record; requester or current recipient can reassign with assign permission. For a specific record read request_detail and use its canComment/canStart/canResolve/canReassign flags. A requester cannot resolve merely because they created the record.',
      }),
    });

    this.entries.set('permission_design_options', {
      definition: definition(
        'permission_design_options',
        'Read role definitions, supported permission codes and scopes for permission design. No access changes are executed. Individual overrides and expiry must be reviewed in People.',
      ),
      permission: (state, person) => can(state, person, 'permissions.manage'),
      source: { label: 'Access templates', url: '/access?view=roles' },

      read: async ({ state }) => ({
        catalogue: actionRegistry,
        scopes: ['OWN', 'ORGANIZATION'],
        effects: ['ALLOW', 'DENY'],
        roles: state.roles.slice(0, 5).map(role => ({
          name: role.name,
          permissions: role.permissions.slice(0, 20),
          totalPermissions: role.permissions.length,
          hasMore: role.permissions.length > 20,
        })),
        hasMore: state.roles.length > 5,
        save: 'Review and save explicitly in Access templates. DENY and expiry affect effective access. Permission codes for future modules do not make those modules implemented.',
      }),
    });

    if (workflows) {
      this.entries.set('my_requests', {
        definition: {
          type: 'function',
          function: {
            name: 'my_requests',
            description:
              'Read your own requests or explicit recipient inbox, ten results/page. Cannot choose another actor or workspace. Filters and counts use current participant access.',
            parameters: {
              type: 'object',
              additionalProperties: false,
              properties: {
                search: { type: 'string', maxLength: 80 },
                page: { type: 'integer', minimum: 1, maximum: 100 },
                inbox: { type: 'boolean' },
              },
            },
          },
        },

        permission: (state, person) =>
          can(state, person, 'request.view', true) || can(state, person, 'incident.view', true),
        source: { label: 'Your requests and incidents', url: '/requests' },

        validate: value => {
          const a = value as Record<string, unknown>;
          if (
            !a ||
            Array.isArray(a) ||
            Object.keys(a).some(k => !['search', 'page', 'inbox'].includes(k)) ||
            (a.inbox !== undefined && typeof a.inbox !== 'boolean') ||
            (a.search !== undefined && (typeof a.search !== 'string' || a.search.length > 80))
          )
            throw new AccessError(400, 'Invalid request search.');
          const { inbox, ...search } = a;
          return { ...searchArguments(search), inbox: inbox ?? false };
        },

        read: async ({ person, args }) => {
          const result = await workflows.list(person.id, Number(args.page), Boolean(args.inbox), {
            query: String(args.search),
            kind: '',
            status: '',
            priority: '',
            category: '',
          });
          const data = {
            ...result,
            items: result.items.map(r => ({
              id: r.id,
              reference: r.reference,
              category: r.category,
              kind: r.kind,
              title: r.title,
              status: r.status,
              priority: r.priority,
              requester: r.requesterName,
              recipient: r.recipientName,
            })),
            hasMore: result.page * result.pageSize < result.total,
          };
          const first = result.items.length === 1 ? result.items[0] : undefined;
          return withAssistantNavigation(
            data,
            first ? `/requests?record=${encodeURIComponent(first.id)}` : undefined,
          );
        },
      });

      this.entries.set('request_detail', {
        definition: {
          type: 'function',
          function: {
            name: 'request_detail',
            description:
              'Read a request/incident you own or explicitly received, by ID returned from my_requests. Current participant authority is rechecked by the workflow store.',
            parameters: {
              type: 'object',
              additionalProperties: false,
              required: ['id'],
              properties: { id: { type: 'string', format: 'uuid' } },
            },
          },
        },

        permission: (state, person) =>
          can(state, person, 'request.view', true) || can(state, person, 'incident.view', true),
        source: { label: 'Your request activity', url: '/requests' },

        validate: value => {
          const a = value as Record<string, unknown>;
          if (
            !a ||
            Array.isArray(a) ||
            Object.keys(a).length !== 1 ||
            typeof a.id !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(a.id)
          )
            throw new AccessError(400, 'Choose an available request.');
          return { id: a.id };
        },

        read: async ({ person, args }) => {
          const d = await workflows.detail(person.id, String(args.id));
          return withAssistantNavigation(
            {
              record: {
                reference: d.record.reference,
                title: d.record.title,
                description: d.record.description.slice(0, 600),
                descriptionShortened: d.record.description.length > 600,
                kind: d.record.kind,
                status: d.record.status,
                category: d.record.category,
                recipient: d.record.recipientName,
                canComment: d.record.canComment,
                canCancel: d.record.canCancel,
                canStart: d.record.canStart,
                canResolve: d.record.canResolve,
                canReassign: d.record.canReassign,
              },
              events: d.events.slice(-3).map(e => ({
                action: e.action,
                body: e.body.slice(0, 300),
                actor: e.actorName,
                at: e.at,
              })),
              totalEvents: d.events.length,
            },
            `/requests?record=${encodeURIComponent(String(args.id))}`,
          );
        },
      });

      this.entries.set('request_recipients', {
        definition: {
          type: 'function',
          function: {
            name: 'request_recipients',
            description:
              'Search eligible recipients by name for the signed-in requester; returns real IDs, names, supported kinds and actual reporting-manager flag. Names do not prove administrator or account/client authority.',
            parameters: {
              type: 'object',
              additionalProperties: false,
              properties: { search: { type: 'string', maxLength: 100 } },
            },
          },
        },

        validate: value => {
          const a = value as Record<string, unknown>;
          if (!a || Array.isArray(a) || Object.keys(a).some(k => k !== 'search'))
            throw new AccessError(400, 'Invalid recipient search.');
          return searchArguments(a);
        },

        permission: (state, person) => {
          const c = assistantCapabilities(state, person);
          return c.canDraftRequest || c.canDraftIncident;
        },
        source: { label: 'Named request recipients', url: '/requests' },

        read: async ({ person, args }) => workflows.options(person.id, String(args.search)),
      });
    }

    this.entries.set('workspace_guide', {
      definition: definition(
        'workspace_guide',
        'Get current permitted pages, action guides and explicitly pending workflows. Role labels never authorize actions.',
      ),

      permission: () => true,
      source: { label: 'Your permitted workspace actions', url: '/workspace' },

      read: async ({ state, person }) => assistantCapabilities(state, person),
    });

    this.entries.set('own_profile', {
      definition: definition(
        'own_profile',
        "Read the signed-in person's own work information, primary capability and role labels. Descriptive only; not verified proficiency or authority. The full completeness checklist is on My profile.",
      ),

      permission: () => true,
      source: { label: 'My profile', url: '/profile' },

      read: async ({ state, person }) => ({
        displayName: person.displayName,
        employeeCode: person.employeeCode,
        jobTitle: person.jobTitle,
        grade: person.grade,
        primaryCapabilityId: person.primaryCapabilityId,
        primaryCapabilityName: person.primaryCapabilityName,
        primaryCapabilityStatus: person.primaryCapabilityStatus,
        ...(ownOrganization ? { organization: await ownOrganization(person.id) } : {}),
        roles: state.roles.filter(role => person.roleIds.includes(role.id)).map(role => role.name),
        policy:
          'Work information, capability selection and role labels do not establish proficiency or authority. Missing or archived capability needs administrator review. See My profile for the server-derived completeness checklist.',
        source: 'My profile',
      }),
    });

    if (organization)
      this.entries.set('workspace_summary', {
        definition: definition(
          'workspace_summary',
          'Read workspace people, role, Portfolio/Division and accounts/clients counts, if administration is permitted. The departments result field contains the accounts/clients count.',
        ),

        permission: (state, person) =>
          can(state, person, 'permissions.manage') && can(state, person, 'users.manage'),
        source: { label: 'Workspace summary', url: '/access?view=overview' },

        read: async ({ state }) => {
          const structure = await organization.snapshot();
          return {
            people: state.people.length,
            activePeople: state.people.filter(item => item.active).length,
            roles: state.roles.length,
            portfolios: structure.nodes.filter(node => node.active && node.kind === 'PORTFOLIO')
              .length,
            departments: structure.nodes.filter(node => node.active && node.kind === 'DEPARTMENT')
              .length,
            source: 'Workspace summary',
          };
        },
      });

    if (learning)
      this.entries.set('my_learning_plan', {
        definition: {
          type: 'function',
          function: {
            name: 'my_learning_plan',
            description:
              'Read the exact own saved plan identified by planId, including authoritative completion totals. Use this for completed-learning next steps; no taskId is needed. Read-only and cannot select another person.',
            parameters: {
              type: 'object',
              additionalProperties: false,
              required: ['planId'],
              properties: { planId: { type: 'string', format: 'uuid' } },
            },
          },
        },
        validate: value => {
          if (!value || typeof value !== 'object' || Array.isArray(value))
            throw new AccessError(400, 'Choose a valid learning plan.');
          const args = value as Record<string, unknown>;
          if (
            Object.keys(args).some(k => k !== 'planId') ||
            typeof args.planId !== 'string' ||
            !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(args.planId)
          )
            throw new AccessError(400, 'Choose a valid learning plan.');
          return { planId: args.planId.toLowerCase() };
        },
        permission: (state, person) => can(state, person, 'learning.view', true),
        source: { label: 'Your selected learning plan', url: '/learning' },
        read: async ({ person, args }) => {
          const own = await learning.read(person.id);
          const plan = own.plans.find(p => p.id.toLowerCase() === args.planId);
          if (!plan) throw new AccessError(404, 'This learning plan is unavailable.');
          const completed = plan.tasks.filter(t => Boolean(t.completedAt)).length;
          return {
            id: plan.id,
            title: plan.title,
            goal: plan.goal.slice(0, 500),
            status: plan.status,
            focus: plan.focus,
            skillName: plan.skillName,
            completed,
            totalTasks: plan.tasks.length,
            allTasksCompleted:
              plan.status !== 'ARCHIVED' &&
              plan.tasks.length > 0 &&
              completed === plan.tasks.length,
            policy:
              'Completion is learning activity, not earned certification or verified proficiency. Do not call my_learning_task without an actual task ID supplied by the user.',
          };
        },
      });
    if (learning)
      this.entries.set('my_learning_task', {
        definition: {
          type: 'function',
          function: {
            name: 'my_learning_task',
            description:
              'Read one exact task from your own saved learning plan. Use the supplied planId/taskId rather than matching titles. Read-only: cannot complete, reschedule, save or select another person.',
            parameters: {
              type: 'object',
              additionalProperties: false,
              required: ['planId', 'taskId'],
              properties: {
                planId: { type: 'string', format: 'uuid' },
                taskId: { type: 'string', format: 'uuid' },
              },
            },
          },
        },
        validate: value => {
          const args = value as Record<string, unknown>;
          if (
            !args ||
            typeof args !== 'object' ||
            Array.isArray(args) ||
            Object.keys(args).some(k => !['planId', 'taskId'].includes(k)) ||
            ['planId', 'taskId'].some(
              k =>
                typeof args[k] !== 'string' ||
                !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(args[k])),
            )
          )
            throw new AccessError(400, 'Choose a valid learning task.');
          return {
            planId: String(args.planId).toLowerCase(),
            taskId: String(args.taskId).toLowerCase(),
          };
        },
        permission: (state, person) => can(state, person, 'learning.view', true),
        source: { label: 'Your selected learning task', url: '/learning' },
        read: async ({ person, args }) => {
          const own = await learning.read(person.id),
            plan = own.plans.find(p => p.id.toLowerCase() === args.planId),
            task = plan?.tasks.find(t => t.id.toLowerCase() === args.taskId);
          if (!plan || !task) throw new AccessError(404, 'This learning task is unavailable.');
          return {
            plan: {
              id: plan.id,
              title: plan.title,
              goal: plan.goal.slice(0, 500),
              status: plan.status,
              timezone: plan.timezone,
              skillName: plan.skillName,
            },
            task: {
              id: task.id,
              title: task.title,
              plannedDate: task.plannedDate,
              estimatedMinutes: task.estimatedMinutes,
              completedAt: task.completedAt,
            },
            canManage: own.canManage && plan.status === 'ACTIVE',
            source: 'Your selected learning task',
          };
        },
      });
    if (learning)
      this.entries.set('my_learning', {
        definition: definition(
          'my_learning',
          'Read a compact summary of your own learning plans and pending tasks. Cannot select another person, log completion or save a plan.',
        ),

        permission: (state, person) => can(state, person, 'learning.view', true),
        source: { label: 'Your learning plans', url: '/learning' },

        read: async ({ person }) => {
          const result = await learning.read(person.id);
          return {
            totalPlans: result.plans.length,
            canManage: result.canManage,
            plans: result.plans.slice(0, 5).map(plan => ({
              title: plan.title,
              goal: plan.goal.slice(0, 300),
              focus: plan.focus,
              skillName: plan.skillName,
              status: plan.status,
              timezone: plan.timezone,
              targetDate: plan.targetDate,
              dailyMinutes: plan.dailyMinutes,
              completed: plan.tasks.filter(task => task.completedAt).length,
              totalTasks: plan.tasks.length,
              pendingTasks: plan.tasks
                .filter(task => !task.completedAt)
                .slice(0, 5)
                .map(task => ({
                  title: task.title,
                  plannedDate: task.plannedDate,
                  estimatedMinutes: task.estimatedMinutes,
                })),
            })),
            hasMore: result.plans.length > 5,
            source: 'Your learning plans',
          };
        },
      });

    if (claims)
      this.entries.set('my_skills', {
        definition: definition(
          'my_skills',
          'Read your own skill claim totals and a bounded first-page preview. Approved, pending, draft, changes-requested and rejected states are distinct. No other person can be selected.',
        ),
        permission: (state, person) => can(state, person, 'skill.view', true),
        source: { label: 'My skill claims', url: '/my-skills' },
        read: async ({ person }) => {
          const [own, summary] = await Promise.all([
            claims.read(person.id, 1),
            claims.summary?.(person.id),
          ]);
          const onlyClaim = own.claims.length === 1 ? own.claims[0] : undefined;
          return withAssistantNavigation(
            {
              total: own.total,
              summary,
              page: own.page,
              pageSize: own.pageSize,
              canClaim: own.canClaim,
              hasMore: own.total > own.pageSize,
              policy:
                'This preview does not measure proficiency gaps. Missing or unreviewed claims mean proficiency is not established, not low ability. Recommend development opportunities rather than inventing an evidenced gap. Presence flags describe saved fields only, not evidence quality or verification. Translate metadata into natural language; do not print internal flag names or JSON. Use actual claimedRank, never infer rank from a label or invent a maximum level. Narrative and evidence contents are excluded; do not infer that they are absent. Synthetic QA examples must not become professional achievements.',
              skills: own.claims.map(claim => ({
                skill: claim.skillName,
                proficiency: claim.levelName,
                claimedRank: claim.rank,
                status: claim.status,
                hasProjects: Boolean(claim.projects?.trim()),
                hasEvidenceReferences: Boolean(claim.evidence?.trim()),
                verification: claim.status === 'APPROVED' ? 'MANAGER_REVIEWED' : 'UNVERIFIED',
              })),
              source: 'My skill claims',
            },
            onlyClaim ? `/my-skills?claim=${encodeURIComponent(onlyClaim.id)}` : undefined,
          );
        },
      });

    if (claims)
      this.entries.set('my_skill_status', {
        definition: {
          type: 'function',
          function: {
            name: 'my_skill_status',
            description:
              'Look up a signed-in user’s skill claim and its approval status and claimed level. Send one exact skill name per call, including any words such as “and” in the actual name. Use this for personal claims instead of workspace analytics.',
            parameters: searchSchema,
          },
        },
        validate: searchArguments,
        permission: (state, person) => can(state, person, 'skill.view', true),
        source: { label: 'My skill claims', url: '/my-skills' },
        read: async ({ person, args }) => {
          const page = Number(args.page);
          if (typeof args.search === 'string' && args.search && claims.statusByName)
            return claims.statusByName(person.id, args.search, page);
          const result = await claims.read(
            person.id,
            page,
            personalPortfolioQuery({ search: args.search, page: String(page) }),
          );
          const skills = result.claims.map(claim => ({
            name: claim.skillName,
            level: claim.levelName,
            status: claim.status,
          }));
          return { skills, hasMore: page * result.pageSize < result.total };
        },
      });

    if (domainExperience)
      this.entries.set('my_domain_experience', {
        definition: {
          type: 'function',
          function: {
            name: 'my_domain_experience',
            description:
              'Read the signed-in user’s approved work-domain experience, including previously approved facts when an edit is under review. Filter by a domain name. This works without workspace analytics permissions.',
            parameters: searchSchema,
          },
        },
        validate: searchArguments,
        permission: (state, person) => can(state, person, 'skill.view', true),
        source: { label: 'My domain experience', url: '/profile' },
        read: async ({ person, args }) => {
          const search = String(args.search).toLowerCase();
          const domains = (await domainExperience.readOwn(person.id)).filter(entry =>
            entry.domain.toLowerCase().includes(search),
          );
          const offset = (Number(args.page) - 1) * 25;
          return {
            domains: domains.slice(offset, offset + 25),
            hasMore: offset + 25 < domains.length,
          };
        },
      });

    if (claims?.reviews)
      this.entries.set('assigned_skill_reviews', {
        definition: definition(
          'assigned_skill_reviews',
          'Read a compact summary of your pending assigned skill approvals, limited to your current direct reports. Cannot choose another approver or approve anything.',
        ),

        permission: (state, person) => canReviewAssigned(state, person),
        source: { label: 'Assigned skill approvals', url: '/skill-reviews' },

        read: async ({ person }) => {
          const queue = await claims.reviews!(person.id, 1);
          const onlyClaim = queue.claims.length === 1 ? queue.claims[0] : undefined;
          return withAssistantNavigation(
            {
              total: queue.total,
              page: queue.page,
              hasMore: queue.total > queue.pageSize,
              claims: queue.claims.slice(0, 10).map(claim => ({
                skill: claim.skillName,
                person: claim.personName,
                proficiency: claim.levelName,
                status: claim.status,
              })),
              source: 'Assigned skill approvals',
            },
            onlyClaim ? `/skill-reviews?claim=${encodeURIComponent(onlyClaim.id)}` : undefined,
          );
        },
      });

    if (claims?.team)
      this.entries.set('team_skill_gaps', {
        definition: {
          type: 'function',
          function: {
            name: 'team_skill_gaps',
            description:
              'Analyse your current active direct reports’ approved skill coverage. Pass the manager’s stated demand as requirements (skill name, minimum level 1-4, headcount) to get who qualifies, shortfall and people one level below. Without requirements, returns team skill strengths, level mix and thinnest coverage. Requirements are not saved. Cannot choose another manager, person or workspace.',
            parameters: {
              type: 'object',
              additionalProperties: false,
              properties: {
                search: {
                  type: 'string',
                  maxLength: 100,
                  description: 'Optional name or employee-code filter within your direct reports.',
                },
                requirements: {
                  type: 'array',
                  maxItems: 10,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['skill', 'level'],
                    properties: {
                      skill: { type: 'string', maxLength: 80 },
                      level: { type: 'integer', minimum: 1, maximum: 4 },
                      headcount: { type: 'integer', minimum: 1, maximum: 500 },
                    },
                  },
                },
              },
            },
          },
        },
        validate: teamGapArguments,
        permission: (state, person) =>
          can(state, person, 'skill.view') && canReviewAssigned(state, person),
        source: { label: 'Team capability · direct reports', url: '/skill-reviews' },
        read: async ({ state, person, args }) => {
          const team = await claims.team!(person.id, {
            search: String(args.search),
            page: 1,
            person: undefined,
          });
          if (!team.analytics)
            throw new AccessError(
              503,
              'Full-team analytics are unavailable. Refresh team capability and retry.',
            );
          const after = await readReviewAccess(this.access, person.id);
          if (after.revision !== state.revision)
            throw new AccessError(409, 'Team assignments changed. Ask again for current results.');
          const names = new Map(after.people.map(p => [p.id.toLowerCase(), p.displayName]));
          return {
            ...teamGapReport(
              team.analytics,
              args.requirements as Parameters<typeof teamGapReport>[1],
              id => names.get(id) ?? 'Direct report',
            ),
            search: String(args.search) || 'All direct reports',
            source: 'Team capability · direct reports',
          };
        },
      });

    if (catalogue)
      this.entries.set('catalogue_search', {
        definition: {
          type: 'function',
          function: {
            name: 'catalogue_search',
            description:
              'Search published skills by name, category or vendor, with optional Technical or Functional filter. Returns 25 compact results per page. No draft or archived definitions. Use full proficiency criteria before suggesting a level.',
            parameters: {
              ...searchSchema,
              properties: {
                ...searchSchema.properties,
                skillType: { type: 'string', enum: ['TECHNICAL', 'FUNCTIONAL'] },
              },
            },
          },
        },

        validate: args => skillSearchArguments(args),

        permission: (state, person) =>
          can(state, person, 'skill.view') || can(state, person, 'skill.catalogue.manage'),
        source: { label: 'Published skill catalogue', url: '/skills' },

        read: async ({ person, args }) => {
          const type = skillType(args.skillType);
          const result = await catalogue.read(person.id, {
            search: String(args.search),
            page: Number(args.page),
            status: 'PUBLISHED',
            ...(type ? { skillType: type } : {}),
          });
          return {
            revision: result.revision,
            total: result.total,
            page: result.page,
            pageSize: result.pageSize,
            hasMore: result.page * result.pageSize < result.total,
            skills: result.skills
              .filter(skill => skill.status === 'PUBLISHED')
              .map(skill => ({
                id: skill.id,
                name: skill.name,
                category: skill.category,
                skillType: skill.skillType ?? 'TECHNICAL',
                ...(skill.vendor ? { vendor: skill.vendor } : {}),
                proficiencyLevels: skill.levels.length,
              })),
            source: 'Published skill catalogue',
          };
        },
      });

    if (claims)
      this.entries.set('skill_claim_options', {
        definition: {
          type: 'function',
          function: {
            name: 'skill_claim_options',
            description:
              'Search published skills eligible for your own skill draft (5 options/page). Search by skill, category or vendor. Filter by Technical or Functional when requested. Pass an option skillId with the same search, skillType and page to read its full proficiency criteria. Never invent levels or personal experience. This does not save anything.',
            parameters: {
              ...searchSchema,
              properties: {
                ...searchSchema.properties,
                skillId: { type: 'string', format: 'uuid' },
                skillType: { type: 'string', enum: ['TECHNICAL', 'FUNCTIONAL'] },
              },
            },
          },
        },

        validate: args => skillSearchArguments(args, true),

        permission: (state, person) => assistantCapabilities(state, person).canDraftOwnSkill,
        source: { label: 'My skills · Published choices and criteria', url: '/my-skills' },

        read: async ({ person, args }) => {
          const result = await claims.options(
            person.id,
            String(args.search),
            Number(args.page),
            '',
            5,
            skillType(args.skillType),
          );
          const selected = args.skillId
            ? result.skills.find(skill => skill.id.toLowerCase() === args.skillId)
            : undefined;
          if (args.skillId && !selected)
            throw new AccessError(
              404,
              'Skill is unavailable in these published choices. Search again.',
            );
          return {
            total: result.total,
            page: result.page,
            pageSize: result.pageSize,
            hasMore: result.page * result.pageSize < result.total,
            skills: result.skills.map(skill => ({
              id: skill.id,
              name: skill.name,
              category: skill.category,
              skillType: skill.skillType ?? 'TECHNICAL',
              vendor: skill.vendor ?? undefined,
              proficiencyLevels: skill.levels.length,
            })),
            ...(selected
              ? {
                  selectedSkill: {
                    id: selected.id,
                    name: selected.name,
                    category: selected.category,
                    skillType: selected.skillType ?? 'TECHNICAL',
                    vendor: selected.vendor ?? undefined,
                    definitionRevision: selected.definitionRevision,
                    levels: selected.levels.map(level => ({
                      rank: level.rank,
                      name: level.name,
                      description: level.description,
                    })),
                  },
                }
              : {}),
            source: 'My skills · Published choices and criteria',
          };
        },
      });
  }

  permits(state: LocalAccessState, person: LocalPerson, name: string): boolean {
    const tool = this.entries.get(name);
    const page = tool?.source.url?.split('?')[0];
    return (
      person.active &&
      can(state, person, 'profile.view', true) &&
      (page !== '/learning' || templateFeatureAvailable(person.business, 'learning')) &&
      (page !== '/requests' || templateFeatureAvailable(person.business, 'requests')) &&
      Boolean(tool?.permission(state, person))
    );
  }

  available(state: LocalAccessState, person: LocalPerson): ToolDefinition[] {
    return [...this.entries.values()]
      .filter(tool => this.permits(state, person, tool.definition.function.name))
      .map(tool => tool.definition);
  }

  async execute(
    actorId: string,
    name: string,
    args: unknown,
    signal: AbortSignal,
  ): Promise<{ data: object; source: Source }> {
    const tool = this.entries.get(name);

    if (
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      (!tool?.validate && Object.keys(args).length)
    )
      throw new AccessError(400, 'Assistant tools cannot choose another person or workspace.');

    const validated = tool?.validate ? tool.validate(args) : {};

    const check = async (includeRoster = false) => {
      signal.throwIfAborted();

      const state = await (includeRoster &&
        ['permission_design_options', 'workspace_summary'].includes(name)
          ? this.access.snapshot({ includeAudit: false })
          : readActorAccess(this.access, actorId)),
        person = state.people.find(item => item.id === actorId);

      if (!tool || !person || !this.permits(state, person, name))
        throw new AccessError(403, 'Current permission does not allow this assistant action.');

      return { state, person, signal, args: validated };
    };

    const context = await check(true);

    const data = await tool!.read(context);
    const internalData = data as Record<string, unknown>,
      navigation = assistantRecordDestination(internalData.assistantNavigation),
      publicData = { ...internalData };
    delete publicData.assistantNavigation;

    const fresh = await check(); // Revocation during retrieval must prevent context reaching the model.
    if (name.startsWith('business_') || name === 'credential_expiry') {
      const policy = (value: LocalAccessState, p: LocalPerson) =>
        JSON.stringify({ revision: value.revision, business: p.business });
      if (policy(context.state, context.person) !== policy(fresh.state, fresh.person))
        throw new AccessError(403, 'Business scope changed during retrieval. Ask again.');
    }

    return {
      data: publicData,
      source: navigation ? { ...tool!.source, url: navigation } : tool!.source,
    };
  }
}
