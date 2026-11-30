import {
  can,
  canReviewAssigned,
  type LocalAccessState,
  type LocalPerson,
} from './local-access-store.js';
import { templateFeatureAvailable } from './business-policy.js';
import { canUseCertificationRecommendations, effectiveAccess } from './effective-access.js';

// Navigation describes effective authority; it never grants that authority.
// Future workflows remain explicitly unavailable until their services exist.
export function workspaceFor(state: LocalAccessState, person: LocalPerson) {
  const learning = templateFeatureAvailable(person.business, 'learning');
  const requests = templateFeatureAvailable(person.business, 'requests');
  const ownProfile = can(state, person, 'profile.view', true);
  const ownSkills = ownProfile && can(state, person, 'skill.view', true);
  const catalogue =
    can(state, person, 'skill.view') || can(state, person, 'skill.catalogue.manage');
  const administration = can(state, person, 'permissions.manage');
  const available = (permission: string) =>
    can(state, person, permission, true) || can(state, person, permission);
  return {
    businessPolicyRevision: person.business ? state.revision : undefined,
    person: {
      id: person.id,
      displayName: person.displayName,
      employeeCode: person.employeeCode,
      roles: state.roles.filter(role => person.roleIds.includes(role.id)).map(role => role.name),
    },
    capabilities: {
      requestProfileCorrection:
        requests &&
        ownProfile &&
        can(state, person, 'request.view', true) &&
        can(state, person, 'request.create', true),
      requests: requests && (available('request.view') || available('incident.view')),
      learningRecommendations:
        learning &&
        ownProfile &&
        effectiveAccess(state, person, 'learning.recommend', 'DIRECT_REPORTS').allowed,
      businessOperations: can(state, person, 'reports.view'),
      amendments: can(state, person, 'skill.catalogue.propose'),
      approveAmendments: can(state, person, 'request.approve'),
      businessAdministration:
        Boolean(person.business) &&
        ownProfile &&
        can(state, person, 'permissions.manage') &&
        can(state, person, 'users.manage') &&
        can(state, person, 'audit.view'),
      ownProfile,
      ownSkills,
      certifications: ownSkills,
      receivedCertificationRecommendations:
        ownProfile && canUseCertificationRecommendations(state, person, 'view'),
      learning: learning && can(state, person, 'learning.view', true),
      claimSkills:
        ownSkills && can(state, person, 'skill.claim', true) && can(state, person, 'skill.view'),
      reviewSkills: ownProfile && canReviewAssigned(state, person),
      issuerApprovals: ownProfile && person.issuerApprovals === true,
      catalogue,
      administration,
      manageUsers: can(state, person, 'users.manage'),
      viewAudit: can(state, person, 'audit.view'),
      manageCatalogue: can(state, person, 'skill.catalogue.manage'),
    },
    upcoming: [
      {
        id: 'assessment',
        label: 'Team & assessment',
        assigned: available('assessment.view'),
        implemented: false,
      },
      {
        id: 'learning',
        label: 'Learning & development',
        assigned: learning && available('learning.view'),
        implemented: true,
      },
      {
        id: 'requests',
        label: 'Requests & incidents',
        assigned: requests && (available('request.view') || available('incident.view')),
        implemented: true,
      },
      {
        id: 'demand',
        label: 'Projects & demand',
        assigned: available('demand.view') || available('demand.create'),
        implemented: Boolean(person.business?.demandView),
      },
      {
        id: 'matching',
        label: 'Supply & matching',
        assigned: available('matching.view'),
        implemented: Boolean(person.business?.matchingView),
      },
      {
        id: 'reports',
        label: 'Analytics',
        assigned: available('reports.view'),
        implemented: Boolean(person.business?.view),
      },
    ].filter(item => item.assigned),
  };
}
