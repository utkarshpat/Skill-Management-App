import { can, workspaceFor, type LocalAccessState, type LocalPerson } from '../access/index.js';

// Uses the same effective capability calculation as navigation. Labels never grant access.
export function assistantCapabilities(state: LocalAccessState, person: LocalPerson) {
  const workspace = workspaceFor(state, person),
    capabilities = workspace.capabilities;
  const pages: { label: string; url: string; canOpenSkillClaim?: boolean }[] = [
    { label: 'Dashboard', url: '/workspace' },
  ];
  if (capabilities.businessOperations)
    pages.push(
      { label: 'Analytics', url: '/business' },
      { label: 'Domain experience analytics', url: '/business?view=domain-experience' },
    );
  if (capabilities.ownProfile) pages.push({ label: 'My profile', url: '/profile' });
  if (capabilities.ownProfile) pages.push({ label: 'Announcements', url: '/announcements' });
  if (capabilities.ownSkills) pages.push({ label: 'My skills', url: '/my-skills' });
  if (capabilities.ownSkills) pages.push({ label: 'My certifications', url: '/certifications' });
  if (capabilities.requests) pages.push({ label: 'Requests', url: '/requests' });
  if (capabilities.learning) pages.push({ label: 'Learn & Grow', url: '/learning' });
  if (capabilities.reviewSkills || capabilities.issuerApprovals) {
    pages.push({
      label: 'Approvals',
      url: '/skill-reviews',
      canOpenSkillClaim: capabilities.reviewSkills,
    });
  }
  if (capabilities.reviewSkills ? capabilities.certifications : capabilities.issuerApprovals)
    pages.push({ label: 'Certification approvals', url: '/skill-reviews?type=certifications' });
  if (capabilities.catalogue) pages.push({ label: 'Skill catalogue', url: '/skills' });
  if (capabilities.catalogue && (capabilities.amendments || capabilities.approveAmendments))
    pages.push({ label: 'Catalogue amendments', url: '/skills?tab=amendments' });
  if (capabilities.administration) {
    if (capabilities.businessAdministration)
      pages.push({ label: 'People & Access: scoped profiles', url: '/access?view=profiles' });
    pages.push(
      { label: 'Administration dashboard', url: '/access?view=overview' },
      {
        label: can(state, person, 'users.manage')
          ? 'People & Access: templates'
          : 'Access templates',
        url: '/access?view=roles',
      },
    );
    if (can(state, person, 'users.manage'))
      pages.push(
        { label: 'People & Access', url: '/access?view=people' },
        { label: 'Organization', url: '/access?view=organization' },
        { label: 'People & Access: bulk templates', url: '/access?view=assignments' },
      );
    if (can(state, person, 'audit.view'))
      pages.push({ label: 'Activity log', url: '/access?view=audit' });
  }
  const guidance: { action: string; url: string; steps: string[] }[] = [];
  if (capabilities.ownSkills)
    guidance.push({
      action: 'View certification validity and manage credential drafts',
      url: '/certifications',
      steps: [
        'Open Skills and expand a skill’s supporting certificates, or use the renewal summary. Approval status and calendar validity are separate: manager-approved credentials can be expired.',
        'With skill.claim, Add certification uses a mandatory private certificate file (PDF, JPEG/PNG/WebP, DOCX or text; maximum 5 MB), credential details and dates, then Preview & save. Images are compressed. Save draft and Submit for approval are explicit human actions.',
        'View certificate and Download certificate open saved attachments. Approved credentials remain locked; Renew starts a separate editable renewal for the same credential and issuer with extended validity.',
        'Expiry reminders use milestones 14, 10, 7, 5, 3 and 0 days and are evaluated when notifications are read. Background scheduled delivery and email are not implemented.',
      ],
    });
  if (capabilities.ownProfile)
    guidance.push({
      action: 'View own profile',
      url: '/profile',
      steps: ['Open My profile.', 'Review your profile and assigned workspace information.'],
    });
  const canDraftRequest =
      capabilities.requests &&
      can(state, person, 'request.create', true) &&
      can(state, person, 'request.view', true),
    canDraftIncident =
      capabilities.requests &&
      can(state, person, 'incident.create', true) &&
      can(state, person, 'incident.view', true);
  if (capabilities.requests)
    guidance.push({
      action: 'Read requests, incidents, replies and recipient options',
      url: '/requests',
      steps: [
        'Open Requests. My requests shows your submitted records; Assigned to me shows records addressed to you. Search and summary cards filter real records.',
        'Open a record to read its activity. Comment requires the matching create and view permissions. Only the requester can cancel an active record. The current recipient can Start work with assign permission or Resolve an in-progress record with resolve permission. The requester or current recipient can Reassign an active record with assign permission. Each action requires a reviewed note; reassign uses explicit name search and removes the former recipient from access. Approval and evidence uploads remain unavailable. AI can draft replies and resolution notes inside the action form; final confirmation performs the action.',
      ],
    });
  if (canDraftRequest || canDraftIncident)
    guidance.push({
      action: 'Draft and submit a request or report an incident',
      url: '/requests',
      steps: [
        'AI can prepare a request_draft or incident_draft. Preview request draft opens the existing popup in place; do not ask the user to copy/paste.',
        'Choose the category, review the subject and description, search a recipient by name and select their card. Do not invent who is an administrator or promise automatic routing.',
        'Preview & send shows the final details. Only explicit Submit persists the record and notifies its recipient.',
      ],
    });
  if (capabilities.ownSkills)
    guidance.push({
      action: 'View own skill drafts',
      url: '/my-skills',
      steps: [
        'Open My skills.',
        'Review your claim status and manager feedback. Drafts are unverified; approved entries are approved claims.',
      ],
    });
  if (capabilities.claimSkills)
    guidance.push({
      action: 'Add or edit an own skill draft',
      url: '/my-skills',
      steps: [
        'Open My skills and choose Add skill, or edit an existing draft.',
        'Choose a published skill and its proficiency level.',
        'Describe your experience, project contributions and supporting references. An AI draft can prefill the description for you to check.',
        'Check your details and choose Save draft, then select Submit for approval and confirm. Your current reporting manager must have approval permission. Saving alone does not submit or verify the skill.',
      ],
    });
  if (capabilities.reviewSkills)
    guidance.push({
      action: 'Review assigned skill submissions',
      url: '/skill-reviews',
      steps: [
        'Open Approvals to see pending submissions assigned to you from current direct reports.',
        'Review proficiency criteria, experience, projects and evidence.',
        'Choose Approve, Request changes or Reject, enter feedback, and confirm the decision.',
        'You cannot decide your own claim or a claim outside your assignment. Learning quizzes do not verify a claim.',
      ],
    });
  if (capabilities.learning)
    guidance.push({
      action: 'Track personal learning',
      url: '/learning',
      steps: [
        'Open Learn & Grow. Today shows scheduled tasks; Calendar shows dated tasks; Backlog holds missed tasks; Learning paths shows week-wise progress; Goals shows linked skills; Recommendations generates AI suggestions on demand.',
        'With learning.manage, choose New plan, enter your goal, daily available time and one task per line; optionally link a published skill and choose a focus; review before creating. AI planner asks for a goal, daily minutes, cycle length and starting experience; it creates an editable roadmap and accepts refinement feedback. Review & schedule opens the creation wizard with those dates and minutes retained; only explicit Create plan saves it.',
        'Log completion records actual minutes and notes. Reschedule individual tasks explicitly. For an active plan with overdue tasks, Recover plan under Backlog or Learning paths previews all pending dates, daily budget and target date; only Confirm recovery applies the schedule. Completed records and saved practice remain unchanged. Optional AI guidance cannot apply or alter dates. Pause, Resume and Archive are available under Learning paths.',
        'Streaks count consecutive actual completion days in your browser timezone. Learning does not verify a skill. Open a task with Start/Continue: Session saves notes/time drafts, Resources saves your links, Practice creates a task-linked quiz, and History shows submitted scores and explanations. These practice attempts are stored; chat-only quiz cards are unsaved previews.',
      ],
    });
  if (capabilities.learning)
    guidance.push({
      action: 'Respond to manager learning recommendations',
      url: '/learning',
      steps: [
        'Open Learn & Grow → Recommendations → Received. View the reason, skill target and optional learning resource.',
        'With learning.manage, choose Accept & plan to edit your goal, daily time, dates and tasks, then explicitly confirm Accept & create plan. Decline and Ask for discussion send a response without creating a plan.',
        'A recommendation never verifies a skill. Changed access or reporting relationships can make response actions unavailable.',
      ],
    });
  if (capabilities.learningRecommendations)
    guidance.push({
      action: 'Recommend learning to a current direct report',
      url: '/learning',
      steps: [
        'Open Learn & Grow → Recommendations → Sent → Recommend a skill. Skill approvals also has a Recommendations tab.',
        'Search current eligible direct reports, select a published skill and level, explain the reason and optionally include an HTTPS resource or target date. Preview & send notifies the employee.',
        'Only the employee may accept and create their own reviewed plan. AI may help draft a reason or learning tasks; it cannot send, accept, verify or change another person’s learning plan.',
      ],
    });
  if (capabilities.catalogue)
    guidance.push({
      action: 'Browse published skills',
      url: '/skills',
      steps: [
        'Open Skill catalogue.',
        'Search by skill, category or vendor. Filter by Technical or Functional as needed.',
        'Read the proficiency criteria before choosing a level.',
      ],
    });
  if (capabilities.manageCatalogue)
    guidance.push({
      action: 'Create or edit a catalogue skill',
      url: '/skills',
      steps: [
        'Open Skill catalogue and choose New skill, or open an existing skill.',
        'Choose Technical or Functional. Functional skills require a vendor and one claimable skill name. Both use the shared proficiency criteria.',
        'Review publication requirements and Save skill.',
      ],
    });
  if (capabilities.claimSkills)
    guidance.push({
      action: 'Submit or edit domain experience',
      url: '/profile',
      steps: [
        'Open My profile and find Domain experience. Add a work domain, an optional industry, dates and your proposed level, then submit it to your current N+1.',
        'Edit an approved entry or one returned for changes and resubmit. Analytics keeps the last approved version while the update is reviewed.',
        'Use Request a domain or industry for a missing term or a name correction. An authorized catalogue reviewer decides separately from your experience approval.',
      ],
    });
  if (capabilities.businessOperations)
    guidance.push({
      action: 'Find approved work domain or industry experience',
      url: '/business?view=domain-experience',
      steps: [
        'Open Domain experience in Analytics. Choose a scope and add whichever filters you need, including a skill type, vendor or current certificate.',
        'Apply filters and use Ask Genie about domain experience to summarize the authorized results.',
      ],
    });
  if (capabilities.administration) {
    if (capabilities.businessAdministration)
      pages.push({ label: 'People & Access: scoped profiles', url: '/access?view=profiles' });
    guidance.push({
      action: 'Design permission sets',
      url: '/access?view=roles',
      steps: [
        'Open Access templates.',
        'Create or edit a role.',
        'Choose permission categories, grants and scopes.',
        'Review and Save; a role label itself gives no access.',
      ],
    });
    if (can(state, person, 'users.manage'))
      guidance.push(
        {
          action: 'Assign people access',
          url: '/access?view=assignments',
          steps: [
            'Open Role assignments.',
            'Select the person and role checkboxes.',
            'Preview changes and Save assignments.',
            'Use People to amend individual permission overrides.',
          ],
        },
        {
          action: 'Maintain reporting structure',
          url: '/access?view=organization',
          steps: [
            'Open Organization.',
            'Select the person or tree node and Edit.',
            'Choose the actual reporting manager and organizational placement.',
            'Review and Save; reporting levels follow person-to-person relationships.',
          ],
        },
      );
  }
  return {
    pages,
    guidance,
    // Analytics now uses conversational matching. There is no demand form for draft handoff.
    canDraftDemand: false,
    canDraftAmendment: can(state, person, 'skill.catalogue.propose'),
    businessPolicy: person.business
      ? {
          // Personal writes also advance the workspace revision. Only actors who
          // can read other people's data need that broad invalidation boundary.
          ...(capabilities.businessOperations ||
          capabilities.businessAdministration ||
          capabilities.reviewSkills
            ? { revision: state.revision }
            : {}),
          access: person.business,
        }
      : undefined,
    canDraftOwnSkill: capabilities.claimSkills,
    canManageCatalogue: capabilities.manageCatalogue,
    canDraftRequest,
    canDraftIncident,
    personalWorkflowScope: capabilities.requests
      ? 'Personal workflow access includes records you submitted AND records currently addressed to you; OWN is not creator-only. Start and Resolve remain current-recipient-only, with the matching permission and workflow state. Reassign is available to the requester or current recipient with assign permission; cancel is requester-only. For a specific record use its current can* flags.'
      : undefined,
    canManageLearning: capabilities.learning && can(state, person, 'learning.manage', true),
    canManagePeople: capabilities.administration && can(state, person, 'users.manage'),
    canManagePermissions: capabilities.administration,
    learningPractice: capabilities.learning
      ? 'Personal plans, calendar and completion logs are available with learning permissions. Task-linked AI practice quizzes save attempts and explanations in learning. They do not verify skills or complete tasks; chat-only quizzes remain unsaved previews.'
      : undefined,
    pendingWorkflows: workspace.upcoming
      .filter(item => !item.implemented)
      .map(item => ({ label: item.label, implemented: false })),
    assistantWrites: false,
  };
}
