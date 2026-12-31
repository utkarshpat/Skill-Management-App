import { useMemo, useEffect, useRef, useState } from 'react';
import { authenticatedFetch } from '../auth';
import { readApiResponse } from '../api-response';
import { organizationKindLabel } from '../organization-labels';
import { FormDialog } from '../FormDialog';
import { Link } from 'react-router';
import type { BusinessContext } from './business-model';
import { Search, ChevronDown, Plus, ShieldCheck } from 'lucide-react';
import './business-administration.css';
interface Administration {
  directoryTotal?: number;
  directoryPage?: number;
  revision: number;
  personalBaseline: boolean;
  employeePermissions?: string[];
  employeePermissionOptions?: { code: string; label: string; required: boolean }[];
  baselineAffectedPeople: number;
  templateFeatures?: { template: FeatureTemplate; learning: boolean; requests: boolean }[];
  templateFeatureFallbackActive?: boolean;
  projects: { id: string; name: string; departmentId: string | null; active: boolean }[];
  memberships: { personId: string; projectId: string; active: boolean }[];
  responsibilities: {
    id: string;
    personId: string;
    bundle: string;
    kind: string;
    scopeId: string | null;
    effect: string;
    active: boolean;
    validUntil: string | null;
    reason: string;
    allIssuers?: boolean;
    issuerIds?: string[];
  }[];
  people: {
    id: string;
    name: string;
    employeeCode: string;
    active: boolean;
    employeeAccess?: boolean;
    hasDirectReports?: boolean;
    managerAccess?: boolean;
    analyticsAccess?: boolean;
    issuerAnalyticsAccess?: boolean;
    adminAccess?: boolean;
  }[];
  nodes: {
    id: string;
    name: string;
    kind: string;
    parentId?: string | null;
    active: boolean;
    scopeValid?: boolean;
  }[];
  historicalGrantsForReview: unknown[];
  capabilityLead?: LeadConfiguration;
  capabilityLeadError?: string;
  issuers?: { id: string; name: string }[];
}
export type ScopedAccessTemplate = 'BUSINESS_OPERATIONS' | 'SYSTEM_ADMIN';
export type FeatureTemplate = 'EMPLOYEE' | ScopedAccessTemplate;
const featureTemplateNames: Record<FeatureTemplate, string> = {
  EMPLOYEE: 'Employee',
  BUSINESS_OPERATIONS: 'Business Analytics',
  SYSTEM_ADMIN: 'Admin',
};

interface LeadConfiguration {
  revision: number;
  issuers: { id: string; name: string }[];
  assignments: {
    id: string;
    personId: string;
    scopeKind: string;
    scopeId: string;
    effect: string;
    active: boolean;
    allIssuers: boolean;
    issuerIds: string[];
  }[];
}

export function BusinessAdministration({
  onSaved,
  selectedPersonId,
  initialTemplate,
  featureTemplate,
}: {
  onSaved: (value: BusinessContext) => void;
  selectedPersonId?: string;
  initialTemplate?: ScopedAccessTemplate;
  featureTemplate?: FeatureTemplate;
}) {
  const employeeTemplate = featureTemplate === 'EMPLOYEE';
  const [state, setState] = useState<Administration>(),
    [error, setError] = useState(''),
    [loadError, setLoadError] = useState(''),
    [attempt, setAttempt] = useState(0),
    [kind, setKind] = useState(
      employeeTemplate
        ? 'PERSONAL_BASELINE'
        : featureTemplate
          ? 'TEMPLATE_FEATURES'
          : 'RESPONSIBILITY',
    ),
    [search, setSearch] = useState(''),
    [directory, setDirectory] = useState({ page: 1, search: '' }),
    [loadedDirectory, setLoadedDirectory] = useState<typeof directory>(),
    [id, setId] = useState(''),
    [person, setPerson] = useState(selectedPersonId ?? ''),
    [project, setProject] = useState(''),
    [name, setName] = useState(''),
    [department, setDepartment] = useState(''),
    [bundle, setBundle] = useState<string>(initialTemplate ?? 'BUSINESS_OPERATIONS'),
    [allIssuers, setAllIssuers] = useState(true),
    [issuerIds, setIssuerIds] = useState<string[]>([]),
    [scopeKind, setScopeKind] = useState(
      initialTemplate === 'SYSTEM_ADMIN' ? 'ORGANIZATION' : initialTemplate ? '' : 'DEPARTMENT',
    ),
    [scope, setScope] = useState(''),
    [effect, setEffect] = useState('ALLOW'),
    [active, setActive] = useState(true),
    [until, setUntil] = useState(''),
    [reason, setReason] = useState(''),
    [enabledDraft, setEnabledDraft] = useState<boolean>(),
    [permissionEdits, setPermissionEdits] = useState<Record<string, boolean>>({}),
    [features, setFeatures] = useState<Partial<{ learning: boolean; requests: boolean }>>({}),
    [busy, setBusy] = useState(false),
    [preview, setPreview] = useState<{
      receipt: string;
      change: Record<string, unknown>;
      before: unknown;
      after: unknown;
      impact: unknown;
      warnings: string[];
    }>(),
    guard = useRef(false),
    previewRequest = useRef<AbortController | undefined>(undefined);
  const invalidatePreview = () => {
    previewRequest.current?.abort();
    setPreview(undefined);
  };
  useEffect(() => () => previewRequest.current?.abort(), []);
  const paged = kind === 'RESPONSIBILITY' && !featureTemplate && !selectedPersonId;
  const directoryLoading =
    paged && (loadedDirectory !== directory || search.trim() !== directory.search);
  useEffect(() => {
    if (!paged || directory.search === search.trim()) return;
    const timer = setTimeout(() => setDirectory({ page: 1, search: search.trim() }), 250);
    return () => clearTimeout(timer);
  }, [paged, search, directory.search]);
  const leadConfig = state?.capabilityLead;
  const leadLoadError = state?.capabilityLeadError;
  const assignmentsByPerson = useMemo(() => {
    const result = new Map<string, Administration['responsibilities']>();
    for (const grant of [
      ...(state?.responsibilities ?? []),
      ...(leadConfig?.assignments ?? []).map(grant => ({
        ...grant,
        bundle: 'CAPABILITY_LEAD',
        kind: grant.scopeKind,
        validUntil: null,
        reason: '',
      })),
    ]) {
      const entries = result.get(grant.personId) ?? [];
      entries.push(grant);
      result.set(grant.personId, entries);
    }
    return result;
  }, [state?.responsibilities, leadConfig?.assignments]);
  useEffect(() => {
    const abort = new AbortController();
    setLoadError('');
    authenticatedFetch(
      '/api/business/administration' +
        (selectedPersonId
          ? '?personId=' + encodeURIComponent(selectedPersonId)
          : paged && directory.search
            ? '?search=' + encodeURIComponent(directory.search)
            : ''),
      {
        signal: abort.signal,
        ...(paged ? { headers: { 'X-People-Page': String(directory.page) } } : {}),
      },
    )
      .then(r =>
        readApiResponse<Administration>(r, 'Project and access configuration is unavailable.'),
      )
      .then(v => {
        if (!abort.signal.aborted) {
          setState(v);
          setLoadedDirectory(paged ? directory : undefined);
        }
      })
      .catch(e => {
        if (!abort.signal.aborted) {
          setState(undefined);
          invalidatePreview();
          setLoadError(e.message);
        }
      });
    return () => abort.abort();
  }, [attempt, selectedPersonId, paged, directory]);
  const changeKind = (value: string) => {
    invalidatePreview();
    setKind(value);
    setId('');
    setPreview(undefined);
    setReason('');
    setActive(true);
    setName('');
    setScope('');
  };
  const editResponsibility = (r: Administration['responsibilities'][number]) => {
    invalidatePreview();
    setId(r.id);
    setPerson(r.personId);
    setBundle(r.bundle);
    setAllIssuers(r.allIssuers ?? !r.issuerIds?.length);
    setIssuerIds(r.issuerIds ?? []);
    setScopeKind(r.kind);
    setScope(r.scopeId ?? '');
    setEffect(r.effect);
    setActive(r.active);
    setReason('');
    setUntil(
      r.validUntil
        ? new Date(
            new Date(r.validUntil).getTime() - new Date(r.validUntil).getTimezoneOffset() * 60000,
          )
            .toISOString()
            .slice(0, 16)
        : '',
    );
    setPreview(undefined);
    document
      .getElementById('bo-access-assignment-form')
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  const selectPerson = (value: string) => {
    invalidatePreview();
    setPerson(value);
    setId('');
    setPreview(undefined);
    setReason('');
    setEffect('ALLOW');
    setActive(true);
    setUntil('');
    setScope('');
    setBundle('BUSINESS_OPERATIONS');
    setAllIssuers(true);
    setIssuerIds([]);
    setScopeKind('DEPARTMENT');
  };
  const payload = () =>
    kind === 'PROJECT'
      ? { name, departmentId: department || null, active, reason }
      : kind === 'MEMBERSHIP'
        ? { personId: person, projectId: project, active, reason }
        : kind === 'RESPONSIBILITY'
          ? {
              personId: person,
              bundle,
              kind: scopeKind,
              scopeId: scopeKind === 'ORGANIZATION' ? null : scope,
              effect,
              active,
              validUntil: until ? new Date(until).toISOString() : null,
              ...(bundle === 'BUSINESS_OPERATIONS' && state?.issuers
                ? { issuerIds: allIssuers ? [] : issuerIds }
                : {}),
              reason,
            }
          : kind === 'TEMPLATE_FEATURES'
            ? { template: featureTemplate, ...moduleSettings, reason }
            : {
                enabled: baselineEnabled,
                ...(employeePermissions && { employeePermissions }),
                reason,
              };
  const employeePermissions = state?.employeePermissionOptions
    ?.filter(
      ({ code, required }) =>
        required || (permissionEdits[code] ?? state.employeePermissions?.includes(code)),
    )
    .map(({ code }) => code);
  const baselineEnabled =
    Boolean(employeePermissions && state?.personalBaseline) ||
    (enabledDraft ?? state?.personalBaseline ?? false);
  const unchangedBaseline =
    kind === 'PERSONAL_BASELINE' &&
    baselineEnabled === state?.personalBaseline &&
    (!employeePermissions ||
      (employeePermissions.length === state.employeePermissions?.length &&
        employeePermissions.every(code => state.employeePermissions?.includes(code))));
  const savedModules = state?.templateFeatures?.find(
    features => features.template === featureTemplate,
  );
  const moduleSettings = {
    learning:
      savedModules?.learning ?? (employeeTemplate && state?.templateFeatureFallbackActive === true),
    requests:
      savedModules?.requests ?? (employeeTemplate && state?.templateFeatureFallbackActive === true),
    ...features,
  };
  const modulesAvailable = Array.isArray(state?.templateFeatures);
  async function prepare() {
    if (guard.current || !state || unchangedBaseline) return;
    const isLead = kind === 'RESPONSIBILITY' && bundle === 'CAPABILITY_LEAD';
    if (kind === 'RESPONSIBILITY' && !isLead && until && !Number.isFinite(Date.parse(until))) {
      setError('Enter a valid expiry date and time or leave it blank.');
      return;
    }
    if (
      (isLead && !leadConfig) ||
      (kind === 'RESPONSIBILITY' && bundle !== 'SYSTEM_ADMIN' && !allIssuers && !issuerIds.length)
    ) {
      setError('Select at least one issuer or choose all issuers.');
      return;
    }
    guard.current = true;
    setBusy(true);
    setError('');
    const abort = new AbortController();
    previewRequest.current = abort;
    try {
      const change = isLead
        ? {
            revision: leadConfig!.revision,
            id: id || crypto.randomUUID(),
            personId: person,
            scopeKind,
            scopeId: scope,
            effect,
            active,
            reason,
            allIssuers,
            issuerIds: allIssuers ? [] : issuerIds,
          }
        : { revision: state.revision, kind, id: id || crypto.randomUUID(), payload: payload() };
      const prepared = await readApiResponse<NonNullable<typeof preview>>(
        await authenticatedFetch(
          isLead ? '/api/capability-leads/preview' : '/api/business/administration/preview',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(change),
            signal: abort.signal,
          },
        ),
        'Preview could not be prepared.',
      );
      if (!abort.signal.aborted) setPreview(prepared);
    } catch (e) {
      if (!abort.signal.aborted) {
        setError((e as Error).message);
        const status = (e as { status?: number }).status;
        if (status === 409) setAttempt(n => n + 1);
        if (status === 401 || status === 403) setState(undefined);
      }
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }
  async function save() {
    if (guard.current || !preview) return;
    guard.current = true;
    setBusy(true);
    setError('');
    try {
      await readApiResponse(
        await authenticatedFetch(
          'issuerIds' in preview.change
            ? '/api/capability-leads/save'
            : '/api/business/administration',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...preview.change,
              ...('issuerIds' in preview.change
                ? { receipt: preview.receipt }
                : { previewReceipt: preview.receipt }),
            }),
          },
        ),
        'Change could not be saved.',
      );
      setPreview(undefined);
      if (preview.change.kind === 'PERSONAL_BASELINE' && employeePermissions) {
        setState(
          current =>
            current && { ...current, personalBaseline: baselineEnabled, employeePermissions },
        );
        setPermissionEdits({});
        setEnabledDraft(undefined);
      }
      if (preview.change.kind === 'TEMPLATE_FEATURES' && featureTemplate) {
        setState(current =>
          current?.templateFeatures
            ? {
                ...current,
                templateFeatureFallbackActive: false,
                templateFeatures: [
                  ...current.templateFeatures.filter(row => row.template !== featureTemplate),
                  { template: featureTemplate, ...moduleSettings },
                ],
              }
            : current,
        );
        setFeatures({});
      }
      setId('');
      setReason('');
      setAttempt(n => n + 1);
      window.dispatchEvent(new Event('business-changed'));
      window.dispatchEvent(new Event('workspace-access-updated'));
      try {
        const context = await readApiResponse<BusinessContext>(
          await authenticatedFetch('/api/business/context'),
          'Reload your access context.',
        );
        if (!context.canManage) setState(undefined);
        onSaved(context);
      } catch (e) {
        setState(undefined);
        setError(
          `Change saved. Access refresh failed: ${(e as Error).message} Retry loading configuration.`,
        );
      }
    } catch (e) {
      setError((e as Error).message);
      // A lost response may follow a committed transaction. Keep the assignment ID so
      // rechecking/retrying edits that same record instead of creating another grant.
      if (typeof preview.change.id === 'string') setId(preview.change.id);
      setPreview(undefined);
      setAttempt(n => n + 1);
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }
  const personById = useMemo(() => new Map(state?.people.map(p => [p.id, p])), [state?.people]);
  const projectById = useMemo(
    () => new Map(state?.projects.map(p => [p.id, p])),
    [state?.projects],
  );
  const people = state?.people.filter(p => p.active || p.id === person) ?? [],
    projects = state?.projects.filter(p => p.active || p.id === project || p.id === scope) ?? [],
    nodes =
      state?.nodes.filter(
        n => (n.active && n.scopeValid === true) || n.id === scope || n.id === department,
      ) ?? [];
  return (
    <section className="bo-panel bo-access-admin" onChangeCapture={invalidatePreview}>
      {!featureTemplate && !selectedPersonId && (
        <div className="bo-panel-header">
          <h2>
            Access profiles
            <span className="bo-panel-badge">Scoped governance</span>
          </h2>
          <p className="bo-note">
            Choose a person, assign an access profile and scope, then preview the change.
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className="bo-error">
          {error}
        </p>
      )}
      {loadError && (
        <p role="alert" className="bo-error">
          {loadError}
        </p>
      )}
      {!state ? (
        error || loadError ? (
          <button className="secondary-button" onClick={() => setAttempt(n => n + 1)}>
            Retry loading configuration
          </button>
        ) : (
          <p>Loading configuration…</p>
        )
      ) : (
        <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          {employeeTemplate && (
            <div className="bo-tabs" aria-label="Employee template settings">
              <button
                type="button"
                aria-current={kind === 'PERSONAL_BASELINE' ? 'page' : undefined}
                onClick={() => changeKind('PERSONAL_BASELINE')}
              >
                Default access
              </button>
              <button
                type="button"
                aria-current={kind === 'TEMPLATE_FEATURES' ? 'page' : undefined}
                onClick={() => changeKind('TEMPLATE_FEATURES')}
              >
                Modules
              </button>
            </div>
          )}
          {!selectedPersonId && !featureTemplate && (
            <div className="bo-tabs">
              {[
                ['RESPONSIBILITY', 'People & access'],
                ['PROJECT', 'Projects'],
                ['MEMBERSHIP', 'Memberships'],
              ].map(([k, label]) => (
                <button
                  key={k}
                  aria-current={kind === k ? 'page' : undefined}
                  onClick={() => changeKind(k)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {kind === 'RESPONSIBILITY' && (
            <>
              <details className="bo-profile-help">
                <summary>
                  <span className="bo-profile-help-summary-content">
                    <span className="bo-profile-help-summary-icon">
                      <ShieldCheck size={15} />
                    </span>
                    How access profiles work
                  </span>
                  <ChevronDown size={16} className="bo-profile-help-chevron" />
                </summary>
                <div className="bo-access-profiles">
                  {[
                    [
                      'Employee',
                      'Personal profile, skills, certifications and learning. Automatic for active employees when the baseline is enabled.',
                      'bo-profile-card-employee',
                    ],
                    [
                      'Manager',
                      'Approvals, team insights and recommendations for current direct reports. Reporting and approval checks apply.',
                      'bo-profile-card-manager',
                    ],
                    [
                      'Business Analytics',
                      'Analytics and approvals within the assigned organization scope and issuer access.',
                      'bo-profile-card-analytics',
                    ],
                    [
                      'Admin',
                      'People/access, catalogue and audit administration, plus organization-wide Business Analytics.',
                      'bo-profile-card-admin',
                    ],
                  ].map(([label, description, cardClass]) => (
                    <article key={label} className={cardClass}>
                      <div className="bo-profile-card-header">
                        <h3>{label}</h3>
                      </div>
                      <p>{description}</p>
                    </article>
                  ))}
                </div>
              </details>
              {leadLoadError && (
                <p role="alert">
                  {leadLoadError}{' '}
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => setAttempt(n => n + 1)}
                  >
                    Retry
                  </button>
                </p>
              )}
              {!selectedPersonId && (
                <div className="bo-access-toolbar">
                  <div className="bo-search-group">
                    <span className="bo-search-icon">
                      <Search size={16} />
                    </span>
                    <input
                      className="bo-search-input"
                      type="search"
                      value={search}
                      maxLength={150}
                      onChange={e => setSearch(e.target.value)}
                      placeholder="Find person by name or employee code…"
                      aria-label="Find person"
                    />
                  </div>
                  <div className="bo-toolbar-actions">
                    <Link className="secondary-button" to="/access?view=organization">
                      Manage reporting & organization
                    </Link>
                    <Link className="secondary-button" to="/access?view=people">
                      People, exceptions & access explanations
                    </Link>
                  </div>
                </div>
              )}
              <div className={selectedPersonId ? 'bo-selected-access' : 'bo-table-wrap'}>
                <table>
                  <thead>
                    <tr>
                      <th>Person</th>
                      <th>Automatic access</th>
                      <th>Business access</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {directoryLoading && (
                      <tr>
                        <td colSpan={4}>
                          <p role="status">Loading people…</p>
                        </td>
                      </tr>
                    )}
                    {!directoryLoading &&
                      state.people
                        .filter(
                          p =>
                            (!selectedPersonId || p.id === selectedPersonId) &&
                            (p.name + ' ' + p.employeeCode)
                              .toLowerCase()
                              .includes(search.trim().toLowerCase()),
                        )
                        .map(p => (
                          <tr key={p.id}>
                            <td className="bo-person-cell">
                              <span className="bo-person-name">{p.name}</span>
                              <span
                                className={`bo-access-code${
                                  !p.active ? ' bo-access-code-inactive' : ''
                                }`}
                              >
                                {p.employeeCode}
                                {!p.active ? ' · Inactive' : ''}
                              </span>
                            </td>
                            <td>
                              <div className="bo-badge-cell">
                                <span className="bo-access-status-pill">
                                  {p.employeeAccess === undefined
                                    ? 'Access details unavailable'
                                    : p.employeeAccess
                                      ? 'Employee'
                                      : 'Employee access blocked'}
                                </span>
                                {p.hasDirectReports && (
                                  <span className="bo-access-code">
                                    {p.managerAccess
                                      ? 'Manager · current direct reports'
                                      : 'Manager access blocked'}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td>
                              <div className="bo-badge-cell">
                                <span className="bo-access-status-pill">
                                  {p.analyticsAccess === undefined || p.adminAccess === undefined
                                    ? 'Access details unavailable'
                                    : p.adminAccess
                                      ? p.analyticsAccess
                                        ? 'Admin + Business Analytics'
                                        : p.issuerAnalyticsAccess
                                          ? 'Admin + issuer analytics'
                                          : 'Admin · analytics blocked'
                                      : p.analyticsAccess
                                        ? 'Business Analytics'
                                        : p.issuerAnalyticsAccess
                                          ? 'Business Analytics · issuer scoped'
                                          : 'No active business access'}
                                </span>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                  {[false, true].map(history => {
                                    const grants = (assignmentsByPerson.get(p.id) ?? []).filter(
                                      r =>
                                        (!r.active ||
                                          Boolean(
                                            r.validUntil && Date.parse(r.validUntil) <= Date.now(),
                                          )) === history,
                                    );
                                    if (!grants.length) return null;
                                    const rows = grants.map(r => (
                                      <div key={r.id}>
                                        <button
                                          className="bo-access-assignment"
                                          key={r.id}
                                          type="button"
                                          onClick={() => editResponsibility(r)}
                                        >
                                          <span
                                            className={`bo-access-assignment-pill ${
                                              history
                                                ? 'bo-assignment-inactive'
                                                : r.effect === 'DENY'
                                                  ? 'bo-assignment-deny'
                                                  : 'bo-assignment-allow'
                                            }`}
                                          >
                                            {history
                                              ? !r.active
                                                ? 'Inactive'
                                                : 'Expired'
                                              : r.effect === 'DENY'
                                                ? 'Denied'
                                                : 'Allowed'}
                                          </span>
                                          <span>
                                            {r.bundle === 'SYSTEM_ADMIN'
                                              ? 'Admin'
                                              : 'Business Analytics'}{' '}
                                            ·{' '}
                                            {state.nodes.find(n => n.id === r.scopeId)?.name ??
                                              state.projects.find(n => n.id === r.scopeId)?.name ??
                                              (r.kind === 'ORGANIZATION'
                                                ? 'Organization'
                                                : 'Unavailable scope')}
                                            {r.bundle === 'CAPABILITY_LEAD' &&
                                              (r.allIssuers
                                                ? ' · All issuers'
                                                : ' · ' +
                                                  r.issuerIds
                                                    ?.map(
                                                      issuerId =>
                                                        leadConfig?.issuers.find(
                                                          issuer => issuer.id === issuerId,
                                                        )?.name ?? 'Unavailable issuer',
                                                    )
                                                    .join(', '))}
                                            {r.bundle === 'BUSINESS_OPERATIONS' &&
                                              (r.issuerIds?.length
                                                ? ' · ' +
                                                  r.issuerIds
                                                    .map(
                                                      id =>
                                                        state.issuers?.find(
                                                          issuer =>
                                                            issuer.id.toLowerCase() ===
                                                            id.toLowerCase(),
                                                        )?.name ?? 'Unavailable issuer',
                                                    )
                                                    .join(', ')
                                                : ' · All issuers')}
                                          </span>
                                          {!history && (
                                            <span
                                              className={
                                                !r.active
                                                  ? 'bo-assignment-inactive'
                                                  : r.validUntil &&
                                                      Date.parse(r.validUntil) <= Date.now()
                                                    ? 'bo-assignment-expired'
                                                    : 'bo-assignment-active'
                                              }
                                            >
                                              ·{' '}
                                              {!r.active
                                                ? 'Inactive'
                                                : r.validUntil &&
                                                    Date.parse(r.validUntil) <= Date.now()
                                                  ? 'Expired'
                                                  : 'Active'}
                                            </span>
                                          )}
                                        </button>
                                        {selectedPersonId && !history && (
                                          <button
                                            type="button"
                                            className="secondary-button"
                                            onClick={() => {
                                              editResponsibility(r);
                                              setActive(false);
                                              setReason('');
                                              document
                                                .querySelector('#bo-access-assignment-form')
                                                ?.scrollIntoView?.({ block: 'nearest' });
                                            }}
                                          >
                                            {r.effect === 'DENY'
                                              ? 'Remove restriction'
                                              : 'Remove access'}
                                          </button>
                                        )}
                                      </div>
                                    ));
                                    return history ? (
                                      <details key="history">
                                        <summary>Inactive assignments ({grants.length})</summary>
                                        {rows}
                                      </details>
                                    ) : (
                                      rows
                                    );
                                  })}
                                </div>
                              </div>
                            </td>
                            <td>
                              <button
                                className="secondary-button"
                                type="button"
                                disabled={!p.active || busy}
                                onClick={() => {
                                  selectPerson(p.id);
                                  document
                                    .getElementById('bo-access-assignment-form')
                                    ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                                }}
                              >
                                <Plus size={14} />
                                Add access
                              </button>
                            </td>
                          </tr>
                        ))}
                    {!directoryLoading &&
                      !state.people.some(
                        p =>
                          (!selectedPersonId || p.id === selectedPersonId) &&
                          (p.name + ' ' + p.employeeCode)
                            .toLowerCase()
                            .includes(search.trim().toLowerCase()),
                      ) && (
                        <tr>
                          <td
                            colSpan={4}
                            style={{ textAlign: 'center', color: 'var(--muted)', padding: '32px' }}
                          >
                            No matching people found.
                          </td>
                        </tr>
                      )}
                  </tbody>
                </table>
              </div>
              {paged &&
                !directoryLoading &&
                state.directoryPage &&
                (state.directoryPage > 1 || (state.directoryTotal ?? 0) > 50) && (
                  <nav className="bo-access-toolbar" aria-label="People pages">
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={directory.page <= 1}
                      onClick={() => setDirectory(d => ({ ...d, page: d.page - 1 }))}
                    >
                      Previous
                    </button>
                    <span aria-live="polite">
                      Page {state.directoryPage} of{' '}
                      {Math.max(1, Math.ceil((state.directoryTotal ?? 0) / 50))} ·{' '}
                      {state.directoryTotal} people
                    </span>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={directory.page * 50 >= (state.directoryTotal ?? 0)}
                      onClick={() => setDirectory(d => ({ ...d, page: d.page + 1 }))}
                    >
                      Next
                    </button>
                  </nav>
                )}
            </>
          )}
          <div className="bo-admin-form-card">
            <div className="bo-form-card-header">
              <h3>
                {kind === 'RESPONSIBILITY'
                  ? id
                    ? 'Edit scoped assignment'
                    : 'Add scoped assignment'
                  : kind === 'PROJECT'
                    ? id
                      ? 'Edit project'
                      : 'Add project'
                    : kind === 'MEMBERSHIP'
                      ? 'Project membership'
                      : kind === 'TEMPLATE_FEATURES' && featureTemplate
                        ? featureTemplateNames[featureTemplate] + ' modules'
                        : 'Default employee access'}
              </h3>
              {kind === 'RESPONSIBILITY' && id && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => selectPerson(person)}
                >
                  New assignment for this person
                </button>
              )}
            </div>
            {kind === 'TEMPLATE_FEATURES' && !modulesAvailable && (
              <p role="status">Apply database migration 121 to manage modules from templates.</p>
            )}
            <form
              id="bo-access-assignment-form"
              className="bo-admin-form"
              style={
                kind === 'TEMPLATE_FEATURES' && !modulesAvailable ? { display: 'none' } : undefined
              }
              onSubmit={e => {
                e.preventDefault();
                void prepare();
              }}
            >
              {kind === 'PROJECT' && (
                <>
                  <label>
                    Project
                    <select
                      value={id}
                      onChange={e => {
                        setId(e.target.value);
                        setReason('');
                        const p = state.projects.find(p => p.id === e.target.value);
                        setName(p?.name ?? '');
                        setDepartment(p?.departmentId ?? '');
                        setActive(p?.active ?? true);
                      }}
                    >
                      <option value="">New project</option>
                      {state.projects.map(p => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                          {!p.active ? ' (inactive)' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Name <span className="bo-required">*</span>
                    <input
                      required
                      maxLength={100}
                      value={name}
                      onChange={e => setName(e.target.value)}
                    />
                  </label>
                  <label>
                    Project account/client
                    <select value={department} onChange={e => setDepartment(e.target.value)}>
                      <option value="">No account/client binding</option>
                      {nodes
                        .filter(n => n.kind === 'DEPARTMENT')
                        .map(n => (
                          <option key={n.id} value={n.id} disabled={n.scopeValid !== true}>
                            {'parentId' in n && state?.nodes.find(p => p.id === n.parentId)?.name
                              ? `${state.nodes.find(p => p.id === n.parentId)?.name} → ${n.name}`
                              : n.name}
                          </option>
                        ))}
                    </select>
                  </label>
                </>
              )}
              {(kind === 'MEMBERSHIP' || kind === 'RESPONSIBILITY') && (
                <label>
                  Person <span className="bo-required">*</span>
                  <select
                    required
                    value={person}
                    onChange={e => selectPerson(e.target.value)}
                    disabled={busy || Boolean(selectedPersonId)}
                  >
                    <option value="">Choose employee</option>
                    {person && !personById.has(person) && (
                      <option value={person} disabled>
                        Outside this page · choose an employee
                      </option>
                    )}
                    {people.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {p.employeeCode}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {kind === 'MEMBERSHIP' && (
                <label>
                  Project <span className="bo-required">*</span>
                  <select required value={project} onChange={e => setProject(e.target.value)}>
                    <option value="">Choose project</option>
                    {projects.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {kind === 'RESPONSIBILITY' && (
                <>
                  <label>
                    Responsibility
                    <select
                      value={bundle === 'CAPABILITY_LEAD' ? 'BUSINESS_OPERATIONS' : bundle}
                      disabled={Boolean(id) && bundle === 'CAPABILITY_LEAD'}
                      onChange={e => {
                        setBundle(e.target.value);
                        setAllIssuers(true);
                        setIssuerIds([]);
                        setScopeKind(e.target.value === 'SYSTEM_ADMIN' ? 'ORGANIZATION' : '');
                        setScope('');
                      }}
                    >
                      <option value="BUSINESS_OPERATIONS">Business Analytics</option>
                      <option value="SYSTEM_ADMIN">Admin</option>
                    </select>
                  </label>
                  <label>
                    Scope
                    <select
                      required
                      disabled={bundle === 'SYSTEM_ADMIN'}
                      value={scopeKind}
                      onChange={e => {
                        setScopeKind(e.target.value);
                        setScope('');
                      }}
                    >
                      <option value="" disabled>
                        Choose scope
                      </option>
                      {(bundle === 'CAPABILITY_LEAD'
                        ? ['DELIVERY_UNIT', 'PORTFOLIO', 'DEPARTMENT', 'PROJECT']
                        : ['ORGANIZATION', 'DELIVERY_UNIT', 'PORTFOLIO', 'DEPARTMENT', 'PROJECT']
                      ).map(k => (
                        <option key={k} value={k}>
                          {k === 'ORGANIZATION'
                            ? 'Organization (entire company workspace)'
                            : organizationKindLabel(k)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {scopeKind === 'ORGANIZATION' && (
                    <p className="bo-note">
                      Organization covers active provisioned employees in this company workspace,
                      across its delivery units, accounts/clients and projects. Matching denies
                      still apply. It does not grant access to other accounts, private files or
                      unrelated claim approvals.
                    </p>
                  )}
                  {scopeKind && scopeKind !== 'ORGANIZATION' && (
                    <label>
                      Scope binding <span className="bo-required">*</span>
                      <select required value={scope} onChange={e => setScope(e.target.value)}>
                        <option value="">Choose authorized binding</option>
                        {(scopeKind === 'PROJECT'
                          ? projects
                          : nodes.filter(n => n.kind === scopeKind)
                        ).map(n => (
                          <option
                            key={n.id}
                            value={n.id}
                            disabled={
                              scopeKind !== 'PROJECT' &&
                              ('scopeValid' in n ? n.scopeValid !== true : true)
                            }
                          >
                            {'parentId' in n && state?.nodes.find(p => p.id === n.parentId)?.name
                              ? `${state.nodes.find(p => p.id === n.parentId)?.name} → ${n.name}`
                              : n.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {bundle !== 'SYSTEM_ADMIN' && (
                    <fieldset className="bo-full">
                      <legend>Issuer access</legend>
                      <label>
                        Issuer coverage
                        <select
                          value={allIssuers ? 'all' : 'selected'}
                          disabled={Boolean(id) && bundle !== 'CAPABILITY_LEAD' && !state.issuers}
                          onChange={e => {
                            const all = e.target.value === 'all';
                            setAllIssuers(all);
                            if (!id && !state.issuers) {
                              setBundle(all ? 'BUSINESS_OPERATIONS' : 'CAPABILITY_LEAD');
                              if (!all && scopeKind === 'ORGANIZATION') {
                                setScopeKind('');
                                setScope('');
                              }
                            }
                          }}
                        >
                          <option value="all">All issuers in this scope</option>
                          {(leadConfig || state.issuers) && (
                            <option value="selected">Selected issuers</option>
                          )}
                        </select>
                      </label>
                      {!allIssuers &&
                        (bundle === 'CAPABILITY_LEAD' ? leadConfig?.issuers : state.issuers)?.map(
                          issuer => (
                            <label className="bo-check" key={issuer.id}>
                              <input
                                type="checkbox"
                                checked={issuerIds.includes(issuer.id)}
                                onChange={e => {
                                  const checked = e.target.checked;
                                  setIssuerIds(current =>
                                    checked
                                      ? [...current, issuer.id]
                                      : current.filter(id => id !== issuer.id),
                                  );
                                }}
                              />
                              {issuer.name}
                            </label>
                          ),
                        )}
                    </fieldset>
                  )}
                  <label>
                    Effect
                    <select value={effect} onChange={e => setEffect(e.target.value)}>
                      <option value="ALLOW">Allow responsibility</option>
                      <option value="DENY">Deny in this scope</option>
                    </select>
                  </label>
                  {bundle !== 'CAPABILITY_LEAD' && (
                    <label>
                      Expires {effect === 'DENY' && <span className="bo-required">*</span>}
                      <input
                        type="datetime-local"
                        required={effect === 'DENY' && active}
                        value={until}
                        onChange={e => setUntil(e.target.value)}
                      />
                    </label>
                  )}
                  {bundle === 'SYSTEM_ADMIN' && (
                    <p className="bo-note">
                      Admin provides catalogue, audit and people/access administration plus
                      organization-wide analytics.
                    </p>
                  )}
                </>
              )}
              {kind === 'TEMPLATE_FEATURES' ? (
                <>
                  {state.templateFeatureFallbackActive && (
                    <p className="bo-full bo-note">
                      Both modules are currently available workspace-wide to people with the
                      required permissions. The first save switches to template settings. To keep
                      access workspace-wide, save both modules enabled on the Employee template.
                    </p>
                  )}
                  <p className="bo-full bo-note">
                    {employeeTemplate
                      ? 'These modules become available to active employees with the required permissions.'
                      : 'These modules become available to people with an effective assignment to this template and the required permissions.'}{' '}
                    A module is available if any matching template enables it.
                  </p>
                  <label className="bo-check">
                    <input
                      type="checkbox"
                      checked={moduleSettings.learning}
                      onChange={e => {
                        const learning = e.target.checked;
                        setFeatures(current => ({ ...current, learning }));
                      }}
                    />
                    Learn &amp; Grow
                  </label>
                  <label className="bo-check">
                    <input
                      type="checkbox"
                      checked={moduleSettings.requests}
                      onChange={e => {
                        const requests = e.target.checked;
                        setFeatures(current => ({ ...current, requests }));
                      }}
                    />
                    Requests &amp; Incidents
                  </label>
                </>
              ) : kind !== 'PERSONAL_BASELINE' ? (
                <label className="bo-check">
                  <input
                    type="checkbox"
                    checked={active}
                    onChange={e => setActive(e.target.checked)}
                  />{' '}
                  Active
                </label>
              ) : (
                <>
                  {(!employeePermissions || !state.personalBaseline) && (
                    <label className="bo-check">
                      <input
                        type="checkbox"
                        checked={baselineEnabled}
                        onChange={e => setEnabledDraft(e.target.checked)}
                      />{' '}
                      Enable default employee access
                    </label>
                  )}
                  <p className="bo-note">
                    Applies to {state.baselineAffectedPeople} active provisioned people and future
                    provisioned employees. Existing explicit denies remain effective. Role names and
                    designation do not affect this baseline.
                  </p>
                  {!employeePermissions && employeeTemplate && (
                    <p className="bo-full bo-note">
                      Apply database migration 122 to edit individual Employee permissions.
                    </p>
                  )}
                  {employeePermissions && (
                    <div className="bo-full">
                      <h4>Employee permissions</h4>
                      <p className="bo-note">
                        Add or remove default grants. Module availability is configured separately.
                      </p>
                      <ul className="bo-employee-permissions">
                        {state.employeePermissionOptions?.map(({ code, label, required }) => {
                          const included = employeePermissions.includes(code);
                          return (
                            <li key={code}>
                              <span>{label}</span>
                              {required ? (
                                <button type="button" className="secondary-button" disabled>
                                  Required
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="secondary-button"
                                  aria-label={(included ? 'Remove ' : 'Add ') + label}
                                  onClick={() => {
                                    invalidatePreview();
                                    setPermissionEdits(current => ({
                                      ...current,
                                      [code]: !included,
                                    }));
                                  }}
                                >
                                  {included ? 'Remove' : 'Add'}
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </>
              )}
              <label className="bo-full">
                Reason <span className="bo-required">*</span>
                <textarea
                  required
                  maxLength={1000}
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  placeholder="Why is this change needed?"
                />
              </label>
              <button
                className="primary-button"
                disabled={
                  busy || unchangedBaseline || Boolean(paged && person && !personById.has(person))
                }
              >
                {busy ? 'Checking…' : 'Preview change'}
              </button>
            </form>
          </div>
          {kind === 'MEMBERSHIP' && (
            <div className="bo-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Person</th>
                    <th>Project</th>
                    <th>State</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {state.memberships.map(m => (
                    <tr key={m.personId + m.projectId}>
                      <td>{personById.get(m.personId)?.name}</td>
                      <td>{projectById.get(m.projectId)?.name}</td>
                      <td>{m.active ? 'Active' : 'Inactive'}</td>
                      <td>
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => {
                            selectPerson(m.personId);
                            setPerson(m.personId);
                            setProject(m.projectId);
                            setActive(m.active);
                          }}
                        >
                          Edit
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!featureTemplate && (
            <details>
              <summary>
                Historical grants needing explicit review ({state.historicalGrantsForReview.length})
              </summary>
              <p>
                These assignments are retained. Their presence does not enable an unsupported
                workflow or widen Analytics.
              </p>
              <pre>{JSON.stringify(state.historicalGrantsForReview, null, 2)}</pre>
            </details>
          )}
        </fieldset>
      )}
      {preview && (
        <FormDialog
          className="bo-access-admin"
          title="Preview configuration change"
          onClose={() => setPreview(undefined)}
          busy={busy}
          footer={
            <>
              <button
                className="secondary-button"
                disabled={busy}
                onClick={() => setPreview(undefined)}
              >
                Back
              </button>
              <button className="primary-button" disabled={busy} onClick={() => void save()}>
                Confirm & save
              </button>
            </>
          }
        >
          <div className="bo-amendment-comparison">
            <section>
              <h3>Current access</h3>
              {'issuerIds' in preview.change ? (
                <LeadChangeSummary
                  value={preview.before}
                  state={state}
                  issuers={leadConfig?.issuers}
                />
              ) : (
                <AccessChangeSummary value={preview.before} state={state} />
              )}
            </section>
            <section>
              <h3>Proposed access</h3>
              {'issuerIds' in preview.change ? (
                <LeadChangeSummary
                  value={preview.after}
                  state={state}
                  issuers={leadConfig?.issuers}
                />
              ) : (
                <AccessChangeSummary value={preview.after} state={state} />
              )}
            </section>
          </div>
          <h3>Affected actions</h3>
          {typeof (preview.impact as { baselineAffectedPeople?: number }).baselineAffectedPeople ===
            'number' && (
            <p>
              {(preview.impact as { baselineAffectedPeople: number }).baselineAffectedPeople} active
              employees in this workspace
            </p>
          )}
          <ul>
            {((preview.impact as { actions?: string[] }).actions ?? []).map(action => (
              <li key={action}>{action}</li>
            ))}
          </ul>
          {preview.warnings.map(w => (
            <p key={w} className="bo-note">
              {w}
            </p>
          ))}
          {error && (
            <p className="bo-error" role="alert">
              {error}
            </p>
          )}
        </FormDialog>
      )}
    </section>
  );
}

function LeadChangeSummary({
  value,
  state,
  issuers,
}: {
  value: unknown;
  state?: Administration;
  issuers?: LeadConfiguration['issuers'];
}) {
  if (!value) return <p>No saved assignment.</p>;
  const grant = value as LeadConfiguration['assignments'][number];
  const scope =
    state?.nodes.find(node => node.id === grant.scopeId)?.name ??
    state?.projects.find(project => project.id === grant.scopeId)?.name ??
    'Unavailable scope';
  return (
    <p>
      {state?.people.find(person => person.id === grant.personId)?.name} · Business Analytics ·{' '}
      {scope}
      {' · '}
      {grant.allIssuers
        ? 'All issuers'
        : grant.issuerIds
            .map(id => issuers?.find(issuer => issuer.id === id)?.name ?? 'Unavailable issuer')
            .join(', ')}
      {' · '}
      {grant.active ? (grant.effect === 'ALLOW' ? 'Allow' : 'Deny') : 'Inactive'}
    </p>
  );
}

function AccessChangeSummary({ value, state }: { value: unknown; state?: Administration }) {
  if (!value || typeof value !== 'object') return <p>No existing assignment.</p>;
  const labels: Record<string, string> = {
    personId: 'Person',
    bundle: 'Access profile',
    kind: 'Scope',
    scope_kind: 'Scope',
    scopeId: 'Binding',
    scope_id: 'Binding',
    person_id: 'Person',
    projectId: 'Project',
    project_id: 'Project',
    departmentId: 'Accounts/Clients',
    department_id: 'Accounts/Clients',
    name: 'Name',
    effect: 'Effect',
    active: 'State',
    enabled: 'Employee baseline',
    employeePermissions: 'Employee permissions',
    template: 'Template audience',
    learning: 'Learn & Grow',
    requests: 'Requests & Incidents',
    validUntil: 'Expires',
    valid_until: 'Expires',
    reason: 'Reason',
    issuerIds: 'Issuer coverage',
  };
  const record = value as Record<string, unknown>;
  const fields =
    record.bundle === 'BUSINESS_OPERATIONS'
      ? { ...record, issuerIds: record.issuerIds ?? [] }
      : record;
  return (
    <dl className="bo-access-summary">
      {Object.entries(fields)
        .filter(([key]) => key in labels)
        .map(([key, raw]) => {
          const resolved =
            typeof raw === 'string'
              ? (state?.people.find(p => p.id.toLowerCase() === raw.toLowerCase())?.name ??
                state?.nodes.find(n => n.id.toLowerCase() === raw.toLowerCase())?.name ??
                state?.projects.find(p => p.id.toLowerCase() === raw.toLowerCase())?.name)
              : undefined;
          const issuerCoverage =
            key === 'issuerIds' && Array.isArray(raw)
              ? raw.length
                ? raw
                    .map(
                      id =>
                        state?.issuers?.find(
                          issuer => issuer.id.toLowerCase() === String(id).toLowerCase(),
                        )?.name ?? 'Unavailable issuer',
                    )
                    .join(', ')
                : 'All issuers'
              : undefined;
          const text =
            (key === 'employeePermissions' && Array.isArray(raw)
              ? raw
                  .map(
                    code =>
                      state?.employeePermissionOptions?.find(option => option.code === code)
                        ?.label ?? String(code),
                  )
                  .join(', ')
              : undefined) ??
            issuerCoverage ??
            resolved ??
            (raw === 'BUSINESS_OPERATIONS'
              ? 'Business Analytics'
              : raw === 'SYSTEM_ADMIN'
                ? 'Admin'
                : raw === 'EMPLOYEE'
                  ? 'Employee'
                  : typeof raw === 'boolean'
                    ? raw
                      ? 'Enabled'
                      : 'Disabled'
                    : raw === null
                      ? 'None'
                      : key === 'kind' || key === 'scope_kind'
                        ? organizationKindLabel(String(raw))
                        : String(raw).replaceAll('_', ' '));
          return (
            <div key={key}>
              <dt>{labels[key]}</dt>
              <dd>{text}</dd>
            </div>
          );
        })}
    </dl>
  );
}
