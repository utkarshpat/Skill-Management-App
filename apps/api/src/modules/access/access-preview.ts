import { createHash } from 'node:crypto';
import { AccessError, LocalAccessStore, type LocalAccessState } from './local-access-store.js';
import { effectiveAccessSummary, resolvedDirectReportManagers } from './effective-access.js';

// A revision-bound review receipt, never an authorization token. Save rechecks
// validation/authority and SQL checks revision again inside its transaction.
export async function previewAccessChange(
  state: LocalAccessState,
  actorId: string,
  input: unknown,
) {
  if (!input || typeof input !== 'object') throw new AccessError(400, 'Invalid access change.');
  const { previewReceipt: _receipt, ...body } = input as Record<string, unknown>;
  const candidate = await LocalAccessStore.fromState(state).save(actorId, body);
  const event = candidate.revision > state.revision ? candidate.audit.at(-1) : undefined;
  const previousPeople = new Map(state.people.map(person => [person.id, person]));
  const previousManagers = resolvedDirectReportManagers(state);
  const nextManagers = resolvedDirectReportManagers(candidate);
  const batchTargets =
    body.kind === 'roleAssignments'
      ? new Set(
          candidate.audit
            .filter(event => event.revision > state.revision)
            .map(event => event.targetId),
        )
      : undefined;
  const affected = candidate.people.filter(person =>
    batchTargets
      ? batchTargets.has(person.id)
      : body.kind === 'person'
        ? person.id === event?.targetId ||
          person.hasDirectReports !== previousPeople.get(person.id)?.hasDirectReports
        : event !== undefined && person.roleIds.includes(event.targetId),
  );
  const receipt = createHash('sha256')
    .update(
      JSON.stringify({
        actorId,
        body,
        revision: state.revision,
        roles: state.roles,
        people: state.people,
        reporting: state.reporting,
      }),
    )
    .digest('hex');
  const beforeContext = { ...state, reporting: undefined };
  const afterContext = { ...candidate, reporting: undefined };
  const impacts = affected.map(person => {
    const before = previousPeople.get(person.id);
    const oldDecisions = before
      ? effectiveAccessSummary(beforeContext, {
          ...before,
          hasDirectReports: previousManagers.has(before.id),
        }).decisions
      : [];
    const after = effectiveAccessSummary(afterContext, {
      ...person,
      hasDirectReports: nextManagers.has(person.id),
    });
    return {
      personId: person.id,
      displayName: person.displayName,
      employeeCode: person.employeeCode,
      ...(batchTargets && { beforeRoleIds: before?.roleIds ?? [], afterRoleIds: person.roleIds }),
      changes: after.decisions.filter(next => {
        const old = oldDecisions.find(
          item =>
            item.action === next.action && item.resolvedScope.kind === next.resolvedScope.kind,
        );
        return (
          !old ||
          old.allowed !== next.allowed ||
          old.reasonCode !== next.reasonCode ||
          JSON.stringify(old.sources) !== JSON.stringify(next.sources)
        );
      }),
      unsupportedAssignments: after.unsupportedAssignments,
    };
  });
  return {
    receipt,
    revision: state.revision,
    targetId: body.id ?? null,
    kind: body.kind,
    before: event?.before ?? null,
    after: event?.after ?? null,
    ...(batchTargets && { roles: state.roles.map(({ id, name }) => ({ id, name })) }),
    impacts,
  };
}
export async function recheckAccessChange(
  state: LocalAccessState,
  actorId: string,
  input: unknown,
) {
  const preview = await previewAccessChange(state, actorId, input);
  if ((input as Record<string, unknown>).previewReceipt !== preview.receipt)
    throw new AccessError(
      409,
      'Preview this exact change against the current configuration before saving.',
    );
  return preview;
}
