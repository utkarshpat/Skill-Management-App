import { AsyncLocalStorage } from 'node:async_hooks';
import { channel, tracingChannel } from 'node:diagnostics_channel';
import { performance } from 'node:perf_hooks';

type DatabasePhase = 'token' | 'connect' | 'acquire' | 'checkout' | 'operation';
export type TimedProcedure =
  | 'ResolveAccessIdentity'
  | 'ReadActorAccessContext'
  | 'ReadAccessWorkspace'
  | 'ReadAccessRoster'
  | 'SaveRoleAssignments'
  | 'ReadRoleAssignmentSelection'
  | 'AnnouncementWorkspace'
  | 'ReadProfileManager'
  | 'BusinessContext'
  | 'BusinessDashboard'
  | 'BusinessAdministration'
  | 'BusinessWorkflow'
  | 'CheckBusinessReadAccess'
  | 'CapabilityLeadAdministration'
  | 'BusinessAmendmentNotifications';
type Timing = {
  requestId: string;
  databaseCalls: number;
  databaseMs: number;
  databaseWallMs: number;
  databaseInFlight: number;
  databaseStarted: number;
  databaseConnectionRetries: number;
  databasePhysicalConnections: number;
  databasePhases: Record<DatabasePhase, { calls: number; ms: number }>;
  databaseProcedures: ProcedureTiming[];
};
type ProcedureTiming = {
  procedure: TimedProcedure;
  ms: number;
  checkoutMs: number;
  checkoutCalls: number;
};
const context = new AsyncLocalStorage<Timing>();
const procedureContext = new AsyncLocalStorage<ProcedureTiming>();
let observingDriver = false;

function observeDriverCheckout() {
  if (observingDriver) return;
  observingDriver = true;
  const spans = new WeakMap<
    object,
    { timing: Timing; started: number; procedure?: ProcedureTiming }
  >();
  // Observe the driver's public diagnostics. Retain only timings and counts.
  tracingChannel('mssql:pool:acquire').subscribe({
    start(event) {
      const timing = context.getStore();
      if (timing)
        spans.set(event, {
          timing,
          started: performance.now(),
          procedure: procedureContext.getStore(),
        });
    },
    asyncStart(event) {
      const span = spans.get(event);
      if (!span) return;
      spans.delete(event);
      const ms = performance.now() - span.started;
      span.timing.databasePhases.checkout.calls++;
      span.timing.databasePhases.checkout.ms += ms;
      if (span.procedure) {
        span.procedure.checkoutCalls++;
        span.procedure.checkoutMs += ms;
      }
    },
  });
  channel('mssql:connection:create').subscribe(() => {
    const timing = context.getStore();
    if (timing) timing.databasePhysicalConnections++;
  });
}

export function startRequestTiming(requestId = '') {
  observeDriverCheckout();
  const started = performance.now();
  const timing: Timing = {
    requestId,
    databaseCalls: 0,
    databaseMs: 0,
    databaseWallMs: 0,
    databaseInFlight: 0,
    databaseStarted: 0,
    databaseConnectionRetries: 0,
    databasePhysicalConnections: 0,
    databaseProcedures: [],
    databasePhases: {
      token: { calls: 0, ms: 0 },
      connect: { calls: 0, ms: 0 },
      acquire: { calls: 0, ms: 0 },
      checkout: { calls: 0, ms: 0 },
      operation: { calls: 0, ms: 0 },
    },
  };
  return {
    run: <T>(action: () => T): T => context.run(timing, action),
    serverTiming: () => {
      const now = performance.now();
      const database =
        timing.databaseWallMs + (timing.databaseInFlight ? now - timing.databaseStarted : 0);
      return `app;dur=${(now - started).toFixed(2)}, db;dur=${database.toFixed(2)}`;
    },
    result: () => ({
      durationMs: Math.round((performance.now() - started) * 100) / 100,
      databaseCalls: timing.databaseCalls,
      // Concurrent database durations overlap; this is cumulative, not wall time.
      databaseMs: Math.round(timing.databaseMs * 100) / 100,
      databaseWallMs: Math.round(timing.databaseWallMs * 100) / 100,
      databaseConnectionRetries: timing.databaseConnectionRetries,
      databasePhysicalConnections: timing.databasePhysicalConnections,
      // These spans overlap. Checkout can include new connection setup and validation.
      databasePhases: Object.fromEntries(
        Object.entries(timing.databasePhases).map(([phase, span]) => [
          phase,
          { calls: span.calls, ms: Math.round(span.ms * 100) / 100 },
        ]),
      ) as Timing['databasePhases'],
      databaseAuthenticationMs: Math.round(timing.databasePhases.token.ms * 100) / 100,
      ...(timing.databaseProcedures.length
        ? {
            databaseProcedures: timing.databaseProcedures.map(entry => ({
              ...entry,
              checkoutMs: Math.round(entry.checkoutMs * 100) / 100,
            })),
          }
        : {}),
    }),
  };
}
export function currentRequestId() {
  return context.getStore()?.requestId;
}
export async function measureDatabaseProcedure<T>(
  procedure: TimedProcedure,
  action: () => Promise<T>,
): Promise<T> {
  const entries = context.getStore()?.databaseProcedures;
  if (!entries || entries.length >= 12) return action();
  const entry = { procedure, ms: 0, checkoutMs: 0, checkoutCalls: 0 };
  entries.push(entry);
  const started = performance.now();
  try {
    return await procedureContext.run(entry, action);
  } finally {
    entry.ms = Math.round((performance.now() - started) * 100) / 100;
  }
}
// Capture the initiating context when the driver creates a connection, so a
// deferred retry event cannot be attributed to a different concurrent request.
export function databaseRetryListener() {
  const timing = context.getStore();
  return timing
    ? () => {
        timing.databaseConnectionRetries++;
      }
    : undefined;
}
export async function measureDatabasePhase<T>(
  phase: DatabasePhase,
  action: () => Promise<T>,
): Promise<T> {
  const span = context.getStore()?.databasePhases[phase];
  if (!span) return action();
  const started = performance.now();
  span.calls++;
  try {
    return await action();
  } finally {
    span.ms += performance.now() - started;
  }
}
export async function measureDatabase<T>(action: () => Promise<T>): Promise<T> {
  const timing = context.getStore();
  if (!timing) return action();
  const started = performance.now();
  timing.databaseCalls++;
  if (timing.databaseInFlight++ === 0) timing.databaseStarted = started;
  try {
    return await action();
  } finally {
    const finished = performance.now();
    timing.databaseMs += finished - started;
    if (--timing.databaseInFlight === 0) timing.databaseWallMs += finished - timing.databaseStarted;
  }
}
