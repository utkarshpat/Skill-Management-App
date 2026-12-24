import { deleteDraftRoute } from './personal-drafts.js';
import { verifyRequestIdentity } from '../../shared/request-identity.js';
import { readActorAccess, readReviewAccess, templateFeatureAvailable } from '../access/index.js';
import { raw, type Express } from 'express';
import { uploadChunk } from './upload-chunks.js';
import { streamPrivateFile } from '../../shared/private-file-response.js';
import type { EvidenceStore } from './evidence.js';
import type { Identity, DevelopmentSessions } from '../identity/index.js';
import {
  can,
  canReviewAssigned,
  effectiveClaimReview,
  effectiveAccess,
  type AccessStore,
} from '../access/index.js';

import { AccessError } from '../../shared/errors.js';
import { personalPortfolioQuery } from './personal-portfolio.js';
import { skillType } from './skill-catalogue.js';
import { registerDomainExperienceRoutes, type SqlDomainExperience } from './domain-experience.js';
import {
  claimChange,
  claimCategory,
  claimResultSize,
  claimPage,
  claimSearch,
  claimTransition,
  teamQuery,
  reviewQuery,
  reviewIdentifier,
  type ClaimsStore,
} from './claims.js';

export interface ClaimsHttpDependencies {
  verify: (authorization: string | undefined) => Promise<Identity>;
  resolveAccess?: (identity: Identity) => Promise<string | undefined>;
  access?: AccessStore;
  claims?: ClaimsStore;
  domainExperience?: SqlDomainExperience;
  aiConfigured?: boolean;
  evidenceStore?: EvidenceStore;
}
export function registerClaimsRoutes(
  app: Express,
  dependencies: ClaimsHttpDependencies | undefined,
  store?: AccessStore,
  demo?: DevelopmentSessions,
) {
  app.use(['/api/my-skills', '/api/skill-reviews'], async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    let actor: string | undefined;
    if (demo?.subject(req)) {
      if (!demo.requestAllowed(req) || (req.method !== 'GET' && !demo!.mutationAllowed(req))) {
        res.sendStatus(403);
        return;
      }
      actor = (await demo.person(req))?.id;
    } else {
      let identity: Identity;
      try {
        if (!dependencies?.resolveAccess) throw new Error();
        identity = await verifyRequestIdentity(req, dependencies.verify);
      } catch {
        res.status(401).json({
          error: {
            code: 'NOT_AUTHORIZED',
            message: 'Sign in to continue.',
            requestId: res.locals.requestId,
          },
        });
        return;
      }
      actor = await dependencies!.resolveAccess!(identity);
    }
    const state = await readActorAccess(dependencies?.access ?? store, actor),
      person = state?.people.find(item => item.id === actor && item.active);
    const review = req.baseUrl === '/api/skill-reviews';
    if (
      !state ||
      !person ||
      !can(state, person, 'profile.view', true) ||
      (review
        ? !canReviewAssigned(state, person)
        : !can(state, person, 'skill.view', true) ||
          ((req.method !== 'GET' || req.path === '/catalogue') &&
            (!can(state, person, 'skill.claim', true) || !can(state, person, 'skill.view'))))
    ) {
      res.sendStatus(403);
      return;
    }
    res.locals.claimActor = person.id;
    res.locals.claimAccessRevision = state.revision;
    if (review) res.locals.claimAccessState = state;
    next();
  });
  app.delete(
    '/api/my-skills/:id/draft',
    deleteDraftRoute(dependencies?.claims, res => res.locals.claimActor),
  );
  registerDomainExperienceRoutes(app, dependencies?.domainExperience);
  for (const root of ['/api/my-skills', '/api/skill-reviews']) {
    app.get(root + '/:claim/evidence', async (req, res) => {
      try {
        if (!dependencies?.evidenceStore)
          throw new AccessError(503, 'Evidence storage is not configured.');
        const state = await dependencies.evidenceStore.read(
          res.locals.claimActor,
          reviewIdentifier(req.params.claim),
        );
        res.json({
          ...state,
          canUpload: root === '/api/my-skills' && state.canUpload,
          items: state.items.map(({ blobName, ...item }) => item),
        });
      } catch (e) {
        if (e instanceof AccessError) {
          res.status(e.status).json({ error: { message: e.message } });
          return;
        }
        throw e;
      }
    });
    app.get(root + '/:claim/evidence/:image', async (req, res) => {
      try {
        if (!dependencies?.evidenceStore)
          throw new AccessError(503, 'Evidence storage is not configured.');
        const claimId = reviewIdentifier(req.params.claim),
          fileId = reviewIdentifier(req.params.image);
        const state = await dependencies.evidenceStore.read(res.locals.claimActor, claimId);
        const item = state.items.find(item => item.id === fileId);
        if (!item) throw new AccessError(404, 'Evidence unavailable.');
        const mime = item.mimeType ?? 'image/webp';
        if (!['image/webp', 'application/pdf'].includes(mime))
          throw new AccessError(503, 'Unsupported stored evidence.');
        const data = await dependencies.evidenceStore.image(res.locals.claimActor, claimId, fileId);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="evidence"; filename*=UTF-8''${encodeURIComponent(item.fileName ?? 'evidence.webp')}`,
        );
        res.type(mime);
        await streamPrivateFile(res, data);
      } catch (e) {
        if (e instanceof AccessError) {
          res.status(e.status).json({ error: { message: e.message } });
          return;
        }
        throw e;
      }
    });
  }
  app.post(
    '/api/my-skills/:claim/evidence',
    raw({ type: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'], limit: '10mb' }),
    async (req, res) => {
      try {
        if (!dependencies?.evidenceStore)
          throw new AccessError(503, 'Evidence storage is not configured.');
        const revision = Number(req.headers['x-claim-revision']);
        if (!Number.isSafeInteger(revision) || revision < 1 || !Buffer.isBuffer(req.body))
          throw new AccessError(400, 'Choose a file and save the claim first.');
        const file = {
          mimeType: String(req.headers['content-type'] ?? '').split(';')[0],
          fileName: (() => {
            try {
              return decodeURIComponent(String(req.headers['x-evidence-file-name'] ?? 'evidence'));
            } catch {
              throw new AccessError(400, 'Invalid evidence filename.');
            }
          })(),
        };
        const part = uploadChunk(req.headers);
        const store = dependencies.evidenceStore;
        if (part && !store.uploadPart) throw new AccessError(503, 'File part storage unavailable.');
        const state = part
          ? await store.uploadPart!(
              res.locals.claimActor,
              reviewIdentifier(req.params.claim),
              revision,
              req.body,
              file,
              part,
            )
          : await store.upload(
              res.locals.claimActor,
              reviewIdentifier(req.params.claim),
              revision,
              req.body,
              file,
            );
        if ('pending' in state) {
          res.status(202).json(state);
          return;
        }
        res.json({ ...state, items: state.items.map(({ blobName, ...item }) => item) });
      } catch (e) {
        if (e instanceof AccessError) {
          res.status(e.status).json({ error: { message: e.message } });
          return;
        }
        throw e;
      }
    },
  );
  app.get('/api/my-skills/journey', async (req, res) => {
    try {
      if (Object.keys(req.query).length)
        throw new AccessError(400, 'Journey scope is resolved from your own learning plans.');
      const state = await readActorAccess(dependencies?.access ?? store, res.locals.claimActor),
        person = state?.people.find(p => p.id === res.locals.claimActor && p.active);
      if (
        !state ||
        !person ||
        !templateFeatureAvailable(person.business, 'learning') ||
        !can(state, person, 'learning.view', true)
      )
        throw new AccessError(403, 'Learning access is unavailable.');
      if (!dependencies?.claims?.journey)
        throw new AccessError(503, 'Growth claim status is unavailable.');
      res.json(await dependencies.claims.journey(person.id));
    } catch (error) {
      if (error instanceof AccessError) {
        res.status(error.status).json({ error: { message: error.message } });
        return;
      }
      throw error;
    }
  });
  app.get('/api/my-skills', async (req, res) => {
    try {
      if (!dependencies?.claims) throw new AccessError(503, 'My Skills is not configured.');
      const page = claimPage(req.query.page);
      res.json(
        await dependencies.claims.read(
          res.locals.claimActor,
          page,
          req.query.portfolio === '1' ? personalPortfolioQuery(req.query) : undefined,
        ),
      );
    } catch (error) {
      if (error instanceof AccessError) {
        res.status(error.status).json({
          error: {
            code: 'SKILL_DRAFT_REJECTED',
            message: error.message,
            requestId: res.locals.requestId,
          },
        });
        return;
      }
      throw error;
    }
  });
  app.get('/api/my-skills/catalogue', async (req, res) => {
    try {
      if (!dependencies?.claims) throw new AccessError(503, 'My Skills is not configured.');
      res.json(
        await dependencies.claims.options(
          res.locals.claimActor,
          claimSearch(req.query.search),
          claimPage(req.query.page),
          claimCategory(req.query.category),
          claimResultSize(req.query.pageSize),
          skillType(req.query.skillType),
        ),
      );
    } catch (error) {
      if (error instanceof AccessError) {
        res.status(error.status).json({
          error: {
            code: 'SKILL_DRAFT_REJECTED',
            message: error.message,
            requestId: res.locals.requestId,
          },
        });
        return;
      }
      throw error;
    }
  });
  app.post('/api/my-skills', async (req, res) => {
    try {
      if (!dependencies?.claims) throw new AccessError(503, 'My Skills is not configured.');
      await dependencies.claims.save(res.locals.claimActor, claimChange(req.body));
      res.json({ saved: true });
    } catch (error) {
      if (error instanceof AccessError) {
        res.status(error.status).json({
          error: {
            code: 'SKILL_DRAFT_REJECTED',
            message: error.message,
            requestId: res.locals.requestId,
          },
        });
        return;
      }
      throw error;
    }
  });
  app.get('/api/skill-reviews', async (req, res) => {
    try {
      if (!dependencies?.claims?.reviews)
        throw new AccessError(503, 'Skill approvals are not configured.');
      // Use the revision checked during admission. Delivery still rechecks access
      // and rejects a result if the revision changed during the queue read.
      const revision = res.locals.claimAccessRevision;
      const query = reviewQuery(req.query),
        data = await dependencies.claims.reviews(
          res.locals.claimActor,
          claimPage(req.query.page),
          query,
        );
      const state = await readActorAccess(dependencies?.access ?? store, res.locals.claimActor),
        person = state?.people.find(p => p.id === res.locals.claimActor && p.active);
      if (
        !state ||
        !person ||
        !canReviewAssigned(state, person) ||
        !can(state, person, 'profile.view', true)
      )
        throw new AccessError(403, 'Approval access changed.');
      if (state.revision !== revision)
        throw new AccessError(409, 'Approval assignments changed. Refresh before continuing.');
      res.json({
        ...data,
        canAskTeamAi: Boolean(
          dependencies.aiConfigured &&
          dependencies.claims.team &&
          can(state, person, 'skill.view') &&
          canReviewAssigned(state, person),
        ),
        canRecommend: effectiveAccess(state, person, 'learning.recommend', 'DIRECT_REPORTS')
          .allowed,
        canViewTeam: Boolean(dependencies.claims.team && can(state, person, 'skill.view')),
        canReadHistory: Boolean(dependencies.claims.reviewDetail),
      });
    } catch (error) {
      if (error instanceof AccessError) {
        res.status(error.status).json({
          error: {
            code: 'SKILL_REVIEW_REJECTED',
            message: error.message,
            requestId: res.locals.requestId,
          },
        });
        return;
      }
      throw error;
    }
  });
  for (const path of ['/api/my-skills/submit', '/api/skill-reviews/decision'])
    app.post(path, async (req, res) => {
      try {
        if (!dependencies?.claims?.transition)
          throw new AccessError(503, 'Skill approvals are not configured.');
        const change = claimTransition(req.body);
        if (path.endsWith('/submit') !== (change.action === 'SUBMIT'))
          throw new AccessError(400, 'Choose a valid action for this page.');
        if (change.action !== 'SUBMIT') {
          if (!dependencies.claims.reviewDetail)
            throw new AccessError(503, 'Current claim access cannot be checked.');
          const access = dependencies.access ?? store;
          const revision = res.locals.claimAccessRevision;
          const detail = await dependencies.claims.reviewDetail(
            res.locals.claimActor,
            change.id,
            1,
          );
          const after = await readReviewAccess(
              access!,
              res.locals.claimActor,
              detail.claim.personId,
            ),
            actor = after.people.find(
              person => person.id === res.locals.claimActor && person.active,
            );
          if (after.revision !== revision || detail.claim.revision !== change.revision)
            throw new AccessError(409, 'Approval records changed. Refresh before continuing.');
          if (!actor || !effectiveClaimReview(after, actor, detail.claim).allowed)
            throw new AccessError(403, 'This claim is not currently available for your decision.');
        }
        // SQL rechecks exact resource authority and revision inside its transaction.
        await dependencies.claims.transition(res.locals.claimActor, change);
        res.json({ saved: true });
      } catch (error) {
        if (error instanceof AccessError) {
          res.status(error.status).json({
            error: {
              code: 'SKILL_REVIEW_REJECTED',
              message: error.message,
              requestId: res.locals.requestId,
            },
          });
          return;
        }
        throw error;
      }
    });
  app.get('/api/skill-reviews/team', async (req, res) => {
    try {
      const query = teamQuery(req.query),
        access = dependencies?.access ?? store;
      const before = res.locals.claimAccessState as Awaited<ReturnType<AccessStore['snapshot']>>;
      const actor = before.people.find(p => p.id === res.locals.claimActor && p.active);
      if (!actor || !can(before, actor, 'skill.view') || !canReviewAssigned(before, actor))
        throw new AccessError(403, 'Team capability access is unavailable.');
      if (!dependencies?.claims?.team)
        throw new AccessError(503, 'Team capability is not configured.');
      const revision = before.revision,
        data = await dependencies.claims.team(actor.id, query);
      const after = await readActorAccess(access, actor.id),
        current = after?.people.find(p => p.id === actor.id && p.active);
      if (
        !after ||
        !current ||
        !can(after, current, 'profile.view', true) ||
        !can(after, current, 'skill.view') ||
        !canReviewAssigned(after, current)
      )
        throw new AccessError(403, 'Team access changed. Reload your workspace.');
      if (after.revision !== revision)
        throw new AccessError(
          409,
          'Team assignments or claims changed. Refresh to load current records.',
        );
      res.json(data);
    } catch (error) {
      if (error instanceof AccessError) {
        res.status(error.status).json({
          error: {
            code: 'TEAM_CAPABILITY_REJECTED',
            message: error.message,
            requestId: res.locals.requestId,
          },
        });
        return;
      }
      throw error;
    }
  });
  app.get('/api/skill-reviews/:id', async (req, res) => {
    try {
      if (Object.keys(req.query).some(key => key !== 'page'))
        throw new AccessError(400, 'Unsupported history selector.');
      const id = reviewIdentifier(req.params.id),
        page = claimPage(req.query.page),
        access = dependencies?.access ?? store;
      const revision = res.locals.claimAccessRevision;
      if (!dependencies?.claims?.reviewDetail)
        throw new AccessError(503, 'Approval history is not configured.');
      const data = await dependencies.claims.reviewDetail(res.locals.claimActor, id, page),
        after = await readReviewAccess(access!, res.locals.claimActor, data.claim.personId),
        person = after.people.find(p => p.id === res.locals.claimActor && p.active);
      if (!person || !canReviewAssigned(after, person) || !can(after, person, 'profile.view', true))
        throw new AccessError(403, 'Approval access changed.');
      if (after.revision !== revision)
        throw new AccessError(409, 'Approval records changed. Refresh before continuing.');
      const reviewAccess = effectiveClaimReview(after, person, data.claim);
      if (!reviewAccess.allowed && reviewAccess.reasonCode !== 'NOT_AWAITING_REVIEW')
        throw new AccessError(404, 'Assigned approval unavailable.');
      res.json({ ...data, reviewAccess });
    } catch (error) {
      if (error instanceof AccessError) {
        res.status(error.status).json({
          error: {
            code: 'SKILL_REVIEW_REJECTED',
            message: error.message,
            requestId: res.locals.requestId,
          },
        });
        return;
      }
      throw error;
    }
  });
}
