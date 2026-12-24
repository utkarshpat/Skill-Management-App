import sql from 'mssql';
import type { Request, Response, NextFunction } from 'express';
import { AccessError } from '../../shared/errors.js';
import { withRuntimeDatabase } from '../../shared/database.js';
import { reviewIdentifier } from './claims.js';

export async function deletePersonalDraft(
  database: typeof withRuntimeDatabase,
  account: string,
  actor: string,
  kind: 'SKILL' | 'CERTIFICATION',
  id: string,
  revision: number,
  submission?: { id: string; revision: number },
) {
  try {
    await database(pool =>
      pool
        .request()
        .input('account_id', sql.UniqueIdentifier, account)
        .input('actor_id', sql.UniqueIdentifier, actor)
        .input('kind', sql.VarChar(20), kind)
        .input('id', sql.UniqueIdentifier, id)
        .input('expected_revision', sql.Int, revision)
        .input('submission_id', sql.UniqueIdentifier, submission?.id ?? null)
        .input('submission_revision', sql.Int, submission?.revision ?? null)
        .execute('dbo.DeletePersonalDraftRecord'),
    );
  } catch (error) {
    switch ((error as { number?: number }).number) {
      case 51000:
        throw new AccessError(400, 'Invalid draft or revision.');
      case 51003:
        throw new AccessError(403, 'Draft management denied.');
      case 51004:
        throw new AccessError(404, 'Draft unavailable.');
      case 51009:
        throw new AccessError(409, 'Draft changed. Refresh before retrying.');
      case 51010:
        throw new AccessError(409, (error as Error).message);
      case 2812:
        throw new AccessError(503, 'Draft deletion is unavailable.');
      default:
        throw error;
    }
  }
}

export function deleteDraftRoute(
  store:
    | {
        deleteDraft?(
          actor: string,
          id: string,
          revision: number,
          submission?: { id: string; revision: number },
        ): Promise<void>;
      }
    | undefined,
  actor: (res: Response) => string,
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = reviewIdentifier(req.params.id);
      const revision = req.body?.revision;
      if (
        !Number.isInteger(revision) ||
        revision < 1 ||
        revision > 2147483647 ||
        Object.keys(req.body).some(
          key => !['revision', 'submissionId', 'submissionRevision'].includes(key),
        )
      )
        throw new AccessError(400, 'A saved draft revision is required.');
      if (!store?.deleteDraft) throw new AccessError(503, 'Draft deletion is unavailable.');
      const { submissionId, submissionRevision } = req.body;
      const linked = submissionId !== undefined || submissionRevision !== undefined;
      if (
        linked &&
        (!Number.isInteger(submissionRevision) ||
          submissionRevision < 1 ||
          submissionRevision > 2147483647)
      )
        throw new AccessError(400, 'A saved submission revision is required.');
      const submission = linked
        ? { id: reviewIdentifier(submissionId), revision: submissionRevision }
        : undefined;
      await store.deleteDraft(actor(res), id, revision, submission);
      res.json({ deleted: true });
    } catch (error) {
      next(error);
    }
  };
}
