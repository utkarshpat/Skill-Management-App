import { AccessAudit } from './AccessAudit';
import type { Decision } from './EffectiveAccess';
import type { Employment } from './EmploymentDetails';
import { SidebarNavigation } from './SidebarNavigation';
import { builtInTemplateCount, TemplateCards } from './TemplateCards';
import type { FeatureTemplate } from './business/BusinessAdministration';
import { TemplatePermissionBundles } from './TemplatePermissionBundles';
import './template-cards.css';
import { Workspace, type WorkspaceState } from './Workspace';
import { personalNavigationItems, personalPageTitle } from './WorkspaceNavigation';
import { readOrganizationSummary, type OrganizationSummary } from './organization-summary';
import { FormDialog } from './FormDialog';
import { NavigationDrawer } from './NavigationDrawer';
import { Sidebar } from './Sidebar';
import { NavbarAccount } from './NavbarAccount';
import { RoleAssignments } from './RoleAssignments';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { Link, Navigate, useSearchParams, useNavigate } from 'react-router';
import { authenticatedFetch, isDemoSession } from './auth';
import { readApiResponse } from './api-response';
import './access-navigation.css';
import {
  LayoutDashboard,
  Users,
  ShieldCheck,
  History,
  ArrowUpRight,
  Plus,
  BookOpen,
  FolderTree,
  Search,
  Menu,
} from 'lucide-react';

// Keep optional administration screens out of personal dashboard startup.
// Each boundary leaves the navigation and surrounding workspace visible.
const BusinessAdministration = lazy(() =>
  import('./business/BusinessAdministration').then(module => ({
    default: module.BusinessAdministration,
  })),
);
const Announcements = lazy(() =>
  import('./Announcements').then(module => ({ default: module.Announcements })),
);
const OrganizationSetup = lazy(() =>
  import('./OrganizationSetup').then(module => ({ default: module.OrganizationSetup })),
);
const PeopleAccessWorkspace = lazy(() =>
  import('./PeopleAccessWorkspace').then(module => ({ default: module.PeopleAccessWorkspace })),
);
interface Assignment {
  permission: string;
  scope: 'OWN' | 'ORGANIZATION';
  effect: 'ALLOW' | 'DENY';
  validUntil?: string;
  reason?: string;
}
interface Role {
  id: string;
  name: string;
  permissions: Assignment[];
}
interface Person extends Employment {
  id: string;
  displayName: string;
  employeeCode: string;
  active: boolean;
  roleIds: string[];
  overrides: Assignment[];
}
interface Preset {
  key: string;
  name: string;
  description: string;
  permissions: Assignment[];
  pending: { permission: string; scope: string }[];
  assignmentMode?: 'RESPONSIBILITY';
}
interface State {
  presets: Preset[];
  revision: number;
  storage?: string;
  currentPerson?: Person;
  authentication?: string;
  roles: Role[];
  people: Person[];
  catalogue: {
    code: string;
    label: string;
    implemented?: boolean;
    scopes?: ('OWN' | 'ORGANIZATION')[];
  }[];
  canManageUsers: boolean;
  canViewSkills?: boolean;
  canViewAudit?: boolean;
  audit: {
    actorId: string;
    action: string;
    targetId: string;
    at: string;
    revision: number;
    after?: { name?: string };
  }[];
}
const emptyRole = (): Role => ({ id: '', name: '', permissions: [] });
type View =
  | 'overview'
  | 'roles'
  | 'people'
  | 'audit'
  | 'organization'
  | 'assignments'
  | 'skills'
  | 'profiles';
const currentView = (params: URLSearchParams): View => {
  const view = params.get('view');
  return view &&
    [
      'overview',
      'roles',
      'people',
      'audit',
      'organization',
      'assignments',
      'skills',
      'profiles',
    ].includes(view)
    ? (view as View)
    : 'people';
};
export function AccessAdmin({
  personalPath,
  personalCapabilities,
  workspaceContext,
}: {
  personalPath?: string;
  personalCapabilities?: WorkspaceState['capabilities'];
  workspaceContext?: WorkspaceState;
}) {
  const navigate = useNavigate();
  const personalTitle = personalPageTitle(personalPath, personalCapabilities);
  const [params, setParams] = useSearchParams();
  const tab = currentView(params);
  const compactPeople = !personalTitle && tab === 'people';
  const summaryRead =
    !personalTitle &&
    (['people', 'profiles', 'audit', 'organization'].includes(tab) ||
      (tab === 'assignments' && !isDemoSession()));
  const linkedPerson = params.get('person');
  const initialPersonId =
    linkedPerson && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(linkedPerson)
      ? linkedPerson.toLowerCase()
      : undefined;
  const [state, setState] = useState<State>();
  const [canPublishAnnouncements, setCanPublishAnnouncements] = useState(false);
  const [summaryState, setSummaryState] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [role, setRole] = useState<Role>(emptyRole);
  const [editor, setEditor] = useState<'role' | FeatureTemplate>(),
    [editorRevision, setEditorRevision] = useState(0);
  const [originalRole, setOriginalRole] = useState<Role>();
  const [needsTemplateRefresh, setNeedsTemplateRefresh] = useState(false);
  const canPreviewTemplate = Boolean(role.name.trim() && (role.id || role.permissions.length));
  const [search, setSearch] = useState('');
  const [navigationOpen, setNavigationOpen] = useState(false);
  useEffect(() => {
    setNavigationOpen(false);
    setEditor(undefined);
  }, [personalPath]);
  const [pageActions, setPageActions] = useState<HTMLDivElement | null>(null);
  const [peopleImportVersion, setPeopleImportVersion] = useState(0);
  const [organization, setOrganization] = useState<OrganizationSummary>();
  const [organizationError, setOrganizationError] = useState('');
  const [organizationAttempt, setOrganizationAttempt] = useState(0);
  const [organizationLoading, setOrganizationLoading] = useState(false);
  const [assignmentSelection, setAssignmentSelection] = useState<{
    revision?: number;
    changes: Record<string, string[]>;
  }>({ changes: {} });
  const assignmentDraft = assignmentSelection.changes;
  function setAssignmentDraft(update: SetStateAction<Record<string, string[]>>) {
    setAssignmentSelection(previous => {
      const changes = typeof update === 'function' ? update(previous.changes) : update;
      return {
        changes,
        revision: Object.keys(changes).length ? (previous.revision ?? state?.revision) : undefined,
      };
    });
  }
  const membership = useMemo(() => {
    const nodes = new Map(organization?.nodes.map(node => [node.id, node.parentId]));
    return Object.fromEntries(
      (organization?.assignments ?? []).map(edge => [
        edge.personId,
        edge.departmentId ?? nodes.get(edge.teamId ?? '') ?? undefined,
      ]),
    );
  }, [organization]);
  const [department, setDepartment] = useState('');
  const needsOrganizationSummary =
    !personalTitle && (tab === 'overview' || (tab === 'assignments' && isDemoSession()));
  useEffect(() => {
    if (!needsOrganizationSummary || !state?.canManageUsers || isDemoSession()) {
      setOrganization(undefined);
      setOrganizationError('');
      setOrganizationLoading(false);
      return;
    }
    const controller = new AbortController();
    setOrganization(undefined);
    setOrganizationError('');
    setOrganizationLoading(true);
    authenticatedFetch('/api/access/organization', { signal: controller.signal })
      .then(readOrganizationSummary)
      .then(value => {
        if (!controller.signal.aborted) setOrganization(value);
      })
      .catch(reason => {
        if (!controller.signal.aborted)
          setOrganizationError(
            reason instanceof Error
              ? reason.message
              : 'Organization details could not be loaded. Try again.',
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setOrganizationLoading(false);
      });
    return () => controller.abort();
  }, [needsOrganizationSummary, state?.revision, state?.canManageUsers, organizationAttempt]);
  const [bulkReview, setBulkReview] = useState<{
    body: { kind: string; revision: number; changes: { id: string; roleIds: string[] }[] };
    receipt: string;
    people: {
      id: string;
      name: string;
      employeeCode: string;
      before: string;
      after: string;
      changes: Decision[];
      unsupportedAssignments: { permission: string; scope: string }[];
    }[];
  }>();
  const [uncertainSave, setUncertainSave] = useState(false);
  const [recoveryDismissed, setRecoveryDismissed] = useState(false);
  const showBulkReview = tab === 'assignments' && state?.canManageUsers && !recoveryDismissed;
  const receiptActor = workspaceContext?.person.id ?? state?.currentPerson?.id;
  const receiptKey = receiptActor && `assignment-recovery:${receiptActor}`;
  const receiptOwner = useRef(receiptActor);
  useEffect(() => {
    if (receiptOwner.current && receiptOwner.current !== receiptActor) {
      setBulkReview(undefined);
      setUncertainSave(false);
      setRecoveryDismissed(false);
      setAssignmentDraft({});
    }
    receiptOwner.current = receiptActor;
    if (tab !== 'assignments' || !state?.canManageUsers || !receiptKey || isDemoSession()) return;
    try {
      const pending = sessionStorage.getItem(receiptKey);
      if (!pending) return;
      const { body, receipt } = JSON.parse(pending) as Pick<
        NonNullable<typeof bulkReview>,
        'body' | 'receipt'
      >;
      if (
        body.kind !== 'roleAssignments' ||
        !Number.isSafeInteger(body.revision) ||
        !Array.isArray(body.changes) ||
        !body.changes.length ||
        typeof receipt !== 'string'
      )
        return;
      setBulkReview(previous => previous ?? { body, receipt, people: [] });
      setUncertainSave(true);
    } catch {
      // Storage can be unavailable in restricted browser sessions.
    }
  }, [tab, state?.canManageUsers, receiptKey, receiptActor]);
  const [review, setReview] = useState<{
    body: Record<string, unknown>;
    receipt: string;
    before?: Employment;
    after?: Employment;
    impacts: {
      personId: string;
      displayName: string;
      changes: Decision[];
      unsupportedAssignments: unknown[];
    }[];
  }>();
  useEffect(() => {
    if (tab !== 'roles') {
      setEditor(undefined);
      setReview(undefined);
    }
    if (tab !== 'assignments') setBulkReview(undefined);
  }, [tab]);
  const [busy, setBusy] = useState(false);
  function setTab(view: View) {
    if (personalPath) {
      navigate('/access?view=' + view);
      return;
    }
    setParams(current => {
      const next = new URLSearchParams(current);
      next.set('view', view);
      return next;
    });
  }
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [tab, personalPath]);
  const endpoint = isDemoSession() ? '/api/dev-access' : '/api/access';
  const accessReadUrl =
    endpoint +
    (summaryRead
      ? '?summary=1'
      : !isDemoSession() && ['overview', 'roles', 'assignments'].includes(tab)
        ? '?roster=1'
        : '');
  const accessRead = useRef<{ url: string; signal: AbortSignal }>(undefined);
  function createTemplate() {
    setSearch('');
    setNotice('');
    setError('');
    setEditor('role');
    setEditorRevision(state?.revision ?? 0);
    setOriginalRole(undefined);
    setNeedsTemplateRefresh(false);
    setRole(emptyRole());
  }
  async function load() {
    const current = accessRead.current;
    if (!current || current.url !== accessReadUrl || current.signal.aborted) return;
    try {
      const response = await authenticatedFetch(current.url, {
        signal: current.signal,
        cache: 'no-store',
      });
      if (!response.ok)
        throw new Error(
          response.status === 403
            ? 'Your ID does not have permission to administer access.'
            : response.status === 401
              ? 'Sign in with an assigned administrator ID.'
              : response.status === 409
                ? 'Access changed while loading. Reload current configuration.'
                : 'Local access administration is unavailable.',
        );
      const data: State = await response.json();
      if (current.signal.aborted) return;
      setSummaryState(summaryRead);
      setState(data);
      window.dispatchEvent(new Event('workspace-access-updated'));
      return data;
    } catch (error) {
      if (!current.signal.aborted) throw error;
    }
  }
  useEffect(() => {
    if (personalTitle) return;
    const controller = new AbortController();
    setError('');
    accessRead.current = { url: accessReadUrl, signal: controller.signal };
    authenticatedFetch(accessReadUrl, { signal: controller.signal })
      .then(async response => {
        if (!response.ok)
          throw new Error(
            response.status === 403
              ? 'Your ID does not have permission to administer access.'
              : response.status === 401
                ? 'Sign in with your assigned Microsoft administrator account.'
                : response.status === 409
                  ? 'Access changed while loading. Reload current configuration.'
                  : 'Access administration is unavailable. Reload current configuration.',
          );
        const data: State = await response.json();
        if (!controller.signal.aborted) {
          setSummaryState(summaryRead);
          setState(data);
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => {
      controller.abort();
      accessRead.current = undefined;
    };
  }, [accessReadUrl, summaryRead, Boolean(personalTitle)]);
  async function saveTemplate() {
    if (!state || busy || !canPreviewTemplate) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      let revision = editorRevision;
      if (needsTemplateRefresh) {
        const fresh = await load();
        if (!fresh) return;
        if (originalRole) {
          const current = fresh.roles.find(item => item.id === originalRole.id);
          if (!current || JSON.stringify(current) !== JSON.stringify(originalRole)) {
            setError(
              'This template changed. Close this editor and open the current template before applying your changes.',
            );
            return;
          }
        }
        revision = fresh.revision;
        setEditorRevision(revision);
        setNeedsTemplateRefresh(false);
      }
      const body = { ...role, id: role.id || undefined, kind: 'role', revision };
      const response = await authenticatedFetch(endpoint + '/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (response.status === 409) setNeedsTemplateRefresh(true);
      const result = await readApiResponse<Omit<NonNullable<typeof review>, 'body'>>(
        response,
        'Preview could not be loaded.',
      );
      setReview({
        body,
        receipt: result.receipt,
        before: result.before,
        after: result.after,
        impacts: result.impacts,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preview could not be loaded.');
    } finally {
      setBusy(false);
    }
  }
  async function confirmSave() {
    if (!review || busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await authenticatedFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...review.body, previewReceipt: review.receipt }),
      });
      if (response.status === 409) setNeedsTemplateRefresh(true);
      await readApiResponse(response, 'Save failed.');
      setReview(undefined);
      setEditor(undefined);
      setNotice('Saved and audited.');
      try {
        if (await load()) setNotice('Saved and audited. Effective access has been refreshed.');
      } catch {
        setError('The template was saved. Reload current configuration to refresh the list.');
      }
    } catch (err) {
      setReview(undefined);
      setError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setBusy(false);
    }
  }
  async function previewAssignments() {
    if (!state || busy || uncertainSave) return;
    if (assignmentSelection.revision !== state.revision) {
      setError(
        'Access changed. Discard selections and select roles again using the current roster.',
      );
      return;
    }
    const changes = Object.entries(assignmentDraft).map(([id, roleIds]) => ({ id, roleIds }));
    if (!changes.length) return;
    if (changes.length > 1000) {
      setError('Select at most 1000 people per assignment change.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    const body = { kind: 'roleAssignments', revision: state.revision, changes };
    try {
      const response = await authenticatedFetch(endpoint + '/assignments/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const preview = await readApiResponse<{
        receipt: string;
        roles: { id: string; name: string }[];
        impacts: {
          personId: string;
          displayName: string;
          employeeCode: string;
          beforeRoleIds: string[];
          afterRoleIds: string[];
          changes: Decision[];
          unsupportedAssignments: { permission: string; scope: string }[];
        }[];
      }>(response, 'Preview failed.');
      const names = new Map(preview.roles.map(role => [role.id, role.name]));
      const describe = (ids: string[]) =>
        ids.map(id => names.get(id) ?? id).join(', ') || 'No templates';
      const people = preview.impacts.map(person => ({
        id: person.personId,
        name: person.displayName,
        employeeCode: person.employeeCode,
        before: describe(person.beforeRoleIds),
        after: describe(person.afterRoleIds),
        changes: person.changes,
        unsupportedAssignments: person.unsupportedAssignments,
      }));
      setUncertainSave(false);
      setRecoveryDismissed(false);
      setBulkReview({ body, receipt: preview.receipt, people });
    } catch (err) {
      await load().catch(() => {});
      setError(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setBusy(false);
    }
  }
  async function saveAssignments() {
    if (!bulkReview || busy) return;
    if (receiptKey && !isDemoSession()) {
      try {
        sessionStorage.setItem(
          receiptKey,
          JSON.stringify({ body: bulkReview.body, receipt: bulkReview.receipt }),
        );
      } catch {
        // The open preview still supports recovery without browser storage.
      }
    }
    const clearReceipt = () => {
      if (receiptKey) {
        try {
          sessionStorage.removeItem(receiptKey);
        } catch {
          /* Restricted browser storage. */
        }
      }
    };
    setBusy(true);
    setError('');
    let mayHaveCommitted = true;
    const reconcile = async () => {
      const response = await authenticatedFetch(
        endpoint + '/assignments/receipt?receipt=' + encodeURIComponent(bulkReview.receipt),
      );
      const status = await readApiResponse<{ committed: boolean; savedCount?: number }>(
        response,
        'Assignment status is unavailable.',
      );
      if (status.committed && !Number.isInteger(status.savedCount))
        throw Error('The saved assignment count could not be confirmed.');
      return status.committed ? status.savedCount : undefined;
    };
    const finish = async (savedCount: number) => {
      clearReceipt();
      setAssignmentDraft({});
      setNotice('Saved ' + savedCount + ' people.');
      setBulkReview(undefined);
      setUncertainSave(false);
      try {
        await load();
      } catch {
        setError('Assignments were saved. Reload current configuration.');
      }
    };
    try {
      if (uncertainSave) {
        const count = await reconcile();
        if (count !== undefined) {
          await finish(count);
          return;
        }
      }
      const response = await authenticatedFetch(endpoint + '/assignments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...bulkReview.body, previewReceipt: bulkReview.receipt }),
      });
      mayHaveCommitted = response.ok || response.status === 408 || response.status >= 500;
      const result = await readApiResponse<{ savedCount?: number }>(
        response,
        'Assignments could not be saved.',
      );
      await finish(result.savedCount ?? bulkReview.body.changes.length);
    } catch (err) {
      if ((mayHaveCommitted || uncertainSave) && !isDemoSession()) {
        const outcome = await reconcile().then(
          count => ({ count }),
          () => undefined,
        );
        if (outcome?.count !== undefined) await finish(outcome.count);
        else if (mayHaveCommitted || !outcome) {
          setUncertainSave(true);
          setError(
            'The save result is unconfirmed. Check its status before making another change.',
          );
        }
        if (outcome?.count !== undefined || mayHaveCommitted || !outcome) return;
      }
      setBulkReview(undefined);
      setUncertainSave(false);
      clearReceipt();
      await load().catch(() => {});
      setError(err instanceof Error ? err.message : 'Assignments could not be saved.');
    } finally {
      setBusy(false);
    }
  }
  const currentPerson = state?.currentPerson ?? workspaceContext?.person;
  const name = currentPerson?.displayName ?? 'Workspace administrator';
  const greetingName = currentPerson ? name.trim().split(/\s+/)[0] || 'there' : 'there';
  const readyState = !personalTitle && state && (summaryRead || !summaryState) ? state : undefined;
  const adminNavigationState = personalTitle ? undefined : state;
  const canManageUsers =
    adminNavigationState?.canManageUsers ?? personalCapabilities?.manageUsers ?? false;
  const canViewAudit =
    adminNavigationState?.canViewAudit ?? personalCapabilities?.viewAudit ?? false;
  const canViewSkills =
    adminNavigationState?.canViewSkills ??
    Boolean(personalCapabilities?.catalogue || personalCapabilities?.manageCatalogue);
  const scopedAccess = Boolean(workspaceContext?.capabilities.businessAdministration);
  const unavailableView =
    readyState &&
    ((tab === 'people' && !canManageUsers) ||
      (tab === 'profiles' && !scopedAccess) ||
      (tab === 'audit' && !canViewAudit));
  const sections = [
    { id: 'overview', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'organization', label: 'Organization', icon: FolderTree },
    { id: 'skills', label: 'Skill catalogue', icon: BookOpen },
    { id: 'people', label: 'People & Access', icon: Users },
    { id: 'audit', label: 'Activity log', icon: History },
  ] as const;
  const sidebarContent = (onNavigate: () => void) => (
    <SidebarNavigation
      actorId={workspaceContext?.person.id ?? state?.currentPerson?.id}
      label="Administration sections"
      onNavigate={onNavigate}
      items={[
        ...sections
          .filter(
            section =>
              section.id === 'overview' ||
              section.id === 'people' ||
              (section.id === 'skills'
                ? canViewSkills
                : section.id === 'audit'
                  ? canViewAudit
                  : canManageUsers),
          )
          .map(({ id, label, icon }) => ({
            id: id === 'overview' ? 'dashboard' : id,
            label: id === 'people' && !canManageUsers ? 'Access management' : label,
            icon,
            active: personalTitle
              ? id === 'skills' && personalPath === '/skills'
              : tab === id ||
                (id === 'people' && ['roles', 'assignments', 'profiles'].includes(tab)),
            onSelect: () => {
              if (id === 'skills') {
                navigate('/skills');
                return;
              }
              setTab(id === 'people' && !canManageUsers ? 'roles' : id);
              setEditor(undefined);
              setSearch('');
              setNotice('');
            },
          })),
        ...personalNavigationItems(
          personalCapabilities && { ...personalCapabilities, canPublishAnnouncements },
          personalPath,
        ),
      ]}
    />
  );

  if (!personalTitle && tab === 'skills') {
    const next = new URLSearchParams(params);
    next.delete('view');
    return <Navigate replace to={'/skills' + (next.size ? '?' + next : '')} />;
  }

  return (
    <div className="admin-shell">
      <a className="skip-link" href="#access-main">
        Skip to content
      </a>
      <Sidebar brandHref="/access?view=overview" collapsible>
        {sidebarContent}
      </Sidebar>
      {navigationOpen && (
        <NavigationDrawer onClose={() => setNavigationOpen(false)}>
          {close => (
            <Sidebar brandHref="/access?view=overview" onNavigate={close}>
              {sidebarContent}
            </Sidebar>
          )}
        </NavigationDrawer>
      )}
      <div className="admin-content">
        <header className="admin-topbar">
          <button
            className="navigation-toggle secondary-button"
            aria-label="Open navigation"
            aria-expanded={navigationOpen}
            aria-controls="workspace-navigation"
            onClick={() => setNavigationOpen(true)}
          >
            <Menu size={20} />
          </button>
          <div className="page-location navbar-context">
            <div className="navbar-greeting">
              <span className="greeting-hello">Hello,</span>
              <strong className="greeting-name" title={name}>
                {greetingName}
              </strong>
            </div>
            <h1>
              {personalTitle ??
                (['people', 'roles', 'assignments', 'profiles'].includes(tab)
                  ? 'People & Access'
                  : sections.find(section => section.id === tab)?.label)}
            </h1>
          </div>
          <div className="page-actions" role="group" aria-label="Page actions" ref={setPageActions}>
            {readyState?.canManageUsers && readyState.canViewAudit && tab === 'people' && (
              <ExcelBulkActions
                kind="employees"
                showImport
                onImported={() => {
                  setPeopleImportVersion(version => version + 1);
                  void load().catch(err => setError(err.message));
                }}
              />
            )}
            {readyState && tab === 'roles' && (
              <button className="secondary-button" disabled={busy} onClick={createTemplate}>
                <Plus size={16} aria-hidden="true" />
                Create template
              </button>
            )}
            {readyState && canViewAudit && tab === 'audit' && (
              <label className="list-search">
                <Search size={16} aria-hidden="true" />
                <input
                  aria-label="Search activity"
                  placeholder="Search activity…"
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                />
              </label>
            )}
          </div>
          <NavbarAccount
            name={name}
            workspaceLink={{ href: '/workspace', label: 'Personal workspace' }}
          />
        </header>
        <main id="access-main" className="access-main" tabIndex={-1}>
          {(personalPath !== '/announcements' || personalCapabilities?.ownProfile) && (
            <Suspense fallback={null}>
              <Announcements
                actionsContainer={pageActions}
                page={personalPath === '/announcements'}
                onPublishAccess={setCanPublishAnnouncements}
              />
            </Suspense>
          )}
          {!personalTitle && ['people', 'roles', 'assignments', 'profiles'].includes(tab) && (
            <>
              <nav className="access-section-tabs" aria-label="People and access sections">
                {[
                  ...(state?.canManageUsers ? [['people', 'People']] : []),
                  ...(scopedAccess ? [['profiles', 'Projects & scoped access']] : []),
                  ['roles', 'Templates'],
                ].map(([id, label]) => (
                  <button
                    type="button"
                    key={id}
                    aria-current={tab === id ? 'page' : undefined}
                    onClick={() => {
                      setTab(id as View);
                      setEditor(undefined);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </nav>
              {tab === 'profiles' && scopedAccess && (
                <Suspense fallback={<div role="status">Opening scoped access…</div>}>
                  <BusinessAdministration
                    onSaved={() => {
                      void load().catch(err => setError(err.message));
                    }}
                  />
                </Suspense>
              )}
            </>
          )}
          {!personalTitle && error && (
            <div className="access-message" role="alert">
              {error}
              <button
                className="secondary-button"
                onClick={() => {
                  setError('');
                  load().catch(err => setError(err.message));
                }}
              >
                Reload current configuration
              </button>
            </div>
          )}
          {needsOrganizationSummary && organizationLoading && (
            <p role="status">Loading organization details…</p>
          )}
          {needsOrganizationSummary && organizationError && (
            <div className="access-message" role="alert">
              {organizationError}
              <button
                className="secondary-button"
                onClick={() => setOrganizationAttempt(value => value + 1)}
              >
                Retry organization details
              </button>
            </div>
          )}
          {!personalTitle && notice && (
            <p className="access-message" role="status">
              {notice}
            </p>
          )}
          {personalTitle && (
            <Workspace
              embedded
              actionsContainer={pageActions}
              initialWorkspace={workspaceContext}
            />
          )}
          {!personalTitle && !readyState && !error && (
            <div className="admin-loading" role="status">
              Loading your administration workspace…
            </div>
          )}
          {unavailableView && (
            <section className="profile-panel">
              <h2>Access is not assigned</h2>
              <p>Your current permissions do not include this page.</p>
              <Link className="secondary-button" to="/workspace">
                Return to your workspace
              </Link>
            </section>
          )}
          {readyState && state && (
            <>
              {!personalTitle && tab === 'overview' && (
                <>
                  <div className="admin-metrics">
                    {[
                      {
                        label: 'People',
                        value: state.people.length,
                        detail: state.people.filter(person => person.active).length + ' active',
                        icon: Users,
                        target: 'people',
                      },
                      {
                        label: 'Templates',
                        value: state.roles.length + builtInTemplateCount,
                        detail: 'Manage permissions',
                        icon: ShieldCheck,
                        target: 'roles',
                      },
                      {
                        label: 'Accounts/Clients',
                        value: organization
                          ? organization.nodes.filter(
                              node => node.kind === 'DEPARTMENT' && node.active,
                            ).length
                          : '…',
                        detail: 'View organization',
                        icon: FolderTree,
                        target: 'organization',
                      },
                    ].map(({ label, value, detail, icon: Icon, target }) => (
                      <button
                        className="metric-card"
                        key={label}
                        onClick={() => setTab(target as typeof tab)}
                      >
                        <span className="metric-label">
                          {label}
                          <Icon size={19} aria-hidden="true" />
                        </span>
                        <strong>{value}</strong>
                        <span className="metric-detail">
                          {detail}
                          <ArrowUpRight size={16} aria-hidden="true" />
                        </span>
                      </button>
                    ))}
                  </div>
                  {state.canViewAudit && (
                    <section className="profile-panel overview-activity">
                      <div className="panel-title">
                        <h2>Recent activity</h2>
                        <button className="admin-text-button" onClick={() => setTab('audit')}>
                          View all <ArrowUpRight size={16} />
                        </button>
                      </div>
                      <AccessAudit
                        key={state.revision}
                        endpoint={endpoint}
                        recent
                        revision={state.revision}
                      />
                    </section>
                  )}
                </>
              )}

              {!personalTitle && tab === 'organization' && (
                <Suspense fallback={<div role="status">Opening organization…</div>}>
                  <OrganizationSetup
                    endpoint={endpoint + '/organization'}
                    actionsContainer={pageActions}
                    onChanged={() => {
                      load().catch(err => setError(err.message));
                    }}
                    onEditPerson={id => {
                      const next = new URLSearchParams({ view: 'people', person: id });
                      navigate('/access?' + next.toString());
                    }}
                    onAssignDepartment={id => {
                      setDepartment(id);
                      setTab('assignments');
                    }}
                    roleNames={Object.fromEntries(
                      state.people.map(item => [
                        item.id,
                        state.roles
                          .filter(role => item.roleIds.includes(role.id))
                          .map(role => role.name),
                      ]),
                    )}
                  />
                </Suspense>
              )}
              {!personalTitle && tab === 'roles' && (
                <TemplateCards
                  roles={state.roles}
                  people={state.people}
                  catalogue={state.catalogue}
                  busy={busy}
                  canManagePeople={state.canManageUsers}
                  canManageScoped={Boolean(workspaceContext?.capabilities.businessAdministration)}
                  onAssignPerson={() => setTab('people')}
                  onScopedAssignments={() => navigate('/access?view=profiles')}
                  onEditModules={template => setEditor(editor === template ? undefined : template)}
                  featureEditor={editor === 'role' ? undefined : editor}
                  onAssignments={() => setTab('assignments')}
                  onEdit={item => {
                    setRole(structuredClone(item));
                    setOriginalRole(item);
                    setNeedsTemplateRefresh(false);
                    setEditor('role');
                    setEditorRevision(state.revision);
                    setError('');
                  }}
                />
              )}
              {!personalTitle && tab === 'roles' && scopedAccess && editor && editor !== 'role' && (
                <Suspense fallback={<p role="status">Opening template settings…</p>}>
                  <BusinessAdministration
                    key={editor}
                    featureTemplate={editor}
                    onSaved={() => {
                      void load().catch(err => setError(err.message));
                    }}
                  />
                </Suspense>
              )}
              {compactPeople && (
                <>
                  {state.canManageUsers && (
                    <Suspense fallback={<p role="status">Opening people search…</p>}>
                      <PeopleAccessWorkspace
                        key={`${initialPersonId ?? 'search'}:${peopleImportVersion}`}
                        initialPersonId={initialPersonId}
                        endpoint={endpoint}
                        catalogue={state.catalogue}
                        canViewAudit={state.canViewAudit}
                        canManageScoped={Boolean(
                          workspaceContext?.capabilities.businessAdministration,
                        )}
                        onChanged={() => {
                          void load().catch(err => setError(err.message));
                        }}
                      />
                    </Suspense>
                  )}
                </>
              )}
              {bulkReview && showBulkReview && (
                <FormDialog
                  title="Preview template assignments"
                  message={error && <p role="alert">{error}</p>}
                  busy={busy}
                  onClose={() => {
                    if (uncertainSave) setRecoveryDismissed(true);
                    else setBulkReview(undefined);
                  }}
                  footer={
                    <>
                      <button
                        className="secondary-button"
                        disabled={busy || uncertainSave}
                        onClick={() => setBulkReview(undefined)}
                      >
                        Back to edit
                      </button>
                      {uncertainSave && (
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={busy}
                          onClick={() => setRecoveryDismissed(true)}
                        >
                          Check later
                        </button>
                      )}
                      <button
                        className="microsoft-button"
                        disabled={
                          busy ||
                          (!uncertainSave &&
                            (!bulkReview.people.length ||
                              state.revision !== bulkReview.body.revision))
                        }
                        onClick={() => void saveAssignments()}
                      >
                        {uncertainSave ? 'Retry or check save status' : 'Confirm assignments'}
                      </button>
                    </>
                  }
                >
                  <p>
                    All selected assignments are rechecked and saved together in one transaction.
                  </p>
                  {uncertainSave && !bulkReview.people.length && (
                    <p role="status">
                      A previous save of {bulkReview.body.changes.length} assignments was
                      interrupted. Check its receipt to recover the result or retry the original
                      reviewed change.
                    </p>
                  )}
                  {!uncertainSave && state.revision !== bulkReview.body.revision && (
                    <p role="alert">
                      Access changed. Close the preview and discard selections before continuing.
                    </p>
                  )}
                  {bulkReview.people.map(item => (
                    <section key={item.id} className="access-review-change">
                      <h3>
                        {item.name} · {item.employeeCode}
                      </h3>
                      <p>Before: {item.before}</p>
                      <p>After: {item.after}</p>
                      {item.changes.length ? (
                        <ul>
                          {item.changes.map(change => (
                            <li key={`${change.action}:${change.resolvedScope.kind}`}>
                              {state.catalogue.find(permission => permission.code === change.action)
                                ?.label ?? change.action}{' '}
                              · {change.resolvedScope.kind} ·{' '}
                              {change.allowed ? 'Allowed' : 'Blocked'} ·{' '}
                              {change.reasonCode.replaceAll('_', ' ').toLowerCase()}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p>No effective permission changes.</p>
                      )}
                      {item.unsupportedAssignments.length > 0 && (
                        <p>
                          Historical assignments requiring review:{' '}
                          {item.unsupportedAssignments
                            .map(grant => `${grant.permission} (${grant.scope})`)
                            .join(', ')}
                        </p>
                      )}
                    </section>
                  ))}
                </FormDialog>
              )}
              {tab === 'roles' && review && (
                <FormDialog
                  title="Preview access change"
                  busy={busy}
                  onClose={() => setReview(undefined)}
                  footer={
                    <>
                      <button
                        className="secondary-button"
                        disabled={busy}
                        onClick={() => setReview(undefined)}
                      >
                        Back to edit
                      </button>
                      <button
                        className="microsoft-button"
                        disabled={busy}
                        onClick={() => void confirmSave()}
                      >
                        {busy ? 'Rechecking and saving…' : 'Confirm & save'}
                      </button>
                    </>
                  }
                >
                  <h3>{String(review.body.name)}</h3>
                  {role.permissions.length ? (
                    <ul aria-label="Selected permissions">
                      {role.permissions.map(permission => (
                        <li key={`${permission.permission}:${permission.scope}`}>
                          {state.catalogue.find(item => item.code === permission.permission)
                            ?.label ?? permission.permission}{' '}
                          ·{' '}
                          {permission.scope === 'OWN'
                            ? 'Own records'
                            : permission.scope === 'ORGANIZATION'
                              ? 'Entire workspace'
                              : permission.scope}{' '}
                          · {permission.effect === 'ALLOW' ? 'Allow' : 'Block'}
                          {permission.validUntil && ` · Expires ${permission.validUntil}`}
                          {permission.reason && ` · ${permission.reason}`}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>No permissions selected.</p>
                  )}
                  {review.impacts.length ? (
                    review.impacts.map(impact => (
                      <section key={impact.personId}>
                        <h3>{impact.displayName}</h3>
                        {impact.changes.length ? (
                          impact.changes.map(change => (
                            <p
                              className="access-review-change"
                              key={change.action + change.resolvedScope.kind}
                            >
                              {change.action} · {change.resolvedScope.kind} →{' '}
                              {change.allowed ? 'Allowed' : 'Blocked'} · {change.reasonCode}
                            </p>
                          ))
                        ) : (
                          <p>No effective decision changes.</p>
                        )}
                        {impact.unsupportedAssignments.length > 0 && (
                          <p>
                            {impact.unsupportedAssignments.length} unsupported assignments preserved
                            for review.
                          </p>
                        )}
                      </section>
                    ))
                  ) : (
                    <p>This template has no assigned people.</p>
                  )}
                </FormDialog>
              )}
              {tab === 'roles' && editor === 'role' && !review && (
                <FormDialog
                  className="template-editor-dialog"
                  title={role.id ? 'Edit access template' : 'Create access template'}
                  subtitle="Build a reusable set of permissions to assign from People & Access."
                  onClose={() => setEditor(undefined)}
                  busy={busy}
                  formId="role-editor"
                  onSubmit={() => void saveTemplate()}
                  message={error && <p role="alert">{error}</p>}
                  footer={
                    <>
                      <span>
                        {role.permissions.length
                          ? `${role.permissions.length} ${role.permissions.length === 1 ? 'permission' : 'permissions'} selected`
                          : role.id
                            ? 'No permissions selected'
                            : 'Choose permissions to preview'}
                      </span>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={busy}
                        onClick={() => setEditor(undefined)}
                      >
                        Cancel
                      </button>
                      <button
                        className="primary-button"
                        form="role-editor"
                        type="submit"
                        disabled={busy || !canPreviewTemplate}
                      >
                        {busy ? 'Checking…' : 'Preview change'}
                      </button>
                    </>
                  }
                >
                  <label>
                    Template name
                    <input
                      required
                      maxLength={100}
                      value={role.name}
                      onChange={event => setRole({ ...role, name: event.target.value })}
                    />
                  </label>
                  <section className="template-editor-permissions" aria-label="Permissions">
                    <h3>Permissions</h3>
                    <p className="template-note">
                      Choose a permission bundle or customize individual permissions.
                    </p>
                    <TemplatePermissionBundles
                      value={role.permissions}
                      onChange={permissions => setRole({ ...role, permissions })}
                      catalogue={state.catalogue}
                    />
                  </section>
                </FormDialog>
              )}
              {!personalTitle && tab === 'assignments' && state.canManageUsers && uncertainSave && (
                <p role="status">
                  An assignment save is awaiting confirmation.{' '}
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busy || !bulkReview}
                    onClick={() => setRecoveryDismissed(false)}
                  >
                    Review pending save
                  </button>
                </p>
              )}
              {!personalTitle && tab === 'assignments' && (
                <RoleAssignments
                  people={state.people}
                  roles={state.roles}
                  departments={
                    organization?.nodes.filter(node => node.kind === 'DEPARTMENT' && node.active) ??
                    []
                  }
                  membership={membership}
                  server={
                    isDemoSession()
                      ? undefined
                      : { url: endpoint + '/assignments', revision: state.revision, reload: load }
                  }
                  department={department}
                  onDepartmentChange={setDepartment}
                  draft={assignmentDraft}
                  setDraft={setAssignmentDraft}
                  busy={busy}
                  canManage={state.canManageUsers && !uncertainSave}
                  onSave={() => void previewAssignments()}
                  message={
                    error ? (
                      <p role="alert">{error}</p>
                    ) : notice ? (
                      <p role="status">{notice}</p>
                    ) : undefined
                  }
                  actionsContainer={pageActions}
                />
              )}
              {!personalTitle && tab === 'audit' && state.canViewAudit && (
                <section className="profile-panel">
                  <AccessAudit
                    key={state.revision}
                    endpoint={endpoint}
                    query={search}
                    revision={state.revision}
                  />
                </section>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
import { ExcelBulkActions } from './ExcelBulkActions';
