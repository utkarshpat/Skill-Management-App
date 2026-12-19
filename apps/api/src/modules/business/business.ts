import { createHash } from 'node:crypto';
import { AccessError } from '../../shared/errors.js';
import { phaseTwoAvailable } from '../../shared/release-features.js';
import { employeePermissionOptions, requiredEmployeePermission } from '../access/index.js';
/** SQL JSON omits null collections when a subquery has no rows. */
export function normalizeBusinessCollections<T extends object>(value: T, keys: string[]): T {
  const result = { ...value };
  const collections = result as Record<string, unknown>;
  for (const key of keys) {
    if (collections[key] === undefined || collections[key] === null) collections[key] = [];
    else if (!Array.isArray(collections[key]))
      throw new AccessError(503, 'Business Operations data is unavailable.');
  }
  return result;
}
export function normalizeBusinessAdministration(value: Record<string, unknown>) {
  return normalizeBusinessCollections(value, [
    'projects',
    'memberships',
    'responsibilities',
    'people',
    'nodes',
    'historicalGrantsForReview',
  ]);
}
export function templateFeatureFallbackActive(administration: Record<string, unknown>) {
  return (
    Array.isArray(administration.templateFeatures) &&
    administration.templateFeatures.length === 0 &&
    phaseTwoAvailable()
  );
}
export interface BusinessQuery {
  section?: 'community' | 'records' | 'skills' | 'certifications';
  skillType?: 'TECHNICAL' | 'FUNCTIONAL';
  vendor?: string;
  skillName?: string;
  scopeId?: string;
  hierarchyId?: string;
  dataset: 'people' | 'skills' | 'certifications' | 'submissions';
  search: string;
  exactEmployeeCode?: string;
  status: string;
  validity:
    | ''
    | 'CURRENT'
    | 'EXPIRED'
    | '14'
    | '30'
    | '60'
    | '90'
    | '15_30'
    | '31_60'
    | '61_90'
    | 'NO_EXPIRY'
    | 'LATER';
  category: string;
  issuer: string;
  skillId?: string;
  minRank: number;
  maxRank: number;
  from: string;
  to: string;
  page: number;
  sort:
    | 'employee_asc'
    | 'employee_desc'
    | 'name_asc'
    | 'updated_desc'
    | 'expiry_asc'
    | 'certified_desc';
}
export interface BusinessContext {
  hierarchy?: { id: string; kind: string; name: string; parentId: string | null }[];
  actorId?: string;
  revision: number;
  asOf: string;
  canView: boolean;
  canExport: boolean;
  canManage: boolean;
  canAmend: boolean;
  canDemandView?: boolean;
  canDemandCreate?: boolean;
  canMatch?: boolean;
  canShortlist?: boolean;
  canApprove?: boolean;
  personalBaseline: boolean;
  scopes: {
    id: string;
    kind: string;
    label: string;
    effect: string;
    bundle: string;
    scopeId: string | null;
  }[];
}
export interface BusinessDashboard {
  context: BusinessContext;
  summary: {
    employees: number;
    certified: number;
    skilled: number;
    pending: number;
    expired: number;
    expiring: number;
  };
  coverage: { id: string; label: string; category?: string; holders: number; rank: number }[];
  coverageComplete?: boolean;
  credentialCoverage?: {
    id: string;
    name: string;
    issuer: string;
    category: string;
    reviewedHolders: number;
    currentHolders: number;
    expiredHolders: number;
  }[];
  uncataloguedCredentials?: {
    name: string;
    issuer: string;
    reviewedHolders: number;
    currentHolders: number;
    expiredHolders: number;
  }[];
  categories?: { label: string; value: number }[];
  comparisons?: {
    id: string;
    label: string;
    kind: string;
    employees: number;
    certified: number;
    skilled: number;
  }[];
  distribution: { label: string; value: number }[];
  expiry: { label: string; value: number }[];
  activity: { label: string; submissions: number; decisions: number }[];
  rows: Record<string, string | number | boolean | null>[];
  total: number;
  page: number;
  pageSize: number;
}
export interface BusinessEmployeeCardQuery {
  scopeId?: string;
  hierarchyId?: string;
  dataset: 'skills' | 'certifications';
  page: number;
}

export interface BusinessEmployeeCard {
  profile: {
    name: string;
    employeeCode: string;
    jobTitle?: string;
    placement?: string;
    reportingManager?: string;
  };
  rows: BusinessDashboard['rows'];
  total: number;
  page: number;
  pageSize: number;
}

export interface BusinessStore {
  domainExperience?(
    actor: string,
    query: ReturnType<typeof businessExperienceQuery>,
    includeTerms?: boolean,
  ): Promise<{
    rows: {
      employee: string;
      employeeCode: string;
      domain: string;
      rank: number;
      months: number;
      latestOn: string;
      industries?: { name: string }[];
    }[];
    asOf: string;
    scopeLabel?: string;
    hierarchyLabel?: string;
    domainLabel?: string;
    industryLabel?: string;
    terms?: { id: string; kind: 'DOMAIN' | 'INDUSTRY'; name: string }[];
    total: number;
    page: number;
    pageSize: number;
  }>;
  employeeCard?(
    actor: string,
    employeeCode: string,
    query: BusinessEmployeeCardQuery,
  ): Promise<BusinessEmployeeCard>;
  peopleSearch?(
    actor: string,
    query: import('./people-search.js').PeopleSearchQuery,
    exporting?: boolean,
  ): Promise<import('./people-search.js').PeopleSearchResult>;
  recordFiles?(actor: string, kind: string, id: string): Promise<BusinessFiles>;
  file?(
    actor: string,
    kind: string,
    id: string,
    fileId: string,
  ): Promise<{ item: BusinessFile; data: Buffer }>;
  notifications?(
    actor: string,
    expectedRevision?: number,
  ): Promise<{ id: string; at: string; title: string; body: string; href: string }[]>;
  recoverWorkflow?(
    actor: string,
    operation: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
  context(actor: string): Promise<BusinessContext>;
  dashboard(actor: string, query: BusinessQuery, exporting?: boolean): Promise<BusinessDashboard>;
  administration(
    actor: string,
    personId?: string,
    directory?: { page: number; search: string },
  ): Promise<Record<string, unknown>>;
  change(actor: string, change: BusinessChange): Promise<void>;
  workflow(
    actor: string,
    operation: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
}
export interface BusinessFile {
  id: string;
  blobName: string;
  bytes: number;
  mimeType: string;
  fileName: string;
}
export interface BusinessFiles {
  revision: number;
  workspaceRevision: number;
  references: string;
  items: BusinessFile[];
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function identifier(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value))
    throw new AccessError(400, 'Choose a valid record.');
  return value.toLowerCase();
}
function string(value: unknown, maximum: number): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > maximum)
    throw new AccessError(400, 'Invalid filter.');
  return value.trim();
}
export function businessQuery(value: unknown): BusinessQuery {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AccessError(400, 'Invalid filters.');
  const q = value as Record<string, unknown>;
  const keys = [
    'scopeId',
    'hierarchyId',
    'dataset',
    'search',
    'status',
    'validity',
    'category',
    'issuer',
    'skillId',
    'skillType',
    'vendor',
    'skillName',
    'minRank',
    'maxRank',
    'from',
    'to',
    'page',
    'sort',
  ];
  if (Object.keys(q).some(key => !keys.includes(key)))
    throw new AccessError(400, 'Unsupported filter.');
  const dataset = q.dataset ?? 'people',
    validity = q.validity ?? '',
    status = q.status ?? '';
  const sort = q.sort ?? (dataset === 'people' ? 'employee_asc' : 'updated_desc');
  if (
    ![
      'employee_asc',
      'employee_desc',
      'name_asc',
      'updated_desc',
      'expiry_asc',
      'certified_desc',
    ].includes(String(sort))
  )
    throw new AccessError(400, 'Choose a supported sort.');
  const page = Number(q.page ?? 1),
    minRank = Number(q.minRank ?? 1),
    maxRank = Number(q.maxRank ?? 4);
  if (
    !['people', 'skills', 'certifications', 'submissions'].includes(String(dataset)) ||
    ![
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
    ].includes(String(validity)) ||
    !['', 'SUBMITTED', 'APPROVED', 'CHANGES_REQUESTED', 'REJECTED'].includes(String(status)) ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 10000 ||
    !Number.isInteger(minRank) ||
    minRank < 1 ||
    minRank > 4 ||
    !Number.isInteger(maxRank) ||
    maxRank < minRank ||
    maxRank > 4
  )
    throw new AccessError(400, 'Choose valid filters.');
  const from = string(q.from, 10),
    to = string(q.to, 10);
  for (const date of [from, to])
    if (
      date &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date)
    )
      throw new AccessError(400, 'Choose a valid date.');
  if (from && to && from > to) throw new AccessError(400, 'Start date must precede end date.');
  if (q.skillType !== undefined && q.skillType !== 'TECHNICAL' && q.skillType !== 'FUNCTIONAL')
    throw new AccessError(400, 'Choose a valid skill type.');
  return {
    sort: sort as BusinessQuery['sort'],
    ...(q.scopeId !== undefined ? { scopeId: identifier(q.scopeId) } : {}),
    ...(q.hierarchyId !== undefined ? { hierarchyId: identifier(q.hierarchyId) } : {}),
    ...(q.skillId !== undefined ? { skillId: identifier(q.skillId) } : {}),
    ...(q.skillType !== undefined ? { skillType: q.skillType } : {}),
    ...(q.vendor !== undefined ? { vendor: string(q.vendor, 100) } : {}),
    ...(q.skillName !== undefined ? { skillName: string(q.skillName, 100) } : {}),
    dataset: dataset as BusinessQuery['dataset'],
    validity: validity as BusinessQuery['validity'],
    status: String(status),
    page,
    minRank,
    maxRank,
    search: string(q.search, 100),
    category: string(q.category, 80),
    issuer: string(q.issuer, 120),
    from,
    to,
  };
}
export function businessExperienceQuery(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AccessError(400, 'Invalid experience filters.');
  const q = value as Record<string, unknown>;
  const fields = ['domain', 'industry', 'employee', 'skill', 'vendor', 'certificate'] as const;
  if (
    Object.keys(q).some(
      key =>
        ![
          ...fields,
          'scopeId',
          'hierarchyId',
          'domainId',
          'industryId',
          'skillType',
          'minRank',
          'minMonths',
          'withinMonths',
          'page',
          'sort',
        ].includes(key),
    )
  )
    throw new AccessError(400, 'Unsupported experience filter.');
  const { scopeId, hierarchyId, skillType, page } = businessQuery({
    scopeId: q.scopeId,
    hierarchyId: q.hierarchyId,
    skillType: q.skillType,
    page: q.page,
  });
  const numeric = (name: string, min: number, max: number) => {
    if (q[name] === undefined || q[name] === '') return undefined;
    const n = Number(q[name]);
    if (
      !['number', 'string'].includes(typeof q[name]) ||
      !Number.isInteger(n) ||
      n < min ||
      n > max
    )
      throw new AccessError(400, 'Choose a valid level, duration or recency.');
    return n;
  };
  const sort = q.sort ?? 'experience';
  if (typeof sort !== 'string' || !['experience', 'level', 'recent', 'employee'].includes(sort))
    throw new AccessError(400, 'Choose a valid experience sort.');
  return {
    scopeId,
    hierarchyId,
    skillType,
    page,
    sort,
    ...(q.domainId === undefined ? {} : { domainId: identifier(q.domainId) }),
    ...(q.industryId === undefined ? {} : { industryId: identifier(q.industryId) }),
    minRank: numeric('minRank', 1, 4),
    minMonths: numeric('minMonths', 0, 1200),
    withinMonths: numeric('withinMonths', 0, 1200),
    domain: string(q.domain, 100),
    industry: string(q.industry, 100),
    employee: string(q.employee, 100),
    skill: string(q.skill, 100),
    vendor: string(q.vendor, 100),
    certificate: string(q.certificate, 100),
  };
}
export interface BusinessChange {
  revision: number;
  kind: 'PROJECT' | 'MEMBERSHIP' | 'RESPONSIBILITY' | 'PERSONAL_BASELINE' | 'TEMPLATE_FEATURES';
  id: string;
  payload: Record<string, unknown>;
}
export function businessChange(value: unknown): BusinessChange {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AccessError(400, 'Invalid change.');
  const q = value as Record<string, unknown>;
  if (
    !Number.isSafeInteger(q.revision) ||
    Number(q.revision) < 1 ||
    !['PROJECT', 'MEMBERSHIP', 'RESPONSIBILITY', 'PERSONAL_BASELINE', 'TEMPLATE_FEATURES'].includes(
      String(q.kind),
    ) ||
    !q.payload ||
    typeof q.payload !== 'object' ||
    Array.isArray(q.payload)
  )
    throw new AccessError(400, 'Invalid change.');
  const p = q.payload as Record<string, unknown>,
    reason = string(p.reason, 1000);
  if (!reason) throw new AccessError(400, 'Explain this change.');
  let payload: Record<string, unknown>;
  if (q.kind === 'PROJECT') {
    const name = string(p.name, 100);
    if (!name || typeof p.active !== 'boolean')
      throw new AccessError(400, 'Enter a project name and state.');
    payload = {
      name,
      active: p.active,
      departmentId: p.departmentId ? identifier(p.departmentId) : null,
      reason,
    };
  } else if (q.kind === 'MEMBERSHIP') {
    if (typeof p.active !== 'boolean') throw new AccessError(400, 'Choose membership state.');
    payload = {
      personId: identifier(p.personId),
      projectId: identifier(p.projectId),
      active: p.active,
      reason,
    };
  } else if (q.kind === 'RESPONSIBILITY') {
    if (
      !['BUSINESS_OPERATIONS', 'SYSTEM_ADMIN'].includes(String(p.bundle)) ||
      !['ORGANIZATION', 'DELIVERY_UNIT', 'PORTFOLIO', 'DEPARTMENT', 'PROJECT'].includes(
        String(p.kind),
      ) ||
      !['ALLOW', 'DENY'].includes(String(p.effect)) ||
      typeof p.active !== 'boolean'
    )
      throw new AccessError(400, 'Choose an implemented responsibility and scope.');
    if (p.kind === 'ORGANIZATION' && p.scopeId !== undefined && p.scopeId !== null)
      throw new AccessError(
        400,
        'Organization scope uses the server-configured account; do not supply a scope binding.',
      );
    if (p.bundle === 'SYSTEM_ADMIN' && p.kind !== 'ORGANIZATION')
      throw new AccessError(400, 'System Admin requires organization scope.');
    const suppliedExpiry = p.validUntil ? string(p.validUntil, 40) : null;
    if (
      suppliedExpiry &&
      (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(suppliedExpiry) ||
        !Number.isFinite(Date.parse(suppliedExpiry)) ||
        (p.active === true && Date.parse(suppliedExpiry) <= Date.now()))
    )
      throw new AccessError(400, 'Choose a future expiry.');
    const validUntil = suppliedExpiry ? new Date(suppliedExpiry).toISOString() : null;
    if (p.effect === 'DENY' && !validUntil)
      throw new AccessError(400, 'A scoped exception needs an expiry.');
    let issuerIds: string[] | undefined;
    if (p.issuerIds !== undefined) {
      if (
        p.bundle !== 'BUSINESS_OPERATIONS' ||
        !Array.isArray(p.issuerIds) ||
        p.issuerIds.length > 200
      )
        throw new AccessError(400, 'Choose up to 200 issuers for Business Analytics.');
      issuerIds = p.issuerIds.map(identifier).sort();
      if (new Set(issuerIds).size !== issuerIds.length)
        throw new AccessError(400, 'Choose distinct issuers.');
    }
    payload = {
      personId: identifier(p.personId),
      bundle: p.bundle,
      kind: p.kind,
      scopeId: p.kind === 'ORGANIZATION' ? null : identifier(p.scopeId),
      effect: p.effect,
      active: p.active,
      validUntil,
      reason,
      ...(issuerIds ? { issuerIds } : {}),
    };
  } else if (q.kind === 'TEMPLATE_FEATURES') {
    if (
      typeof p.template !== 'string' ||
      !['EMPLOYEE', 'BUSINESS_OPERATIONS', 'SYSTEM_ADMIN'].includes(p.template) ||
      typeof p.learning !== 'boolean' ||
      typeof p.requests !== 'boolean'
    )
      throw new AccessError(400, 'Choose a supported template and both module settings.');
    payload = { template: p.template, learning: p.learning, requests: p.requests, reason };
  } else {
    if (typeof p.enabled !== 'boolean')
      throw new AccessError(400, 'Choose personal baseline state.');
    payload = { enabled: p.enabled, reason };
    const employeePermissions = p.employeePermissions;
    if (employeePermissions !== undefined) {
      if (
        !Array.isArray(employeePermissions) ||
        !employeePermissions.includes(requiredEmployeePermission) ||
        new Set(employeePermissions).size !== employeePermissions.length ||
        employeePermissions.some(
          permission => !employeePermissionOptions.some(option => option.code === permission),
        )
      )
        throw new AccessError(
          400,
          'Choose supported employee permissions and keep View own profile.',
        );
      payload.employeePermissions = employeePermissionOptions
        .filter(option => employeePermissions.includes(option.code))
        .map(option => option.code);
    }
  }
  return {
    revision: Number(q.revision),
    kind: q.kind as BusinessChange['kind'],
    id: identifier(q.id),
    payload,
  };
}
export function previewBusiness(
  actor: string,
  current: Record<string, unknown>,
  change: BusinessChange,
) {
  if (current.revision !== change.revision)
    throw new AccessError(409, 'Access changed. Reload before previewing.');
  const rows = (key: string) => (current[key] ?? []) as Record<string, unknown>[];
  if (change.kind === 'TEMPLATE_FEATURES' && !Array.isArray(current.templateFeatures))
    throw new AccessError(503, 'Template module settings require migration 121.');
  if ('employeePermissions' in change.payload && !Array.isArray(current.employeePermissions))
    throw new AccessError(503, 'Editing default employee permissions requires migration 122.');
  const baselineActions: string[] = [];
  const baselineWarnings: string[] = [];
  if (change.kind === 'PERSONAL_BASELINE') {
    const enabledChanged = current.personalBaseline !== change.payload.enabled;
    const before = new Set(
      Array.isArray(current.employeePermissions)
        ? current.employeePermissions
        : employeePermissionOptions.map(option => option.code),
    );
    const after = Array.isArray(change.payload.employeePermissions)
      ? new Set(change.payload.employeePermissions)
      : before;
    const edited = employeePermissionOptions.filter(
      ({ code }) => before.has(code) !== after.has(code),
    );
    if (!enabledChanged && edited.length === 0)
      throw new AccessError(400, 'Change at least one Employee setting before previewing.');
    if (enabledChanged)
      baselineActions.push(
        change.payload.enabled
          ? 'Enable default employee access'
          : 'Disable default employee access',
      );
    baselineActions.push(
      ...edited.map(({ code, label }) => (after.has(code) ? 'Add ' : 'Remove ') + label),
    );
    const losesDefault = (code: string) =>
      current.personalBaseline === true &&
      before.has(code) &&
      (!change.payload.enabled || !after.has(code));
    if (losesDefault('profile.view'))
      baselineWarnings.push(
        'Employees who rely on the default profile grant may lose workspace access.',
      );
    if (losesDefault('skill.view'))
      baselineWarnings.push(
        'Employees who rely on the default skills grant may lose Skills and Certifications, the published skill catalogue and the ability to submit claims.',
      );
    if (losesDefault('learning.view'))
      baselineWarnings.push(
        'Employees who rely on the default learning view grant may lose learning plan access and certification recommendations, even if Learn & Grow is off.',
      );
    if (losesDefault('learning.manage') && !losesDefault('learning.view'))
      baselineWarnings.push(
        'Employees who rely on the default learning management grant may lose the ability to manage plans or respond to certification recommendations.',
      );
    if (losesDefault('request.view'))
      baselineWarnings.push(
        'Employees who rely on the default request view grant may lose the ability to view, create, assign or resolve requests.',
      );
    if (losesDefault('incident.view'))
      baselineWarnings.push(
        'Employees who rely on the default incident view grant may lose the ability to view, report, assign or resolve incidents.',
      );
    baselineWarnings.push(
      'Separate grants can preserve access. Existing explicit denies still apply.',
    );
  }
  const endsTemplateFallback =
    change.kind === 'TEMPLATE_FEATURES' && templateFeatureFallbackActive(current);
  const employeeFallback = endsTemplateFallback && change.payload.template === 'EMPLOYEE';
  const issuerIds = change.payload.issuerIds as string[] | undefined;
  if (issuerIds && !Array.isArray(current.issuers))
    throw new AccessError(503, 'Issuer assignment editing requires migration 112.');
  if (
    issuerIds?.length &&
    change.payload.active === true &&
    issuerIds.some(id => !rows('issuers').some(issuer => String(issuer.id).toLowerCase() === id))
  )
    throw new AccessError(400, 'Choose active issuers from this account.');
  const person = rows('people').find(p => p.id === change.payload.personId);
  if (
    ['MEMBERSHIP', 'RESPONSIBILITY'].includes(change.kind) &&
    (!person || (change.payload.active === true && !person.active))
  )
    throw new AccessError(400, 'Choose a current person in this account.');
  const binding =
    change.kind === 'MEMBERSHIP'
      ? rows('projects').find(p => p.id === change.payload.projectId)
      : change.kind === 'RESPONSIBILITY' && change.payload.kind !== 'ORGANIZATION'
        ? (change.payload.kind === 'PROJECT' ? rows('projects') : rows('nodes')).find(
            p =>
              p.id === change.payload.scopeId &&
              (change.payload.kind === 'PROJECT' || p.kind === change.payload.kind),
          )
        : undefined;
  if (
    (change.kind === 'MEMBERSHIP' ||
      (change.kind === 'RESPONSIBILITY' && change.payload.kind !== 'ORGANIZATION')) &&
    (!binding ||
      (change.payload.active === true &&
        (!binding.active ||
          (change.kind === 'RESPONSIBILITY' &&
            change.payload.kind !== 'PROJECT' &&
            binding.scopeValid !== true))))
  )
    throw new AccessError(400, 'Choose a valid current scope binding.');
  if (
    change.kind === 'PROJECT' &&
    change.payload.departmentId &&
    !rows('nodes').some(
      n =>
        n.id === change.payload.departmentId &&
        n.kind === 'DEPARTMENT' &&
        n.active &&
        (change.payload.active === false || n.scopeValid === true),
    )
  )
    throw new AccessError(
      400,
      'Choose an active account/client with a complete Portfolio/Division path.',
    );
  if (
    change.kind === 'PROJECT' &&
    rows('projects').some(
      p =>
        p.id !== change.id &&
        String(p.name).toLocaleLowerCase() === String(change.payload.name).toLocaleLowerCase(),
    )
  )
    throw new AccessError(409, 'Project name already exists.');
  const before =
    change.kind === 'PERSONAL_BASELINE'
      ? {
          enabled: current.personalBaseline,
          ...(Array.isArray(current.employeePermissions) && {
            employeePermissions: current.employeePermissions,
          }),
        }
      : change.kind === 'TEMPLATE_FEATURES'
        ? (rows('templateFeatures').find(
            feature => feature.template === change.payload.template,
          ) ?? {
            template: change.payload.template,
            learning: employeeFallback,
            requests: employeeFallback,
          })
        : change.kind === 'MEMBERSHIP'
          ? (rows('memberships').find(
              m =>
                m.personId === change.payload.personId && m.projectId === change.payload.projectId,
            ) ?? null)
          : (rows(change.kind === 'PROJECT' ? 'projects' : 'responsibilities').find(
              row => row.id === change.id,
            ) ?? null);
  const actions =
    change.kind === 'RESPONSIBILITY'
      ? issuerIds?.length
        ? ['Certificate analytics and approvals for the selected issuers']
        : [
            'Scoped analytics and authorized exports',
            'Scoped demand and explainable matching',
            'Master amendment proposals',
            ...(change.payload.bundle === 'SYSTEM_ADMIN'
              ? ['Catalogue management', 'People/access administration', 'Audit reading']
              : []),
          ]
      : change.kind === 'PERSONAL_BASELINE'
        ? baselineActions
        : change.kind === 'TEMPLATE_FEATURES'
          ? ['Learn & Grow', 'Requests & Incidents']
          : ['No new authority'];
  return {
    receipt: createHash('sha256')
      .update(
        JSON.stringify({
          actor,
          current,
          change,
          ...(endsTemplateFallback && { endsTemplateFallback }),
        }),
      )
      .digest('hex'),
    change,
    before,
    after: {
      id: change.id,
      ...(change.kind === 'PERSONAL_BASELINE' &&
        Array.isArray(current.employeePermissions) && {
          employeePermissions: current.employeePermissions,
        }),
      ...change.payload,
    },
    impact: {
      person: person?.name,
      binding: binding?.name,
      actions,
      baselineAffectedPeople:
        change.kind === 'PERSONAL_BASELINE' ||
        (change.kind === 'TEMPLATE_FEATURES' &&
          (change.payload.template === 'EMPLOYEE' || endsTemplateFallback))
          ? current.baselineAffectedPeople
          : undefined,
    },
    warnings:
      change.kind === 'PERSONAL_BASELINE'
        ? baselineWarnings
        : change.kind === 'TEMPLATE_FEATURES'
          ? [
              ...(endsTemplateFallback
                ? [
                    'This first save replaces workspace-wide module availability with template settings. Only modules enabled by a saved matching template will remain available. Existing records are retained.',
                  ]
                : []),
              'A module is available if any matching template enables it. Existing permissions and explicit denies still apply.',
            ]
          : [
              'Membership is separate from reporting and never grants authority.',
              'Private drafts stay private. Approvals follow current manager or eligible Business Analytics coverage.',
              'Existing unsupported role grants are retained for explicit review.',
            ],
  };
}
