import type { Express, Request } from 'express';
import sql from 'mssql';
import { withRuntimeDatabase } from '../../shared/database.js';
import { readSqlJson } from '../../shared/sql-json.js';
import { AccessError } from '../../shared/errors.js';
import { uuid } from './skill-catalogue.js';

type Operation =
  | 'OWN'
  | 'QUEUE'
  | 'SUBMIT'
  | 'DECIDE'
  | 'REQUEST'
  | 'CATALOGUE'
  | 'CATALOGUE_SAVE'
  | 'CATALOGUE_DECIDE';

function payload(operation: Operation, req: Request) {
  if (operation === 'QUEUE') {
    const page = Number(req.query.page ?? 1);
    if (!Number.isInteger(page) || page < 1 || page > 10000)
      throw new AccessError(400, 'Choose a valid page.');
    return { page };
  }
  if (operation === 'OWN' || operation === 'CATALOGUE') return {};
  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new AccessError(400, 'Complete the required fields.');
  const text = (key: string, limit: number, required = true) => {
    const value = body[key] ?? '';
    if (typeof value !== 'string' || value.trim().length > limit || (required && !value.trim()))
      throw new AccessError(400, 'Complete the required fields and check text lengths.');
    return value.trim();
  };
  const id = (key: string) => {
    const value = body[key];
    if (typeof value !== 'string' || !uuid.test(value))
      throw new AccessError(400, 'Choose a valid record.');
    return value.toLowerCase();
  };
  const revision = () => {
    if (typeof body.revision !== 'number' || !Number.isInteger(body.revision) || body.revision < 1)
      throw new AccessError(400, 'Refresh this record first.');
    return body.revision;
  };
  if (operation === 'SUBMIT') {
    const date = (key: string, required: boolean) => {
      const value = text(key, 10, required);
      if (!value) return undefined;
      const parsed = new Date(value + 'T00:00:00Z');
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        Number.isNaN(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== value
      )
        throw new AccessError(400, 'Choose a valid start and end date.');
      return value;
    };
    if (typeof body.rank !== 'number' || ![1, 2, 3, 4].includes(body.rank))
      throw new AccessError(400, 'Choose a proficiency level.');
    return {
      ...(body.id === undefined
        ? { intentId: id('intentId') }
        : { id: id('id'), revision: revision() }),
      domainId: id('domainId'),
      ...(body.industryId ? { industryId: id('industryId') } : {}),
      startOn: date('startOn', true),
      endOn: date('endOn', false),
      rank: body.rank,
      summary: text('summary', 1000, false),
    };
  }
  if (operation === 'DECIDE' || operation === 'CATALOGUE_DECIDE') {
    const status = body.status;
    if (
      status !== 'APPROVED' &&
      status !== 'REJECTED' &&
      !(operation === 'DECIDE' && status === 'CHANGES_REQUESTED')
    )
      throw new AccessError(400, 'Choose a valid decision.');
    return { id: id('id'), revision: revision(), status, feedback: text('feedback', 500, false) };
  }
  if (body.kind !== 'DOMAIN' && body.kind !== 'INDUSTRY')
    throw new AccessError(400, 'Choose Work domain or Industry.');
  return {
    kind: body.kind,
    name: text('name', 100),
    ...(operation === 'REQUEST' ? { reason: text('reason', 500) } : {}),
    ...(operation === 'REQUEST' && body.targetId !== undefined ? { targetId: id('targetId') } : {}),
  };
}

export class SqlDomainExperience {
  constructor(private accountId: string) {}
  async readOwn(actor: string) {
    const result = (await this.run(actor, 'OWN', {})) as {
      terms?: { id: string; name: string }[];
      entries?: {
        approved?: { domainId: string; rank: number; startOn: string; endOn?: string };
      }[];
    };
    const names = new Map((result.terms ?? []).map(term => [term.id.toLowerCase(), term.name]));
    return (result.entries ?? []).flatMap(entry => {
      const approved = entry.approved;
      const domain = approved && names.get(approved.domainId.toLowerCase());
      if (!approved || !domain) return [];
      return [{ domain, rank: approved.rank, startOn: approved.startOn, endOn: approved.endOn }];
    });
  }
  async run(actor: string, operation: Operation, data: object) {
    try {
      return await withRuntimeDatabase(async pool => {
        const result = await pool
          .request()
          .input('account_id', sql.UniqueIdentifier, this.accountId)
          .input('actor_id', sql.UniqueIdentifier, actor)
          .input('operation', sql.VarChar(20), operation)
          .input('payload', sql.NVarChar(sql.MAX), JSON.stringify(data))
          .execute('dbo.DomainExperienceWorkspace');
        const json = result.recordset?.[0]?.json;
        if (typeof json !== 'string')
          throw new AccessError(
            503,
            'Domain Experience did not return a result. Refresh before retrying.',
          );
        return readSqlJson<object>(json);
      });
    } catch (error) {
      const number = (error as { number?: number }).number;
      if (number === 51003)
        throw new AccessError(403, 'Current access does not allow this experience action.');
      if (number === 51009) throw new AccessError(409, (error as Error).message);
      if (number === 51000) throw new AccessError(400, (error as Error).message);
      if (number === 2601 || number === 2627)
        throw new AccessError(409, 'This catalogue term already exists.');
      if (number === 2812)
        throw new AccessError(503, 'Domain Experience database migration is pending.');
      throw error;
    }
  }
}

export function registerDomainExperienceRoutes(app: Express, store?: SqlDomainExperience) {
  const own = '/api/my-skills/domain-experience',
    queue = '/api/skill-reviews/domain-experience',
    catalogue = '/api/skills/experience-catalogue';
  function route(
    path: string,
    operation: Operation,
    actorKey: 'claimActor' | 'catalogueActor',
    method: 'get' | 'post',
  ) {
    app[method](path, async (req, res) => {
      if (!store) throw new AccessError(503, 'Domain Experience is unavailable.');
      res.json(await store.run(res.locals[actorKey], operation, payload(operation, req)));
    });
  }
  route(own, 'OWN', 'claimActor', 'get');
  route(own, 'SUBMIT', 'claimActor', 'post');
  route(own + '/request', 'REQUEST', 'claimActor', 'post');
  route(queue, 'QUEUE', 'claimActor', 'get');
  route(queue, 'DECIDE', 'claimActor', 'post');
  route(catalogue, 'CATALOGUE', 'catalogueActor', 'get');
  route(catalogue, 'CATALOGUE_SAVE', 'catalogueActor', 'post');
  route(catalogue + '/decision', 'CATALOGUE_DECIDE', 'catalogueActor', 'post');
}
