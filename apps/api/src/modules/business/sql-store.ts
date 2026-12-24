import { isDeepStrictEqual } from 'node:util';
import { readSqlJson } from '../../shared/sql-json.js';
import sql from 'mssql';
import { readBusinessFile } from './files.js';
import { BlobServiceClient, type ContainerClient } from '@azure/storage-blob';
import { readStoredBlob } from '../../shared/blob-upload.js';
import { ensurePrivateBlobContainer } from '../../shared/blob-container-access.js';
import type { BusinessFiles } from './business.js';
import { withRuntimeDatabase } from '../../shared/database.js';
import { AccessError } from '../../shared/errors.js';
import { organizationValidationMessage } from '../../shared/organization-terminology.js';
import { PrivateFileStorage, type StorageOptions } from '../../shared/private-files.js';
import type { TimedProcedure } from '../../shared/request-timing.js';
import type { PeopleSearchQuery, PeopleSearchResult } from './people-search.js';
import {
  identifier,
  normalizeBusinessAdministration,
  normalizeBusinessCollections,
  type BusinessStore,
  type BusinessContext,
  type BusinessDashboard,
  type BusinessEmployeeCard,
  type BusinessEmployeeCardQuery,
  type businessExperienceQuery,
  type BusinessQuery,
  type BusinessChange,
} from './business.js';
const timedProcedures: Partial<Record<string, TimedProcedure>> = {
  'dbo.BusinessContext': 'BusinessContext',
  'dbo.BusinessDashboard': 'BusinessDashboard',
  'dbo.BusinessAmendmentNotifications': 'BusinessAmendmentNotifications',
  'dbo.BusinessAdministration': 'BusinessAdministration',
  'dbo.BusinessWorkflow': 'BusinessWorkflow',
  'dbo.CheckBusinessReadAccess': 'CheckBusinessReadAccess',
};
export function assertBusinessScope(
  before: Pick<BusinessContext, 'revision' | 'scopes'>,
  after: BusinessContext,
  exporting = false,
) {
  const scopes = (context: Pick<BusinessContext, 'scopes'>) =>
    [...context.scopes].sort((a, b) => a.id.localeCompare(b.id));
  if (!after.canView || (exporting && !after.canExport))
    throw new AccessError(403, 'Business access changed. Reload your workspace.');
  if (before.revision !== after.revision || !isDeepStrictEqual(scopes(before), scopes(after)))
    throw new AccessError(409, 'Scope changed during this read. Refresh before continuing.');
}
export class SqlBusinessStore implements BusinessStore {
  private storage?: { connection: string; container: string };
  private blobContainer?: ContainerClient;
  private managed?: PrivateFileStorage;
  constructor(
    private accountId: string,
    storage?: StorageOptions,
  ) {
    identifier(accountId);
    if (storage && 'provider' in storage) this.managed = new PrivateFileStorage(accountId, storage);
    else this.storage = storage;
  }
  async recordFiles(actor: string, kind: string, id: string): Promise<BusinessFiles> {
    if (!['skills', 'certifications'].includes(kind))
      throw new AccessError(400, 'Choose a skill or certification.');
    const result = await this.execute<BusinessFiles>(
      actor,
      'dbo.BusinessRecordFiles',
      undefined,
      request =>
        request
          .input('kind', sql.VarChar(20), kind)
          .input('id', sql.UniqueIdentifier, identifier(id)),
    );
    const current = await this.context(actor);
    if (!current.canView || current.revision !== result.workspaceRevision)
      throw new AccessError(409, 'File access changed. Reopen the viewer.');
    return normalizeBusinessCollections(result, ['items']);
  }
  async file(actor: string, kind: string, id: string, fileId: string) {
    if (!this.storage && !this.managed)
      throw new AccessError(503, 'Private file storage is not configured.');
    return readBusinessFile(
      () => this.recordFiles(actor, kind, id),
      async item => {
        if (this.managed)
          return this.managed.read(
            { actor, context: kind === 'skills' ? 'business-skill' : 'business-cert', record: id },
            item.id,
          );
        const container = (this.blobContainer ??= BlobServiceClient.fromConnectionString(
          this.storage!.connection,
        ).getContainerClient(this.storage!.container));
        await ensurePrivateBlobContainer(container);
        return readStoredBlob(container.getBlockBlobClient(item.blobName), item.bytes);
      },
      fileId,
    );
  }
  // Share only concurrent, identical read operations inside this account.
  // Each consumer below must still recheck its scope after SQL returns.
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private async readOnce<T>(
    actor: string,
    procedure: string,
    payload: object,
    exporting?: boolean,
  ): Promise<T> {
    const run = () =>
      this.execute<T>(
        actor,
        procedure,
        payload,
        exporting === undefined
          ? undefined
          : request => request.input('export', sql.Bit, exporting),
      );
    if (exporting) return run();
    const key = JSON.stringify([actor, procedure, payload]);
    const shared = this.inFlight.get(key);
    if (shared) return structuredClone((await shared) as T);
    if (this.inFlight.size >= 64) return run();
    const pending = run().finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, pending);
    return pending;
  }

  private async execute<T>(
    actor: string,
    procedure: string,
    payload?: object,
    extra?: (request: sql.Request) => sql.Request,
  ): Promise<T> {
    identifier(actor);
    try {
      return await withRuntimeDatabase(async pool => {
        let request = pool
          .request()
          .input('account_id', sql.UniqueIdentifier, this.accountId)
          .input('actor_id', sql.UniqueIdentifier, actor);
        if (payload)
          request = request.input('payload', sql.NVarChar(sql.MAX), JSON.stringify(payload));
        if (extra) request = extra(request);
        const result = await request.execute(procedure);
        if (!result.recordset?.[0]?.json)
          throw new AccessError(503, 'Business Operations storage is unavailable.');
        return readSqlJson<T>(result.recordset[0].json);
      }, timedProcedures[procedure]);
    } catch (error) {
      return this.failure(error);
    }
  }
  private failure(error: unknown): never {
    const number = (error as { number?: number }).number;
    if (number === 51003)
      throw new AccessError(403, 'Current access does not allow this operation.');
    if (number === 51009) throw new AccessError(409, 'Data changed. Reload and preview again.');
    if (number === 51010) throw new AccessError(409, (error as Error).message);
    if (number === 51004) throw new AccessError(404, 'This record is unavailable.');
    if (number === 51000)
      throw new AccessError(400, organizationValidationMessage((error as Error).message));
    if ([2601, 2627].includes(number ?? 0))
      throw new AccessError(409, 'This entry already exists. Reload before retrying.');
    if (number === 547) throw new AccessError(400, 'Choose records from the current account.');
    if ([2812, 208, 207, 8144, 201].includes(number ?? 0))
      throw new AccessError(503, 'Business Operations database migration is pending.');
    throw error;
  }
  async context(actor: string, scopeOnly = false) {
    return normalizeBusinessCollections(
      await this.execute<BusinessContext>(
        actor,
        'dbo.BusinessContext',
        undefined,
        scopeOnly ? request => request.input('scope_only', sql.Bit, true) : undefined,
      ),
      ['scopes', 'hierarchy'],
    );
  }
  private checkReadAccess(
    actor: string,
    operation: 'ADMINISTRATION' | 'MASTERS',
    includeInactive = false,
  ) {
    return this.execute<{ revision: number }>(
      actor,
      'dbo.CheckBusinessReadAccess',
      undefined,
      request =>
        request
          .input('operation', sql.VarChar(20), operation)
          .input('include_inactive', sql.Bit, includeInactive),
    );
  }
  async administration(
    actor: string,
    personId?: string,
    directory?: { page: number; search: string },
  ) {
    const result = await this.execute<Record<string, unknown>>(
      actor,
      'dbo.BusinessAdministration',
      undefined,
      personId
        ? request => request.input('person_id', sql.UniqueIdentifier, identifier(personId))
        : directory
          ? request =>
              request
                .input('directory_page', sql.Int, directory.page)
                .input('directory_search', sql.NVarChar(150), directory.search || null)
          : undefined,
    );
    const fresh = await this.checkReadAccess(actor, 'ADMINISTRATION');
    if (result.revision !== fresh.revision)
      throw new AccessError(409, 'Configuration changed during retrieval.');
    return normalizeBusinessAdministration(result);
  }
  async dashboard(actor: string, query: BusinessQuery, exporting = false) {
    const result = await this.readOnce<BusinessDashboard>(
      actor,
      'dbo.BusinessDashboard',
      query,
      exporting,
    );
    result.context = normalizeBusinessCollections(result.context, ['scopes', 'hierarchy']);
    assertBusinessScope(result.context, await this.context(actor, true), exporting);
    return normalizeBusinessCollections(result, [
      'coverage',
      'credentialCoverage',
      'uncataloguedCredentials',
      'distribution',
      'categories',
      'comparisons',
      'expiry',
      'activity',
      'rows',
    ]);
  }
  async employeeCard(actor: string, employeeCode: string, query: BusinessEmployeeCardQuery) {
    const { context, ...card } = await this.execute<
      BusinessEmployeeCard & { context: Pick<BusinessContext, 'revision' | 'scopes'> }
    >(actor, 'dbo.BusinessEmployeeCard', undefined, request =>
      request
        .input('employee_code', sql.NVarChar(40), employeeCode)
        .input('scope', sql.UniqueIdentifier, query.scopeId ?? null)
        .input('hierarchy', sql.UniqueIdentifier, query.hierarchyId ?? null)
        .input('dataset', sql.VarChar(20), query.dataset)
        .input('page', sql.Int, query.page),
    );
    assertBusinessScope(
      normalizeBusinessCollections(context, ['scopes']),
      await this.context(actor, true),
    );
    return normalizeBusinessCollections(card, ['rows']);
  }
  async domainExperience(
    actor: string,
    query: ReturnType<typeof businessExperienceQuery>,
    includeTerms = false,
  ) {
    type Result = Awaited<ReturnType<NonNullable<BusinessStore['domainExperience']>>>;
    const { revision, scopes, ...result } = await this.readOnce<
      Result & Pick<BusinessContext, 'revision' | 'scopes'>
    >(actor, 'dbo.BusinessDomainExperience', { ...query, includeTerms });
    const current = await this.context(actor, !query.hierarchyId);
    assertBusinessScope({ revision, scopes: scopes ?? [] }, current);
    if ((query.domainId && !result.domainLabel) || (query.industryId && !result.industryLabel))
      throw new AccessError(503, 'Domain Analytics catalogue filters are unavailable.');
    return {
      ...normalizeBusinessCollections(result, ['rows']),
      asOf: /(?:Z|[+-]\d\d:\d\d)$/i.test(result.asOf) ? result.asOf : result.asOf + 'Z',
      scopeLabel: query.scopeId
        ? current.scopes.find(scope => scope.id === query.scopeId)?.label
        : 'All authorized scopes',
      hierarchyLabel: current.hierarchy?.find(item => item.id === query.hierarchyId)?.name,
    };
  }
  async peopleSearch(actor: string, query: PeopleSearchQuery, exporting = false) {
    const result = await this.readOnce<PeopleSearchResult>(
      actor,
      'dbo.BusinessPeopleSearch',
      query,
      exporting,
    );
    result.context = normalizeBusinessCollections(result.context, ['scopes', 'hierarchy']);
    const fresh = await this.context(actor, true);
    assertBusinessScope(result.context, fresh, exporting);
    if (!fresh.canMatch) throw new AccessError(403, 'Matching access changed.');
    result.query = query;
    result.rows ??= [];
    result.requirements ??= [];
    return result;
  }
  async change(actor: string, change: BusinessChange) {
    identifier(actor);
    try {
      await withRuntimeDatabase(pool =>
        pool
          .request()
          .input('account_id', sql.UniqueIdentifier, this.accountId)
          .input('actor_id', sql.UniqueIdentifier, actor)
          .input('expected_revision', sql.Int, change.revision)
          .input('kind', sql.VarChar(30), change.kind)
          .input('id', sql.UniqueIdentifier, change.id)
          .input('payload', sql.NVarChar(sql.MAX), JSON.stringify(change.payload))
          .execute('dbo.SaveBusinessChange'),
      );
    } catch (error) {
      this.failure(error);
    }
  }
  async recoverWorkflow(actor: string, operation: string, payload: Record<string, unknown>) {
    const before = await this.context(actor);
    const result = await this.execute<Record<string, unknown> | null>(
      actor,
      operation === 'SAVE_MASTER' ? 'dbo.SaveCatalogueMaster' : 'dbo.BusinessWorkflowRecovery',
      payload,
      request =>
        request.input(
          'operation',
          sql.VarChar(30),
          operation === 'SAVE_MASTER' ? 'RECOVER_MASTER' : operation,
        ),
    );
    const after = await this.context(actor);
    if (!isDeepStrictEqual({ ...before, asOf: undefined }, { ...after, asOf: undefined }))
      throw new AccessError(409, 'Access changed during recovery. Reload before continuing.');
    return result;
  }
  async notifications(actor: string, expectedRevision?: number) {
    if (expectedRevision !== undefined)
      return this.execute<{ id: string; at: string; title: string; body: string; href: string }[]>(
        actor,
        'dbo.BusinessAmendmentNotifications',
        undefined,
        request => request.input('expected_revision', sql.Int, expectedRevision),
      );
    const before = await this.context(actor);
    const result = await this.execute<
      { id: string; at: string; title: string; body: string; href: string }[]
    >(actor, 'dbo.BusinessAmendmentNotifications');
    const after = await this.context(actor);
    if (!isDeepStrictEqual({ ...before, asOf: undefined }, { ...after, asOf: undefined }))
      throw new AccessError(409, 'Access changed during notification retrieval.');
    return result;
  }
  async workflow(actor: string, operation: string, payload: Record<string, unknown>) {
    if (operation === 'MASTERS') {
      const includeInactive = payload.includeInactive === true;
      const before = await this.checkReadAccess(actor, operation, includeInactive);
      const result = await this.execute<Record<string, unknown>>(
        actor,
        'dbo.BusinessWorkflow',
        payload,
        request => request.input('operation', sql.VarChar(30), operation),
      );
      const after = await this.checkReadAccess(actor, operation, includeInactive);
      if (before.revision !== result.revision || result.revision !== after.revision)
        throw new AccessError(409, 'Access changed during retrieval. Reload before continuing.');
      return normalizeBusinessCollections(result, ['providers', 'certifications', 'skills']);
    }
    const reading = ['AMENDMENTS', 'AMENDMENT', 'DEMANDS', 'MATCHES'].includes(operation);
    const before = reading ? await this.context(actor) : undefined;
    const result = await this.execute<Record<string, unknown>>(
      actor,
      operation === 'SAVE_MASTER' ? 'dbo.SaveCatalogueMaster' : 'dbo.BusinessWorkflow',
      payload,
      request => request.input('operation', sql.VarChar(30), operation),
    );
    if (before) {
      const after = await this.context(actor);
      if (!isDeepStrictEqual({ ...before, asOf: undefined }, { ...after, asOf: undefined }))
        throw new AccessError(409, 'Access changed during retrieval. Reload before continuing.');
      if (['DEMANDS', 'MATCHES'].includes(operation)) assertBusinessScope(before, after);
    }
    if (['AMENDMENTS', 'DEMANDS', 'MATCHES'].includes(operation))
      return normalizeBusinessCollections(result, ['rows']);
    return result;
  }
}
