import { deletePersonalDraft } from './personal-drafts.js';
import sql from 'mssql';
import { withRuntimeDatabase } from '../../shared/database.js';
import { AccessError } from '../../shared/errors.js';
import { errorType, logEvent } from '../../shared/logger.js';
import { readPortfolioSummary } from './personal-portfolio.js';
import type {
  Certification,
  CertificationChange,
  CertificationQuery,
  CertificationStore,
} from './certifications.js';

export class SqlCertificationStore implements CertificationStore {
  deleteDraft(
    actor: string,
    id: string,
    revision: number,
    submission?: { id: string; revision: number },
  ) {
    return deletePersonalDraft(
      this.database,
      this.account,
      actor,
      'CERTIFICATION',
      id,
      revision,
      submission,
    );
  }

  constructor(
    private account: string,
    private database: typeof withRuntimeDatabase = withRuntimeDatabase,
  ) {}
  private async run(
    actor: string,
    operation: string,
    payload: object,
    transaction?: sql.Transaction,
  ) {
    try {
      const execute = async (connection: sql.ConnectionPool | sql.Transaction) => {
        const result = await (
          connection instanceof sql.Transaction ? new sql.Request(connection) : connection.request()
        )
          .input('account_id', sql.UniqueIdentifier, this.account)
          .input('actor_id', sql.UniqueIdentifier, actor)
          .input('operation', sql.VarChar(20), operation)
          .input('payload', sql.NVarChar(sql.MAX), JSON.stringify(payload))
          .execute('dbo.CertificationWorkspace');
        return result.recordsets as unknown as sql.IRecordSet<Record<string, unknown>>[];
      };
      return transaction ? await execute(transaction) : await this.database(execute);
    } catch (e) {
      const number = (e as { number?: number }).number;
      if (number === 2812 || number === 208)
        throw new AccessError(
          503,
          'Certification storage is unavailable. Apply migration 053 before enabling this feature.',
        );
      if (number === 51018)
        throw new AccessError(
          409,
          'The certificate must match an approved catalogue entry before approval.',
        );
      if (number === 51014)
        throw new AccessError(
          409,
          'This certification already exists. Link the existing certificate, continue its draft, or use Renew.',
        );
      if (number === 51003)
        throw new AccessError(403, 'Certification access is no longer available.');
      if (number === 51004) throw new AccessError(404, 'Certification unavailable.');
      if (number === 51009)
        throw new AccessError(409, 'Certification changed. Refresh before saving.');
      if (number === 51010)
        throw new AccessError(409, 'This certification cannot be changed in its current state.');
      if (number === 51011)
        throw new AccessError(
          409,
          'An active current reporting manager with approval access is required.',
        );
      if (number === 51012)
        throw new AccessError(
          400,
          /linked|combined|skill/i.test((e as Error).message)
            ? 'Link a skill and submit this credential through its combined capability request.'
            : 'Attach a certificate file before submitting.',
        );
      if (number === 2601 || number === 2627)
        throw new AccessError(409, 'Another active renewal exists. Open that renewal to continue.');
      if (number === 51013)
        throw new AccessError(
          400,
          'Renew the same credential and issuer with current validity extending the original expiry.',
        );
      if (number === 51000 || number === 547)
        throw new AccessError(400, 'Check credential details and approval feedback.');
      throw e;
    }
  }
  private records(rows: Record<string, unknown>[]): Certification[] {
    return rows.map(row => ({
      ...row,
      id: String(row.id).toLowerCase(),
      activeSubmissionId: row.activeSubmissionId
        ? String(row.activeSubmissionId).toLowerCase()
        : undefined,
      relatedSkills:
        typeof row.relatedSkills === 'string'
          ? JSON.parse(row.relatedSkills).map((s: { id: string; name: string }) => ({
              ...s,
              id: s.id.toLowerCase(),
            }))
          : undefined,
      personId: String(row.personId).toLowerCase(),
      reviewerId: row.reviewerId ? String(row.reviewerId).toLowerCase() : undefined,
    })) as Certification[];
  }
  async read(actor: string, query: CertificationQuery) {
    if (query.portfolio) {
      return this.database(async pool => {
        const result = await pool
          .request()
          .input('account_id', sql.UniqueIdentifier, this.account)
          .input('actor_id', sql.UniqueIdentifier, actor)
          .input('kind', sql.VarChar(15), 'CERTIFICATION')
          .input('payload', sql.NVarChar(sql.MAX), JSON.stringify(query.portfolio))
          .execute('dbo.ReadPersonalPortfolioPage');
        const sets = result.recordsets as unknown as sql.IRecordSet<Record<string, unknown>>[];
        const summary = sets[0][0];
        return {
          total: Number(summary.total),
          page: Number(summary.page),
          pageSize: Number(summary.pageSize),
          portfolioSummary: readPortfolioSummary(String(summary.portfolioSummary)),
          records: this.records(sets[1]),
        };
      }).catch(e => {
        if ((e as { number?: number }).number === 51003)
          throw new AccessError(403, 'Certification access is no longer available.');
        if ((e as { number?: number }).number === 51000)
          throw new AccessError(400, 'Invalid portfolio filters.');
        throw e;
      });
    }
    const sets = await this.run(actor, 'LIST', query);
    return { total: Number(sets[0][0].total), records: this.records(sets[1]) };
  }
  async get(actor: string, id: string) {
    const sets = await this.run(actor, 'GET', { id });
    if (!sets[0]?.length) throw new AccessError(404, 'Certification unavailable.');
    return this.records(sets[0])[0];
  }
  async change(actor: string, change: CertificationChange) {
    if (!((change.action === 'SAVE' || change.action === 'SAVE_SUBMIT') && change.renewedFromId)) {
      await this.run(actor, change.action, change);
      return change.revision + 1;
    }
    // Both procedures use nested transactions. Only this outer transaction may
    // commit the saved draft, renewal link, optional submission and their audits.
    return this.database(async pool => {
      const transaction = new sql.Transaction(pool);
      let rolledBack = false;
      transaction.on('rollback', () => {
        rolledBack = true;
      });
      await transaction.begin();
      try {
        await this.run(actor, 'SAVE', change, transaction);
        await new sql.Request(transaction)
          .input('account_id', sql.UniqueIdentifier, this.account)
          .input('actor_id', sql.UniqueIdentifier, actor)
          .input('certification_id', sql.UniqueIdentifier, change.id)
          .input('renewed_from_id', sql.UniqueIdentifier, change.renewedFromId)
          .execute('dbo.LinkCertificationRenewal');
        let revision = change.revision + 1;
        if (change.action === 'SAVE_SUBMIT') {
          await this.run(actor, 'SUBMIT', { ...change, revision }, transaction);
          revision++;
        }
        await transaction.commit();
        return revision;
      } catch (e) {
        if (!rolledBack)
          await transaction.rollback().catch(error => {
            logEvent('error', 'certification.renewal_rollback_failed', {
              errorType: errorType(error),
            });
          });
        const number = (e as { number?: number }).number;
        if (number === 51003)
          throw new AccessError(403, 'Only your own approved credential can be renewed.');
        if (number === 51004) throw new AccessError(404, 'Credential renewal is unavailable.');
        if (number === 51009)
          throw new AccessError(409, 'This credential changed. Refresh before retrying.');
        if (number === 51013)
          throw new AccessError(
            400,
            'Renew the same credential and issuer with current validity extending the original expiry.',
          );
        if (number === 51010 || number === 2601 || number === 2627)
          throw new AccessError(
            409,
            'A renewal already exists or this credential cannot be renewed.',
          );
        throw e;
      }
    });
  }

  async notifications(actor: string) {
    return this.readNotifications(actor, 'dbo.ReadCertificationNotifications');
  }

  async expiryNotifications(actor: string, reminderPage: number) {
    return this.readNotifications(actor, 'dbo.CertificationExpiryNotifications', reminderPage);
  }

  private async readNotifications(
    actor: string,
    procedure: 'dbo.ReadCertificationNotifications' | 'dbo.CertificationExpiryNotifications',
    reminderPage?: number,
  ) {
    const result = await this.database(pool => {
      const request = pool
        .request()
        .input('account_id', sql.UniqueIdentifier, this.account)
        .input('actor_id', sql.UniqueIdentifier, actor);
      if (reminderPage !== undefined) request.input('reminder_page', sql.Int, reminderPage);
      return request.execute(procedure);
    }).catch(error => {
      const number = (error as { number?: number }).number;
      if (number === 51003)
        throw new AccessError(403, 'Certification notification access is no longer available.');
      if (number === 51004) throw new AccessError(404, 'Certification notifications unavailable.');
      if (number === 2812 || number === 208)
        throw new AccessError(503, 'Certification notifications are unavailable.');
      throw error;
    });
    return result.recordset.map(row => ({
      id: String(row.id),
      at: row.at instanceof Date ? row.at.toISOString() : String(row.at),
      title: String(row.title),
      body: String(row.body),
      href: String(row.href),
    }));
  }
}
