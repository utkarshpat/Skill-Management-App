import { readSqlJson } from '../../shared/sql-json.js';
import sql from 'mssql';
import type { Identity } from '../identity/index.js';
import { withRuntimeDatabase } from '../../shared/database.js';
import {
  LocalAccessStore,
  AccessError,
  type AccessStore,
  type LocalAccessState,
  type Assignment,
} from './local-access-store.js';
import type { AuditQuery, AuditPage, AuditItem } from './audit.js';
import type { PersonAdministration } from './administration.js';
import {
  validatePrimaryCapabilityChange,
  type PrimaryCapability,
  type PrimaryCapabilityDetails,
  type PrimaryCapabilityPage,
} from './primary-capability.js';

function personCollection<T>(value: T[] | null | undefined): T[] {
  // Nested SQL FOR JSON emits null for an empty result, which can also be omitted.
  if (value == null) return [];
  if (Array.isArray(value)) return value;
  throw new AccessError(503, 'Person details are unavailable. Reload the person.');
}

type PermissionRow = {
  permission: Assignment['permission'];
  scope: Assignment['scope'];
  effect: Assignment['effect'];
  validUntil: Date | null;
  reason: string | null;
};
type ResultSets = [
  sql.IRecordSet<{ revision: number }>,
  sql.IRecordSet<{ id: string; name: string }>,
  sql.IRecordSet<PermissionRow & { roleId: string }>,
  sql.IRecordSet<
    PrimaryCapabilityDetails & {
      id: string;
      displayName: string;
      employeeCode: string;
      jobTitle: string | null;
      grade: string | null;
      active: boolean;
      hasDirectReports: boolean;
      issuerApprovals?: boolean;
      businessJson?: string;
      entraObjectId: string | null;
    }
  >,
  sql.IRecordSet<{ personId: string; roleId: string }>,
  sql.IRecordSet<PermissionRow & { personId: string }>,
  sql.IRecordSet<{
    actorId: string;
    action: string;
    targetId: string;
    at: Date;
    revision: number;
    before: string | null;
    after: string;
  }>,
  sql.IRecordSet<{ personId: string; managerId: string | null }>,
];

export class SqlAccessStore implements AccessStore {
  readonly storage = 'azure-sql' as const;
  constructor(private accountId: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(accountId))
      throw new Error('ACCESS_ACCOUNT_ID must be a UUID.');
  }
  async snapshot(
    options: { includeAudit?: boolean; auditPersonId?: string } = {},
  ): Promise<LocalAccessState> {
    return withRuntimeDatabase(async pool => {
      const result = await pool
        .request()
        .input('account_id', sql.UniqueIdentifier, this.accountId)
        .input('include_audit', sql.Bit, options.includeAudit ?? true)
        .input('audit_person_id', sql.UniqueIdentifier, options.auditPersonId ?? null)
        .execute('dbo.ReadAccessWorkspace');
      const sets = result.recordsets as unknown as ResultSets;
      return this.decode(sets);
    }, 'ReadAccessWorkspace');
  }
  async reviewSnapshot(actorId: string, subjectId?: string): Promise<LocalAccessState> {
    return withRuntimeDatabase(async pool => {
      const result = await pool
        .request()
        .input('account_id', sql.UniqueIdentifier, this.accountId)
        .input('include_audit', sql.Bit, false)
        .input('review_actor', sql.UniqueIdentifier, actorId)
        .input('review_subject', sql.UniqueIdentifier, subjectId ?? null)
        .execute('dbo.ReadAccessWorkspace');
      return this.decode(result.recordsets as unknown as ResultSets);
    }, 'ReadAccessWorkspace');
  }
  async rosterSnapshot(actorId: string): Promise<LocalAccessState> {
    return withRuntimeDatabase(async pool => {
      const result = await pool
        .request()
        .input('account_id', sql.UniqueIdentifier, this.accountId)
        .input('actor_id', sql.UniqueIdentifier, actorId)
        .execute('dbo.ReadAccessRoster');
      return this.decode(result.recordsets as unknown as ResultSets, true);
    }, 'ReadAccessRoster').catch(error => {
      if ((error as { number?: number })?.number === 51003)
        throw new AccessError(403, 'Permission administration is not assigned.');
      throw error;
    });
  }
  private async readAssignmentSelection(
    actorId: string,
    ids: string[] | null,
    query?: { page: number; size: number; search: string; department?: string },
  ) {
    try {
      const result = await withRuntimeDatabase(
        pool =>
          pool
            .request()
            .input('account_id', sql.UniqueIdentifier, this.accountId)
            .input('actor_id', sql.UniqueIdentifier, actorId)
            .input('ids', sql.NVarChar(sql.MAX), ids && JSON.stringify(ids))
            .input('page', sql.Int, query?.page ?? 1)
            .input('size', sql.Int, query?.size ?? 25)
            .input('search', sql.NVarChar(150), query?.search ?? '')
            .input('department', sql.UniqueIdentifier, query?.department ?? null)
            .execute('dbo.ReadRoleAssignmentSelection'),
        'ReadRoleAssignmentSelection',
      );
      const sets = result.recordsets as unknown as ResultSets;
      const state = this.decode(sets, true);
      return {
        state,
        total: (sets[0][0] as { total?: number }).total ?? 0,
        departments: sets[7] as unknown as { id: string; name: string }[],
      };
    } catch (error) {
      const number = (error as { number?: number }).number;
      if (number === 51003)
        throw new AccessError(403, 'Permission administration is not assigned.');
      if (number === 51000) throw new AccessError(400, 'Invalid assignment selection.');
      if (number === 2812) throw new AccessError(503, 'Role assignments require migration 138.');
      throw error;
    }
  }
  async assignmentSelection(actorId: string, ids: string[]) {
    return (await this.readAssignmentSelection(actorId, ids)).state;
  }
  async assignmentPage(
    actorId: string,
    query: { page: number; size: number; search: string; department?: string },
  ) {
    const { state, total, departments } = await this.readAssignmentSelection(actorId, null, query);
    return {
      revision: state.revision,
      people: state.people,
      roles: state.roles,
      total,
      departments: departments.map(department => ({
        ...department,
        id: department.id.toLowerCase(),
      })),
    };
  }
  async assignmentReceipt(actorId: string, receipt: string) {
    const result = await withRuntimeDatabase(pool =>
      pool
        .request()
        .input('account_id', sql.UniqueIdentifier, this.accountId)
        .input('actor_id', sql.UniqueIdentifier, actorId)
        .input('receipt', sql.Char(64), receipt)
        .execute<{ savedCount: number; revision: number }>('dbo.ReadRoleAssignmentReceipt'),
    );
    return result.recordset[0];
  }
  private decode(sets: ResultSets, actorOnly = false): LocalAccessState {
    const assignment = (row: PermissionRow): Assignment => ({
      permission: row.permission,
      scope: row.scope,
      effect: row.effect,
      ...(row.validUntil ? { validUntil: row.validUntil.toISOString() } : {}),
      ...(row.reason ? { reason: row.reason } : {}),
    });
    const group = <T>(rows: T[], key: (row: T) => string) => {
      const groups = new Map<string, T[]>();
      for (const row of rows) {
        const id = key(row);
        const list = groups.get(id) ?? [];
        list.push(row);
        groups.set(id, list);
      }
      return groups;
    };
    const permissions = group([...sets[2]], row => row.roleId),
      roles = group([...sets[4]], row => row.personId),
      overrides = group([...sets[5]], row => row.personId);
    return {
      revision: sets[0][0].revision,
      reporting: actorOnly
        ? undefined
        : sets[7].map(row => ({
            personId: row.personId.toLowerCase(),
            managerId: row.managerId?.toLowerCase() ?? null,
          })),
      roles: sets[1].map(row => ({
        id: row.id.toLowerCase(),
        name: row.name,
        permissions: (permissions.get(row.id) ?? []).map(assignment),
      })),
      people: sets[3].map(row => ({
        id: row.id.toLowerCase(),
        displayName: row.displayName,
        employeeCode: row.employeeCode,
        jobTitle: row.jobTitle,
        grade: row.grade,
        primaryCapabilityId:
          row.primaryCapabilityId === undefined
            ? undefined
            : (row.primaryCapabilityId?.toLowerCase() ?? null),
        primaryCapabilityName: row.primaryCapabilityName,
        primaryCapabilityStatus: row.primaryCapabilityStatus,
        active: row.active,
        ...(row.hasDirectReports !== undefined && {
          hasDirectReports: Boolean(row.hasDirectReports),
        }),
        ...(row.issuerApprovals === true ? { issuerApprovals: true } : {}),
        ...(row.businessJson ? { business: readSqlJson(row.businessJson) } : {}),
        ...(row.entraObjectId ? { entraObjectId: row.entraObjectId.toLowerCase() } : {}),
        roleIds: (roles.get(row.id) ?? []).map(item => item.roleId.toLowerCase()),
        overrides: (overrides.get(row.id) ?? []).map(assignment),
      })),
      audit: sets[6].map(row => ({
        actorId: row.actorId.toLowerCase(),
        action: row.action,
        targetId: row.targetId.toLowerCase(),
        at: row.at.toISOString(),
        revision: row.revision,
        ...(row.before ? { before: JSON.parse(row.before) } : {}),
        after: JSON.parse(row.after),
      })),
    };
  }
  async actorSnapshot(actorId: string, options: { includeAudit?: boolean } = {}) {
    return withRuntimeDatabase(async pool => {
      const result = await pool
        .request()
        .input('account_id', sql.UniqueIdentifier, this.accountId)
        .input('actor_id', sql.UniqueIdentifier, actorId)
        .input('include_notifications', sql.Bit, options.includeAudit ?? false)
        .execute('dbo.ReadActorAccessContext');
      return this.decode(result.recordsets as unknown as ResultSets, true);
    }, 'ReadActorAccessContext');
  }
  async person(id: string) {
    return (await this.actorSnapshot(id)).people.find(person => person.id === id && person.active);
  }
  async profileManager(actorId: string) {
    return withRuntimeDatabase(async pool => {
      const { recordset } = await pool
        .request()
        .input('account_id', sql.UniqueIdentifier, this.accountId)
        .input('actor_id', sql.UniqueIdentifier, actorId)
        .execute<Awaited<ReturnType<NonNullable<AccessStore['profileManager']>>>>(
          'dbo.ReadProfileManager',
        );
      if (!recordset[0])
        throw new AccessError(503, 'Canonical reporting information is unavailable.');
      return recordset[0];
    }, 'ReadProfileManager');
  }
  private async administrationRead<T>(
    actorId: string,
    mode: string,
    values: {
      personId?: string;
      kind?: string;
      search?: string;
      page?: number;
      nodeKind?: string;
      parentId?: string;
    },
  ) {
    try {
      return await withRuntimeDatabase(async pool => {
        const result = await pool
          .request()
          .input('account_id', sql.UniqueIdentifier, this.accountId)
          .input('actor_id', sql.UniqueIdentifier, actorId)
          .input('mode', sql.VarChar(12), mode)
          .input('person_id', sql.UniqueIdentifier, values.personId ?? null)
          .input('kind', sql.VarChar(12), values.kind ?? null)
          .input('query', sql.NVarChar(100), values.search ?? '')
          .input('page', sql.Int, values.page ?? 1)
          .input('node_kind', sql.VarChar(20), values.nodeKind ?? null)
          .input('parent_id', sql.UniqueIdentifier, values.parentId ?? null)
          .execute('dbo.ReadPeopleAdministration');
        const data = readSqlJson<T>(result.recordset[0]?.json);
        return data;
      });
    } catch (error) {
      const number = (error as { number?: number }).number;
      if (number === 51003)
        throw new AccessError(403, 'People and access administration are required.');
      if (number === 51004)
        throw new AccessError(404, 'This person is unavailable in this workspace.');
      if (number === 51000) throw new AccessError(400, 'Invalid directory search.');
      if ([2812, 208, 207].includes(number ?? 0))
        throw new AccessError(503, 'Install the current search-based administration migration.');
      throw error;
    }
  }
  async directory(actorId: string, query: import('./administration.js').DirectoryQuery) {
    return this.administrationRead<import('./administration.js').DirectoryPage>(
      actorId,
      'DIRECTORY',
      query,
    );
  }
  async personAdministration(actorId: string, personId: string) {
    const detail = await this.administrationRead<PersonAdministration>(actorId, 'PERSON', {
      personId,
    });
    const { person, organization } = detail;
    if (
      person?.id !== personId.toLowerCase() ||
      !Array.isArray(person.roleIds) ||
      !organization ||
      typeof organization !== 'object' ||
      Array.isArray(organization)
    )
      throw new AccessError(503, 'Person details are unavailable. Reload the person.');
    return {
      ...detail,
      person: { ...person, overrides: personCollection(person.overrides) },
      roles: personCollection(detail.roles).map(role => ({
        ...role,
        permissions: personCollection(role.permissions),
      })),
      organization: {
        nodes: personCollection(organization.nodes),
        assignments: personCollection(organization.assignments),
        people: personCollection(organization.people),
      },
    };
  }
  async primaryCapabilities(
    actorId: string,
    query: { search: string; page: number; id?: string },
  ): Promise<PrimaryCapabilityPage> {
    try {
      return await withRuntimeDatabase(async pool => {
        const result = await pool
          .request()
          .input('account_id', sql.UniqueIdentifier, this.accountId)
          .input('actor_id', sql.UniqueIdentifier, actorId)
          .input('query', sql.NVarChar(100), query.search)
          .input('page', sql.Int, query.page)
          .input('skill_id', sql.UniqueIdentifier, query.id ?? null)
          .execute('dbo.ReadPrimaryCapabilities');
        const sets = result.recordsets as unknown as [
          { total: number; page: number; pageSize: number }[],
          PrimaryCapability[],
        ];
        return {
          ...sets[0][0],
          items: sets[1].map(item => ({ ...item, id: item.id.toLowerCase() })),
        };
      });
    } catch (error) {
      const number =
        error && typeof error === 'object' && 'number' in error ? Number(error.number) : undefined;
      if (number === 51003)
        throw new AccessError(403, 'People and access administration are required.');
      if (number === 51004) throw new AccessError(404, 'Your workspace is unavailable.');
      if (number === 51000) throw new AccessError(400, 'Invalid capability search.');
      throw error;
    }
  }
  async auditPage(actorId: string, query: AuditQuery): Promise<AuditPage> {
    return withRuntimeDatabase(async pool => {
      try {
        const result = await pool
          .request()
          .input('account_id', sql.UniqueIdentifier, this.accountId)
          .input('actor_id', sql.UniqueIdentifier, actorId)
          .input('before', sql.Int, query.before ?? null)
          .input('person_id', sql.UniqueIdentifier, query.personId ?? null)
          .input('query', sql.NVarChar(100), query.query)
          .input('page_size', sql.Int, query.pageSize)
          .input('include_details', sql.Bit, query.details)
          .execute('dbo.ReadAccessAuditPage');
        const sets = result.recordsets as unknown as [
          { revision: number }[],
          (Omit<AuditItem, 'at' | 'before' | 'after' | 'decisionItems' | 'referenceNames'> & {
            at: Date;
            before: string | null;
            after: string | null;
            decisionItems?: string | null;
            referenceNames?: string | null;
          })[],
        ];
        const hasMore = sets[1].length > query.pageSize,
          items = sets[1].slice(0, query.pageSize).map(e => ({
            ...e,
            actorId: e.actorId.toLowerCase(),
            targetId: e.targetId.toLowerCase(),
            at: e.at.toISOString(),
            before: e.before ? JSON.parse(e.before) : undefined,
            after: e.after ? JSON.parse(e.after) : undefined,
            decisionItems: e.decisionItems ? JSON.parse(e.decisionItems) : undefined,
            referenceNames: e.referenceNames ? JSON.parse(e.referenceNames) : undefined,
          }));
        return {
          items,
          hasMore,
          nextCursor: hasMore ? items.at(-1)!.revision : null,
          revision: sets[0][0].revision,
        };
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          'number' in error &&
          Number(error.number) === 51003
        )
          throw new AccessError(403, 'Activity viewing is not assigned.');
        throw error;
      }
    });
  }
  async resolveIdentity(identity: Identity) {
    return withRuntimeDatabase(async pool => {
      const result = await pool
        .request()
        .input('account_id', sql.UniqueIdentifier, this.accountId)
        .input('tenant_id', sql.UniqueIdentifier, identity.tenantId)
        .input('object_id', sql.UniqueIdentifier, identity.objectId)
        .execute('dbo.ResolveAccessIdentity');
      return result.recordset[0]?.id?.toLowerCase() as string | undefined;
    }, 'ResolveAccessIdentity');
  }
  async save(actorId: string, input: unknown, requestState?: LocalAccessState) {
    // Reuse the validated permission model, then recheck authority/revision inside the SQL transaction.
    const current = requestState ?? (await this.snapshot({ includeAudit: false }));
    const candidate = await LocalAccessStore.fromState(current).save(actorId, input);
    await validatePrimaryCapabilityChange(this, current, actorId, input);
    try {
      const body = input as { kind?: string; changes?: unknown[]; previewReceipt?: string };
      if (body.kind === 'roleAssignments') {
        await withRuntimeDatabase(
          pool =>
            pool
              .request()
              .input('account_id', sql.UniqueIdentifier, this.accountId)
              .input('actor_id', sql.UniqueIdentifier, actorId)
              .input('expected_revision', sql.Int, current.revision)
              .input('payload', sql.NVarChar(sql.MAX), JSON.stringify(body.changes))
              .input('receipt', sql.Char(64), body.previewReceipt ?? null)
              .execute('dbo.SaveRoleAssignments'),
          'SaveRoleAssignments',
        );
        return { ...candidate, audit: [] };
      }
      const event = candidate.audit.at(-1)!;
      const payload = event.action.startsWith('role.')
        ? candidate.roles.find(role => role.id === event.targetId)!
        : candidate.people.find(person => person.id === event.targetId)!;
      await withRuntimeDatabase(pool =>
        pool
          .request()
          .input('account_id', sql.UniqueIdentifier, this.accountId)
          .input('actor_id', sql.UniqueIdentifier, actorId)
          .input('expected_revision', sql.Int, current.revision)
          .input('kind', sql.VarChar(10), event.action.split('.')[0])
          .input('target_id', sql.UniqueIdentifier, event.targetId)
          .input('is_new', sql.Bit, event.action.endsWith('.created'))
          .input('payload', sql.NVarChar(sql.MAX), JSON.stringify(payload))
          .execute('dbo.SaveAccessChange'),
      );
    } catch (error) {
      const number =
        error && typeof error === 'object' && 'number' in error ? Number(error.number) : undefined;
      if (number === 51009)
        throw new AccessError(409, 'Configuration changed. Reload and try again.');
      if (number === 51003) throw new AccessError(403, 'Permission administration is not allowed.');
      if (number === 51004) throw new AccessError(404, 'Workspace or record is unavailable.');
      if (number === 51010)
        throw new AccessError(
          400,
          'Choose a currently published capability from this workspace. Reload and preview again.',
        );
      if ([51000, 2601, 2627, 547].includes(number ?? 0))
        throw new AccessError(
          400,
          'Access change rejected. Check assignments and keep an active administrator.',
        );
      throw error;
    }
    return { ...candidate, audit: [] };
  }
}
