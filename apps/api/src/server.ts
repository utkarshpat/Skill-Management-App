import { SqlBusinessStore } from './modules/business/index.js';
import { SqlDomainExperience } from './modules/skills/domain-experience.js';
import { fileURLToPath } from 'node:url';
import { SqlAnnouncements } from './modules/announcements/announcement-routes.js';
import { SqlAiBudget } from './modules/ai/budget.js';
import { KnowledgeTransferService } from './modules/knowledge-transfer/index.js';
import { SqlRecommendationStore } from './modules/recommendations/index.js';
import { SqlOrganizationStore } from './modules/organization/sql-store.js';
import { createApp } from './create-app.js';
import { SqlCapabilityLeads } from './modules/skills/capability-lead-routes.js';
import { SqlWorkflowStore } from './modules/workflows/index.js';
import { identityConfig } from './modules/identity/index.js';
import { applicationDependencies } from './application-dependencies.js';
import { privateStorageConfig } from './shared/private-files.js';
import { ownProfile } from './modules/identity/index.js';
import {
  closeRuntimeDatabase,
  warmRuntimeDatabase,
  withRuntimeDatabase,
} from './shared/database.js';
import { currentRequestId } from './shared/request-timing.js';
import { errorType, logEvent } from './shared/logger.js';
import { developmentLoginEnabled, hostedDemoConfig } from './modules/identity/index.js';
import { SqlAccessStore } from './modules/access/sql-access-store.js';
import { createEmployeeProfileReader } from './modules/identity/employee-profile.js';
import { StoredEmployeeDirectoryProvider } from './modules/identity/employee-directory.js';
import {
  AssistantService,
  configuredProvider,
  CertificateAutofillService,
} from './modules/ai/index.js';
import { SqlCapabilitySubmissionStore } from './modules/skills/sql-capability-submissions.js';
import { SqlCatalogueStore } from './modules/skills/sql-store.js';
import { SqlExcelBulkData } from './modules/skills/excel-bulk-routes.js';
import { SqlClaimsStore } from './modules/skills/sql-claims-store.js';
import { SqlCertificationStore } from './modules/skills/sql-certification-store.js';
import { SqlCertificationRecommendationStore } from './modules/skills/sql-certification-recommendation-store.js';
import { configuredEvidence } from './modules/skills/evidence.js';
import { SqlConversationsStore } from './modules/ai/conversations.js';
import {
  SqlLearningStore,
  SqlPracticeStore,
  LearningPracticeService,
  LearningPlannerService,
  LearningRecoveryService,
  SqlRecoveryStore,
  type QuizGenerator,
} from './modules/learning/index.js';

const port = Number(process.env.PORT ?? 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('PORT must be between 1 and 65535.');
const config = identityConfig(process.env);
const access = process.env.ACCESS_ACCOUNT_ID
  ? new SqlAccessStore(process.env.ACCESS_ACCOUNT_ID)
  : undefined;
const hostedDemo = hostedDemoConfig(process.env);
const developmentStore = hostedDemo || developmentLoginEnabled(process.env) ? access : undefined;
if (config && (hostedDemo || developmentLoginEnabled(process.env)))
  throw new Error(
    'Disable HOSTED_DEMO_LOGIN and DEV_DIRECT_LOGIN before enabling Microsoft sign-in.',
  );
const organization = process.env.ACCESS_ACCOUNT_ID
  ? new SqlOrganizationStore(process.env.ACCESS_ACCOUNT_ID)
  : undefined;
const employeeDirectory = new StoredEmployeeDirectoryProvider();
const employeeProfile = createEmployeeProfileReader({
  access,
  resolveIdentity: async identity => access?.resolveIdentity(identity),
  directory: employeeDirectory,
  ownOrganization: organization?.ownOrganization.bind(organization),
  legacyProfile: ownProfile,
});
const claims = process.env.ACCESS_ACCOUNT_ID
  ? new SqlClaimsStore(process.env.ACCESS_ACCOUNT_ID)
  : undefined;
const evidenceStore = configuredEvidence(process.env);
const certificationImages = configuredEvidence(process.env, 'certification');
const fileStorage =
  process.env.STORAGE_IS_SQL !== undefined || process.env.EVIDENCE_STORAGE_PROVIDER
    ? privateStorageConfig(process.env)
    : process.env.EVIDENCE_STORAGE_CONNECTION_STRING && process.env.EVIDENCE_STORAGE_CONTAINER
      ? {
          connection: process.env.EVIDENCE_STORAGE_CONNECTION_STRING,
          container: process.env.EVIDENCE_STORAGE_CONTAINER,
        }
      : undefined;
const certifications = process.env.ACCESS_ACCOUNT_ID
  ? new SqlCertificationStore(process.env.ACCESS_ACCOUNT_ID)
  : undefined;
const certificationRecommendations = process.env.ACCESS_ACCOUNT_ID
  ? new SqlCertificationRecommendationStore(process.env.ACCESS_ACCOUNT_ID)
  : undefined;
const catalogue = process.env.ACCESS_ACCOUNT_ID
  ? new SqlCatalogueStore(process.env.ACCESS_ACCOUNT_ID)
  : undefined;
process.env.PHASE_TWO_ENABLED = process.env.PHASE_TWO_ENABLED === 'true' ? 'true' : 'false';
const learning = access ? new SqlLearningStore(process.env.ACCESS_ACCOUNT_ID!) : undefined;
const recommendations = access
  ? new SqlRecommendationStore(process.env.ACCESS_ACCOUNT_ID!)
  : undefined;
const workflows = access ? new SqlWorkflowStore(process.env.ACCESS_ACCOUNT_ID!) : undefined;
const business = process.env.ACCESS_ACCOUNT_ID
  ? new SqlBusinessStore(process.env.ACCESS_ACCOUNT_ID, fileStorage)
  : undefined;
const aiBudget = access ? new SqlAiBudget(process.env.ACCESS_ACCOUNT_ID!) : undefined;
const provider = aiBudget?.configured ? configuredProvider(process.env) : undefined;
const announcements = process.env.ACCESS_ACCOUNT_ID
  ? new SqlAnnouncements(process.env.ACCESS_ACCOUNT_ID, provider, aiBudget)
  : undefined;
const capabilitySubmissions = process.env.ACCESS_ACCOUNT_ID
  ? new SqlCapabilitySubmissionStore(process.env.ACCESS_ACCOUNT_ID, fileStorage)
  : undefined;
const domainExperience = process.env.ACCESS_ACCOUNT_ID
  ? new SqlDomainExperience(process.env.ACCESS_ACCOUNT_ID)
  : undefined;
const certificateAutofill =
  access && claims && aiBudget && provider
    ? new CertificateAutofillService(
        access,
        claims,
        aiBudget,
        provider,
        async actor => (await capabilitySubmissions!.run(actor, 'OPTIONS', {})).definitions ?? [],
      )
    : undefined;
const knowledgeTransfer =
  access && aiBudget && process.env.KNOWLEDGE_TRANSFER_ENABLED === 'true'
    ? new KnowledgeTransferService(access, aiBudget, provider)
    : undefined;
const assistant = access
  ? new AssistantService(
      access,
      organization,
      provider,
      claims,
      usage =>
        logEvent('info', 'ai.usage', {
          requestId: currentRequestId(),
          ...usage,
        }),
      catalogue,
      process.env.ACCESS_ACCOUNT_ID
        ? new SqlConversationsStore(process.env.ACCESS_ACCOUNT_ID)
        : undefined,
      learning,
      workflows,
      aiBudget!,
      business,
      certifications,
      organization?.ownOrganization.bind(organization),
      capabilitySubmissions,
      announcements
        ? async actor =>
            (
              await announcements.execute<{ canPublish: boolean }>(actor, 'FEED', undefined, {
                page: 1,
                pending: true,
              })
            ).canPublish === true
        : undefined,
      domainExperience,
    )
  : undefined;
const learningGenerator: QuizGenerator | undefined = assistant
  ? async (actor, prompt, signal, task) => {
      const result = await assistant.learningOutput(
        actor,
        prompt,
        signal,
        task ?? { kind: 'quiz' },
      );
      return {
        artifact: result.artifact,
        reply: result.reply,
        provider: assistant.status().provider ?? 'AI',
      };
    }
  : undefined;
const practice =
  learning && process.env.ACCESS_ACCOUNT_ID
    ? new LearningPracticeService(
        learning,
        new SqlPracticeStore(process.env.ACCESS_ACCOUNT_ID),
        learningGenerator,
      )
    : undefined;
const planner = learning ? new LearningPlannerService(learning, learningGenerator) : undefined;
const recovery =
  learning && process.env.ACCESS_ACCOUNT_ID
    ? new LearningRecoveryService(
        learning,
        new SqlRecoveryStore(process.env.ACCESS_ACCOUNT_ID),
        learningGenerator,
      )
    : undefined;
const app = createApp(
  applicationDependencies(config, Boolean(developmentStore), {
    access,
    organization,
    business,
    ownOrganization: organization?.ownOrganization.bind(organization),
    assistant,
    knowledgeTransfer,
    catalogue,
    excelBulk: process.env.ACCESS_ACCOUNT_ID
      ? new SqlExcelBulkData(process.env.ACCESS_ACCOUNT_ID)
      : undefined,
    announcements,
    claims,
    domainExperience,
    certifications,
    capabilitySubmissions,
    capabilityLeads: process.env.ACCESS_ACCOUNT_ID
      ? new SqlCapabilityLeads(process.env.ACCESS_ACCOUNT_ID)
      : undefined,
    certificateAutofill: certificateAutofill?.extract.bind(certificateAutofill),
    certificationRecommendations,
    evidenceStore,
    certificationImages,
    learning,
    practice,
    planner,
    recovery,
    workflows,
    recommendations,
    resolveAccess: access ? identity => access.resolveIdentity(identity) : undefined,
    profile: employeeProfile,
  }),
  {
    ...(process.env.SERVE_WEB === 'true'
      ? { webRoot: fileURLToPath(new URL('../../web/dist/', import.meta.url)) }
      : {}),
    developmentStore,
    hostedDemo,
    identityConfig: config,
    probeReadiness:
      access && config
        ? () =>
            withRuntimeDatabase(async pool => {
              await pool.request().query('SELECT 1');
            })
        : undefined,
    companyOidcSecret: process.env.ENTRA_WEB_CLIENT_SECRET,
    sharedCompanyAuth: Boolean(process.env.ENTRA_WEB_CLIENT_SECRET),
    ...(config && process.env.SERVE_WEB === 'true' && process.env.PUBLIC_APP_ORIGIN
      ? { companySessionOrigin: process.env.PUBLIC_APP_ORIGIN }
      : {}),
  },
);
// Vercel owns the listener and lifecycle; local/Azure Node hosting keeps its server.
export default app;
if (process.env.VERCEL !== '1') {
  const host = process.env.HOST ?? (process.env.WEBSITE_HOSTNAME ? '0.0.0.0' : '127.0.0.1');
  const server = app.listen(port, host, () => {
    logEvent('info', 'server.started', { host, port });
    // Warm SQL after listening so health probes are not blocked by a slow database resume.
    if (process.env.WEBSITE_HOSTNAME && access) void warmRuntimeDatabase();
  });
  server.on('error', error => {
    process.exitCode = 1;
    logEvent('error', 'server.listener_failed', { errorType: errorType(error) });
  });
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      if (stopping) return;
      stopping = true;
      logEvent('info', 'server.shutdown_started', { signal });
      const drainDeadline = setTimeout(() => {
        logEvent('warn', 'server.shutdown_drain_timed_out', { signal });
        server.closeAllConnections();
      }, 10_000).unref();
      const exitDeadline = setTimeout(() => {
        logEvent('error', 'server.shutdown_timed_out', { signal });
        process.exit(1);
      }, 15_000).unref();
      server.close(error => {
        clearTimeout(drainDeadline);
        if (error)
          logEvent('error', 'server.listener_close_failed', { errorType: errorType(error) });
        closeRuntimeDatabase()
          .then(() => {
            clearTimeout(exitDeadline);
            process.exit(error ? 1 : 0);
          })
          .catch(closeError => {
            clearTimeout(exitDeadline);
            logEvent('error', 'server.shutdown_failed', { errorType: errorType(closeError) });
            process.exit(1);
          });
      });
      server.closeIdleConnections();
    });
  }
}
