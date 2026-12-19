import { verifyRequestIdentity } from '../../shared/request-identity.js';
import { readActorAccess } from '../access/index.js';
import type { Express } from 'express';
import type { Identity, DevelopmentSessions } from '../identity/index.js';
import type { AccessStore } from '../access/index.js';
import { AccessError } from '../../shared/errors.js';
import {
  dashboardManifest,
  dashboardPolicy,
  loadDashboardCard,
  loadDashboardOverview,
  type DashboardSources,
  type CardId,
} from './dashboard.js';
export interface DashboardDependencies extends DashboardSources {
  verify: (authorization: string | undefined) => Promise<Identity>;
  resolveAccess?: (identity: Identity) => Promise<string | undefined>;
  access?: AccessStore;
}
export function registerDashboardRoutes(
  app: Express,
  deps: DashboardDependencies | undefined,
  store?: AccessStore,
  demo?: DevelopmentSessions,
) {
  app.use('/api/dashboard', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    let actor: string | undefined;
    if (demo?.subject(req)) {
      if (!demo.requestAllowed(req)) {
        res.sendStatus(403);
        return;
      }
      actor = demo.subject(req);
    } else {
      let identity: Identity;
      try {
        if (!deps?.resolveAccess) throw Error();
        identity = await verifyRequestIdentity(req, deps.verify);
      } catch {
        res.sendStatus(401);
        return;
      }
      actor = await deps!.resolveAccess!(identity);
    }
    const state = await readActorAccess(deps?.access ?? store, actor),
      person = state?.people.find(
        p => p.id === actor && p.active && (!demo?.subject(req) || !p.entraObjectId),
      );
    if (!state || !person) {
      res.sendStatus(403);
      return;
    }
    if (
      Object.keys(req.query).some(key => key !== 'status') ||
      (Object.keys(req.query).length &&
        (req.path !== '/requests' ||
          typeof req.query.status !== 'string' ||
          !['SUBMITTED', 'IN_PROGRESS', 'RESOLVED', 'CANCELLED'].includes(req.query.status)))
    ) {
      res.status(400).json({
        error: {
          message: 'Choose a valid request status. Dashboard scope is resolved by the server.',
        },
      });
      return;
    }
    res.locals.dashboardPerson = person;
    res.locals.dashboardState = state;
    res.locals.dashboardRevision = state.revision;
    res.locals.dashboardPolicy = dashboardPolicy(state, person);
    next();
  });
  app.get('/api/dashboard', (_req, res) =>
    res.json(dashboardManifest(res.locals.dashboardState, res.locals.dashboardPerson, deps ?? {})),
  );
  const recheck = async (res: { locals: Record<string, any> }, cards: CardId[]) => {
    const state = await readActorAccess((deps?.access ?? store)!, res.locals.dashboardPerson.id),
      person = state.people.find(p => p.id === res.locals.dashboardPerson.id && p.active);
    if (state.revision !== res.locals.dashboardRevision)
      throw new AccessError(409, 'Workspace changed. Refresh your dashboard.');
    if (!person || dashboardPolicy(state, person) !== res.locals.dashboardPolicy)
      throw new AccessError(403, 'Dashboard access changed. Refresh your dashboard.');
    const allowed = dashboardManifest(state, person, deps ?? {}).cards;
    if (cards.some(id => !allowed.some(card => card.id === id)))
      throw new AccessError(403, 'Dashboard access changed. Refresh your dashboard.');
  };
  app.get('/api/dashboard/overview', async (req, res, next) => {
    res.vary('Accept');
    const stream = req.get('Accept') === 'application/x-ndjson';
    const write = (event: object) => {
      if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(event) + '\n');
    };
    let failed = false;
    const streamFailure = (error: unknown) => {
      if (failed) return;
      failed = true;
      write({
        error: {
          status: error instanceof AccessError ? error.status : 503,
          message: error instanceof AccessError ? error.message : 'Dashboard could not be loaded.',
        },
      });
      res.end();
    };
    let batch: { frames: { card: CardId; result: unknown }[]; ready: Promise<void> } | undefined;
    const streamCard = async (card: CardId, result: unknown) => {
      if (failed || res.destroyed) return;
      if (!batch) {
        const frames: { card: CardId; result: unknown }[] = [];
        // Only batch completed cards. Later cards need a fresh delivery check.
        const ready = new Promise<void>(resolve => setTimeout(resolve, 8)).then(async () => {
          batch = undefined;
          if (failed || res.destroyed) return;
          try {
            await recheck(
              res,
              frames.map(frame => frame.card),
            );
            if (!failed) for (const frame of frames) write(frame);
          } catch (error) {
            streamFailure(error);
          }
        });
        batch = { frames, ready };
      }
      batch.frames.push({ card, result });
      return batch.ready;
    };
    try {
      const { dashboardPerson: person, dashboardState: state } = res.locals;
      if (stream) {
        res.type('application/x-ndjson');
        res.set('X-Accel-Buffering', 'no');
        write({ manifest: { ...dashboardManifest(state, person, deps ?? {}), cardData: {} } });
      }
      const result = await loadDashboardOverview(
        person.id,
        state,
        person,
        deps ?? {},
        new Date(),
        stream ? streamCard : undefined,
      );
      if (failed || res.destroyed) return;
      await recheck(
        res,
        result.cards.map(card => card.id),
      );
      if (stream) {
        if (!failed) {
          write({ complete: true });
          res.end();
        }
      } else res.json(result);
    } catch (e) {
      if (stream && res.headersSent) streamFailure(e);
      else if (e instanceof AccessError)
        res.status(e.status).json({ error: { message: e.message } });
      else next(e);
    }
  });
  app.get('/api/dashboard/:card', async (req, res) => {
    try {
      if (!['attention', 'learning', 'capability', 'requests'].includes(req.params.card as string))
        throw new AccessError(404, 'Unknown dashboard card.');
      const data = await loadDashboardCard(
        req.params.card as CardId,
        res.locals.dashboardPerson.id,
        res.locals.dashboardState,
        res.locals.dashboardPerson,
        deps ?? {},
        new Date(),
        req.query.status as string | undefined,
      );
      await recheck(res, [req.params.card as CardId]);
      res.json(data);
    } catch (e) {
      if (e instanceof AccessError) {
        res.status(e.status).json({ error: { message: e.message } });
        return;
      }
      throw e;
    }
  });
}
