import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Plus, Search, GitBranch, Check, FolderTree } from 'lucide-react';
import { authenticatedFetch } from './auth';
import { VisualTree, type TreeItem } from './VisualTree';
import { FormDialog } from './FormDialog';
import {
  organizationKindLabel,
  organizationPreviewText,
  organizationParentKind,
  organizationChildKind,
  organizationPathValid,
  type OrganizationKind,
} from './organization-labels';

type Kind = OrganizationKind;
interface OrgNode {
  id: string;
  kind: Kind;
  name: string;
  parentId: string | null;
  active: boolean;
}
interface Person {
  id: string;
  displayName: string;
  employeeCode: string;
  active: boolean;
}
interface Assignment {
  personId: string;
  teamId: string | null;
  departmentId: string | null;
  managerId: string | null;
}
interface State {
  revision: number;
  nodes: OrgNode[];
  assignments: Assignment[];
  people: Person[];
  roleNames?: Record<string, string[]>;
}
const labels: Record<Kind, string> = {
  DELIVERY_UNIT: 'Delivery unit',
  PORTFOLIO: organizationKindLabel('PORTFOLIO'),
  DEPARTMENT: organizationKindLabel('DEPARTMENT'),
  TEAM: organizationKindLabel('TEAM'),
};
const blank = (kind: Kind = 'DELIVERY_UNIT', parentId: string | null = null) => ({
  id: '',
  kind,
  name: '',
  parentId,
  active: true,
});
export function OrganizationSetup({
  actionsContainer,
  onChanged,
  onEditPerson,
  onAssignDepartment,
  roleNames,
  initialPersonId,
  endpoint = '/api/access/organization',
}: {
  actionsContainer: HTMLElement | null;
  onChanged: () => void;
  onEditPerson: (id: string) => void;
  onAssignDepartment: (id: string) => void;
  roleNames: Record<string, string[]>;
  initialPersonId?: string;
  endpoint?: string;
}) {
  const [review, setReview] = useState<{
    body: object;
    receipt: string;
    before: unknown;
    after: unknown;
    warnings: string[];
  }>();
  const [editorOpen, setEditorOpen] = useState(false);
  const [state, setState] = useState<State>();
  const [mode, setMode] = useState<'organization' | 'reporting'>('organization');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [archived, setArchived] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [form, setForm] = useState(blank());
  const [personId, setPersonId] = useState('');
  const [placementId, setPlacementId] = useState('');
  const [managerId, setManagerId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  async function read(signal?: AbortSignal) {
    const response = await authenticatedFetch(endpoint, { signal });
    if (!response.ok)
      throw new Error(
        response.status === 403
          ? 'Organization setup requires people administration permission.'
          : 'Organization could not be loaded. Please try again.',
      );
    const result: State = await response.json();
    setState(result);
    return result;
  }
  useEffect(() => {
    const controller = new AbortController();
    read(controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        setExpanded(
          new Set(
            result.nodes
              .filter(
                node =>
                  result.people.length <= 500 ||
                  node.kind === 'DELIVERY_UNIT' ||
                  node.kind === 'PORTFOLIO',
              )
              .map(node => node.id),
          ),
        );
        if (initialPersonId) {
          if (!result.people.some(person => person.id === initialPersonId))
            throw Error('This person is unavailable in current organization administration.');
          const assignments = result.assignments.filter(item => item.personId === initialPersonId);
          if (assignments.length > 1)
            throw Error(
              'This person has conflicting organization assignments. Resolve them before editing.',
            );
          const assignment = assignments[0];
          setMode('reporting');
          setPersonId(initialPersonId);
          setPlacementId(assignment?.teamId ?? assignment?.departmentId ?? '');
          setManagerId(assignment?.managerId ?? '');
          setEditorOpen(true);
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, []);
  async function save(value: object) {
    if (!state || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const body = { ...value, revision: state.revision };
      const response = await authenticatedFetch(endpoint + '/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => undefined);
      if (!response.ok || !result?.receipt)
        throw Error(result?.error?.message ?? 'Preview failed.');
      setReview({ ...result, body });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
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
      const result = await response.json().catch(() => undefined);
      if (!response.ok || !result)
        throw Error(
          result?.error?.message ?? 'Save could not be confirmed. Reload before retrying.',
        );
      await read();
      setReview(undefined);
      setEditorOpen(false);
      setNotice('Reporting and membership saved and audited.');
      onChanged();
    } catch (err) {
      setReview(undefined);
      setError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setBusy(false);
    }
  }
  function choose(node: OrgNode) {
    setSelected(node.id);
    setForm({ ...node });
    setNotice('');
  }
  function add(kind: Kind, parentId: string | null = null) {
    setEditorOpen(true);
    setError('');
    setSelected(undefined);
    setForm(blank(kind, parentId));
    setNotice('');
  }
  function selectPerson(id: string) {
    setPersonId(id);
    const assignment = state?.assignments.find(item => item.personId === id);
    setPlacementId(assignment?.teamId ?? assignment?.departmentId ?? '');
    setManagerId(assignment?.managerId ?? '');
    setExpanded(current => new Set([...current, id, ...lineage(id).map(person => person.id)]));
    setNotice('');
  }
  function lineage(id: string): Person[] {
    if (!state) return [];
    const result: Person[] = [];
    const seen = new Set([id]);
    let cursor = id;
    while (result.length < 200) {
      const next = state.assignments.find(item => item.personId === cursor)?.managerId;
      if (!next || seen.has(next)) break;
      const person = state.people.find(item => item.id === next);
      if (!person) break;
      seen.add(next);
      result.push(person);
      cursor = next;
    }
    return result;
  }
  if (!state)
    return (
      <section className="profile-panel" aria-live="polite">
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button
              className="secondary-button"
              onClick={() => {
                setError('');
                read().catch(err => setError(err.message));
              }}
            >
              Retry
            </button>
          </>
        ) : (
          <p>Loading your organization…</p>
        )}
      </section>
    );
  const query = search.trim().toLowerCase();
  const placement = state.nodes.find(node => node.id === placementId);
  const placementValid = Boolean(
    placement &&
    (placement.kind === 'DEPARTMENT' || placement.kind === 'TEAM') &&
    organizationPathValid(state.nodes, placement.id),
  );
  const visible = state.nodes.filter(node => archived || node.active);
  const visibleById = new Map(visible.map(node => [node.id, node]));
  const peopleById = new Map(state.people.map(person => [person.id, person]));
  const assignedPeople = new Map<string, string[]>();
  const placedPeople = new Set<string>();
  const reportsByManager = new Map<string, Person[]>();
  const managersByPerson = new Map<string, string[]>();
  const firstAssignmentByPerson = new Map<string, Assignment>();
  const matchingPeople = new Set(
    state.people
      .filter(person =>
        `${person.displayName} ${person.employeeCode}`.toLowerCase().includes(query),
      )
      .map(person => person.id),
  );
  const matchingNodes = new Set<string>();
  const includeAncestors = (id: string) => {
    let current = visibleById.get(id);
    while (current && !matchingNodes.has(current.id)) {
      matchingNodes.add(current.id);
      current = current.parentId ? visibleById.get(current.parentId) : undefined;
    }
  };
  for (const node of visible) {
    if (node.name.toLowerCase().includes(query)) includeAncestors(node.id);
  }
  for (const assignment of state.assignments) {
    if (!firstAssignmentByPerson.has(assignment.personId))
      firstAssignmentByPerson.set(assignment.personId, assignment);
    const report = peopleById.get(assignment.personId);
    if (assignment.managerId && report) {
      const reports = reportsByManager.get(assignment.managerId) ?? [];
      reports.push(report);
      reportsByManager.set(assignment.managerId, reports);
      const managers = managersByPerson.get(report.id) ?? [];
      managers.push(assignment.managerId);
      managersByPerson.set(report.id, managers);
    }
    const id = assignment.teamId || assignment.departmentId;
    if (!id || !peopleById.has(assignment.personId)) continue;
    placedPeople.add(assignment.personId);
    if (!visibleById.has(id)) continue;
    const people = assignedPeople.get(id) ?? [];
    people.push(assignment.personId);
    assignedPeople.set(id, people);
    if (matchingPeople.has(assignment.personId)) includeAncestors(id);
  }
  const matches = (node: OrgNode) => matchingNodes.has(node.id);
  const teamPath = (id: string) => {
    const names: string[] = [];
    let node = state.nodes.find(item => item.id === id);
    const seen = new Set<string>();
    while (node && !seen.has(node.id)) {
      seen.add(node.id);
      names.unshift(node.name);
      node = state.nodes.find(item => item.id === node?.parentId);
    }
    return names.join(' / ');
  };
  const activePeople = state.people.filter(person => person.active);
  const direct = state.assignments
    .filter(item => item.teamId === selected || item.departmentId === selected)
    .map(item => peopleById.get(item.personId))
    .filter((person): person is Person => Boolean(person));
  const descendants = (id: string): number =>
    state.nodes
      .filter(node => node.parentId === id && node.active)
      .reduce((count, node) => count + 1 + descendants(node.id), 0);
  const reports = (id: string) => reportsByManager.get(id) ?? [];
  const matchingReportingPeople = new Set(matchingPeople);
  const pendingMatches = [...matchingPeople];
  for (let index = 0; index < pendingMatches.length; index++) {
    for (const manager of managersByPerson.get(pendingMatches[index]) ?? []) {
      if (!peopleById.has(manager) || matchingReportingPeople.has(manager)) continue;
      matchingReportingPeople.add(manager);
      pendingMatches.push(manager);
    }
  }
  const personMatches = (person: Person) => matchingReportingPeople.has(person.id);
  const graphItems: TreeItem[] =
    mode === 'organization'
      ? visible.filter(matches).map(node => ({
          id: node.id,
          label: node.name,
          detail: labels[node.kind],
          children:
            !query && !expanded.has(node.id)
              ? []
              : [
                  ...visible
                    .filter(child => child.parentId === node.id)
                    .filter(matches)
                    .map(child => child.id),
                  ...(assignedPeople.get(node.id) ?? []).filter(
                    id => node.name.toLowerCase().includes(query) || matchingPeople.has(id),
                  ),
                ],
        }))
      : state.people
          .filter(person => personMatches(person))
          .map(person => ({
            id: person.id,
            label: person.displayName,
            detail: (state.roleNames ?? roleNames)[person.id]?.join(', ') || person.employeeCode,
            person: true,
            children:
              !query && !expanded.has(person.id)
                ? []
                : reports(person.id)
                    .filter(child => personMatches(child))
                    .map(child => child.id),
          }));
  const unplacedMatches = query ? [...matchingPeople].filter(id => !placedPeople.has(id)) : [];
  if (mode === 'organization')
    for (const person of state.people.filter(
      person => placedPeople.has(person.id) || unplacedMatches.includes(person.id),
    ))
      graphItems.push({
        id: person.id,
        label: person.displayName,
        detail: (state.roleNames ?? roleNames)[person.id]?.join(', ') || person.employeeCode,
        person: true,
        children: [],
      });
  const roots =
    mode === 'organization'
      ? [
          ...visible
            .filter(node => !node.parentId)
            .filter(matches)
            .map(node => node.id),
          ...unplacedMatches,
        ]
      : state.people
          .filter(person => !firstAssignmentByPerson.get(person.id)?.managerId)
          .filter(person => personMatches(person))
          .map(person => person.id);
  const selectGraph = (id: string) => {
    const node = state.nodes.find(item => item.id === id);
    if (node) choose(node);
    else {
      setMode('reporting');
      selectPerson(id);
    }
  };
  const editGraph = (id: string) => {
    if (state.people.some(person => person.id === id)) onEditPerson(id);
    else {
      selectGraph(id);
      setError('');
      setEditorOpen(true);
    }
  };
  const chain = personId ? lineage(personId) : [];
  const missingPortfolios = state.nodes.filter(
    node =>
      node.kind === 'DEPARTMENT' &&
      !state.nodes.some(parent => parent.id === node.parentId && parent.kind === 'PORTFOLIO'),
  );
  return (
    <div className="organization-setup">
      {review && (
        <FormDialog
          title="Preview reporting & membership"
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
                Confirm & save
              </button>
            </>
          }
        >
          <h3>Before</h3>
          <pre>{organizationPreviewText(review.before)}</pre>
          <h3>After</h3>
          <pre>{organizationPreviewText(review.after)}</pre>
          {review.warnings.map(message => (
            <p key={message}>{message}</p>
          ))}
        </FormDialog>
      )}
      {actionsContainer &&
        createPortal(
          <div className="org-toolbar">
            <div className="org-view-switch" role="group" aria-label="Hierarchy view">
              <button
                aria-pressed={mode === 'organization'}
                onClick={() => setMode('organization')}
              >
                <FolderTree size={17} />
                Organization
              </button>
              <button
                aria-pressed={mode === 'reporting'}
                onClick={() => {
                  setMode('reporting');
                  if (state.people.length <= 500)
                    setExpanded(
                      current => new Set([...current, ...state.people.map(person => person.id)]),
                    );
                }}
              >
                <GitBranch size={17} />
                Reporting lines
              </button>
            </div>
            {mode === 'reporting' && (
              <button
                className="admin-primary"
                disabled={busy}
                onClick={() => {
                  setPersonId('');
                  setPlacementId('');
                  setManagerId('');
                  setError('');
                  setEditorOpen(true);
                }}
              >
                Assign person
              </button>
            )}
            {mode === 'organization' && (
              <button
                className="admin-primary"
                disabled={busy}
                onClick={() => {
                  add('DELIVERY_UNIT');
                  requestAnimationFrame(() =>
                    document.querySelector<HTMLInputElement>('#organization-editor input')?.focus(),
                  );
                }}
              >
                <Plus size={17} />
                Add organization unit
              </button>
            )}
          </div>,
          actionsContainer,
        )}
      {error && (
        <div className="access-message" role="alert">
          {error}
          <button
            className="secondary-button"
            onClick={() =>
              read()
                .then(() => setError(''))
                .catch(err => setError(err.message))
            }
          >
            Reload organization
          </button>
        </div>
      )}
      {notice && (
        <p className="org-success" role="status">
          <Check size={17} />
          {notice}
        </p>
      )}
      <div className="org-layout visual-layout">
        <section className="profile-panel org-tree-panel">
          <div className="panel-title">
            <div>
              <h2>{mode === 'organization' ? 'Organization tree' : 'Reporting tree'}</h2>
              <p>
                {mode === 'organization'
                  ? 'Delivery unit → Portfolio/Division → Accounts/Clients → Project.'
                  : 'Select a person to view their reporting line.'}
              </p>
            </div>
          </div>
          <label className="org-search">
            <Search size={17} />
            <input
              aria-label="Search hierarchy"
              placeholder={
                mode === 'organization'
                  ? 'Find a person, employee ID, or organization unit'
                  : 'Find a person or employee ID'
              }
              value={search}
              onChange={event => setSearch(event.target.value)}
            />
          </label>
          <div className="org-tree-tools">
            <button
              onClick={() =>
                setExpanded(
                  new Set([
                    ...state.nodes.map(node => node.id),
                    ...state.people.map(person => person.id),
                  ]),
                )
              }
            >
              Expand all
            </button>
            <button onClick={() => setExpanded(new Set())}>Collapse all</button>
            {mode === 'organization' && (
              <label>
                <input
                  type="checkbox"
                  checked={archived}
                  onChange={event => setArchived(event.target.checked)}
                />
                Show archived
              </label>
            )}
          </div>
          <VisualTree
            items={graphItems}
            roots={roots}
            selected={mode === 'organization' ? selected : personId}
            fitOnSearch={query}
            onSelect={selectGraph}
            onEdit={editGraph}
          />
        </section>
        <div className="org-detail-column">
          {mode === 'organization' && missingPortfolios.length > 0 && (
            <p className="access-message" role="status">
              {missingPortfolios.length} existing accounts/clients need approved Portfolio/Division
              mapping. Records and grants have been preserved. Edit each branch to choose its
              portfolio before using its placement.
            </p>
          )}
          {selected && mode === 'organization' && (
            <section className="profile-panel">
              <div className="panel-title">
                <h2>{form.name}</h2>
                <button
                  className="secondary-button"
                  onClick={() => {
                    setError('');
                    setEditorOpen(true);
                  }}
                >
                  Edit branch
                </button>
              </div>
              <p>{labels[form.kind]}</p>
            </section>
          )}
          {personId && mode === 'reporting' && (
            <section className="profile-panel">
              <div className="panel-title">
                <h2>{state.people.find(person => person.id === personId)?.displayName}</h2>
                <button
                  className="secondary-button"
                  onClick={() => {
                    setError('');
                    setEditorOpen(true);
                  }}
                >
                  Edit reporting
                </button>
              </div>
              <section className="org-chain">
                <h3>Saved reporting chain</h3>
                {chain.length ? (
                  <ol>
                    {chain.map((person, index) => (
                      <li key={person.id}>
                        <span>Reporting level {index + 1}</span>
                        <strong>{person.displayName}</strong>
                        <small>
                          {person.active ? person.employeeCode : 'Suspended — review required'}
                        </small>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p>No reporting manager assigned.</p>
                )}
              </section>
            </section>
          )}
          {mode === 'organization' ? (
            <>
              {editorOpen && !review && (
                <FormDialog
                  title={form.id ? 'Edit branch' : 'Create ' + labels[form.kind].toLowerCase()}
                  busy={busy}
                  onClose={() => setEditorOpen(false)}
                  message={error && <p role="alert">{error}</p>}
                  footer={
                    <>
                      <button
                        className="secondary-button"
                        disabled={busy}
                        onClick={() => setEditorOpen(false)}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        form="organization-editor"
                        className="microsoft-button"
                        disabled={busy}
                      >
                        {busy ? 'Saving…' : form.id ? 'Save branch' : 'Create branch'}
                      </button>
                    </>
                  }
                >
                  {' '}
                  <form
                    noValidate
                    id="organization-editor"
                    className="profile-panel access-form org-node-form"
                    onSubmit={event => {
                      event.preventDefault();
                      const name = form.name.trim();
                      if (!name) {
                        setError(`Enter a name for this ${labels[form.kind].toLowerCase()}.`);
                        return;
                      }
                      if (form.kind !== 'DELIVERY_UNIT' && !form.parentId) {
                        setError(
                          `Choose a parent ${organizationKindLabel(organizationParentKind[form.kind]!).toLowerCase()} first.`,
                        );
                        return;
                      }
                      void save({
                        kind: 'node',
                        type: form.kind,
                        id: form.id || undefined,
                        name,
                        parentId: form.parentId,
                        active: form.active,
                      });
                    }}
                  >
                    <fieldset className="form-dialog-fields" disabled={busy}>
                      <label>
                        Level
                        <select
                          disabled={Boolean(form.id)}
                          value={form.kind}
                          onChange={event => {
                            const kind = event.target.value as Kind;
                            const parentKind = organizationParentKind[kind];
                            const parentValid =
                              Boolean(form.parentId) &&
                              state.nodes.some(
                                node =>
                                  node.id === form.parentId &&
                                  node.kind === parentKind &&
                                  organizationPathValid(state.nodes, node.id),
                              );
                            setError('');
                            setForm({
                              ...form,
                              kind,
                              parentId:
                                kind === 'DELIVERY_UNIT'
                                  ? null
                                  : parentValid
                                    ? form.parentId
                                    : null,
                            });
                          }}
                        >
                          {Object.entries(labels).map(([kind, label]) => (
                            <option key={kind} value={kind}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        {labels[form.kind]} name
                        <input
                          required
                          maxLength={100}
                          placeholder={`Enter ${labels[form.kind].toLowerCase()} name`}
                          value={form.name}
                          onChange={event => setForm({ ...form, name: event.target.value })}
                        />
                      </label>
                      {form.kind !== 'DELIVERY_UNIT' && (
                        <label>
                          Parent{' '}
                          {organizationKindLabel(organizationParentKind[form.kind]!).toLowerCase()}
                          <select
                            required
                            value={form.parentId ?? ''}
                            onChange={event =>
                              setForm({ ...form, parentId: event.target.value || null })
                            }
                          >
                            <option value="">Choose parent</option>
                            {form.parentId &&
                              !state.nodes.some(
                                node =>
                                  node.id === form.parentId &&
                                  node.kind === organizationParentKind[form.kind] &&
                                  organizationPathValid(state.nodes, node.id),
                              ) && (
                                <option value={form.parentId} disabled>
                                  {state.nodes.find(node => node.id === form.parentId)?.name ??
                                    'Existing parent'}{' '}
                                  · Needs mapping
                                </option>
                              )}
                            {state.nodes
                              .filter(
                                node =>
                                  organizationPathValid(state.nodes, node.id) &&
                                  node.kind === organizationParentKind[form.kind],
                              )
                              .map(node => (
                                <option key={node.id} value={node.id}>
                                  {node.name}
                                  {node.parentId
                                    ? ` · ${state.nodes.find(parent => parent.id === node.parentId)?.name ?? ''}`
                                    : ''}
                                </option>
                              ))}
                          </select>
                        </label>
                      )}
                      <label className="access-check">
                        <input
                          type="checkbox"
                          checked={form.active}
                          onChange={event => setForm({ ...form, active: event.target.checked })}
                        />
                        Active branch
                      </label>
                      {form.id && (
                        <div className="org-selected-actions">
                          {form.kind === 'DEPARTMENT' && (
                            <button
                              type="button"
                              className="secondary-button"
                              onClick={() => onAssignDepartment(form.id)}
                            >
                              Assign roles
                            </button>
                          )}
                          <span>
                            {form.kind === 'TEAM'
                              ? `${direct.length} people assigned`
                              : `${descendants(form.id)} active branches below · ${direct.length} people directly assigned`}
                          </span>
                          {form.kind !== 'TEAM' && (
                            <button
                              className="secondary-button"
                              type="button"
                              onClick={() => add(organizationChildKind[form.kind]!, form.id)}
                            >
                              <Plus size={15} />
                              Add {labels[organizationChildKind[form.kind]!].toLowerCase()}
                            </button>
                          )}
                        </div>
                      )}
                    </fieldset>
                  </form>
                </FormDialog>
              )}
              {selected && (form.kind === 'DEPARTMENT' || form.kind === 'TEAM') && (
                <section className="profile-panel">
                  <h2>People directly in this {labels[form.kind].toLowerCase()}</h2>
                  {direct.length ? (
                    <ul className="org-team-people">
                      {direct.map(person => (
                        <li key={person.id}>
                          <button
                            onClick={() => {
                              setMode('reporting');
                              selectPerson(person.id);
                            }}
                          >
                            <strong>{person.displayName}</strong>
                            <span>
                              {person.employeeCode}
                              <ChevronRight size={15} />
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>No people assigned yet.</p>
                  )}
                  <button
                    className="secondary-button"
                    onClick={() => {
                      setMode('reporting');
                      setPlacementId(selected);
                      setPersonId('');
                      setManagerId('');
                      setError('');
                      setEditorOpen(true);
                    }}
                  >
                    Assign a person
                  </button>
                </section>
              )}
            </>
          ) : (
            editorOpen &&
            !review && (
              <FormDialog
                title="Reporting & membership"
                busy={busy}
                onClose={() => setEditorOpen(false)}
                message={error && <p role="alert">{error}</p>}
                footer={
                  <>
                    {personId && (
                      <button
                        className="secondary-button"
                        disabled={busy}
                        onClick={() => onEditPerson(personId)}
                      >
                        Edit roles
                      </button>
                    )}
                    <button
                      className="secondary-button"
                      disabled={busy}
                      onClick={() => setEditorOpen(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      form="reporting-editor"
                      className="microsoft-button"
                      disabled={busy || !personId}
                    >
                      {busy ? 'Checking…' : 'Preview assignment'}
                    </button>
                  </>
                }
              >
                <form
                  noValidate
                  id="reporting-editor"
                  className="profile-panel access-form"
                  onSubmit={event => {
                    event.preventDefault();
                    if (placementId && !placementValid) {
                      setError(
                        'Resolve the existing placement mapping or explicitly choose no account/client or project before previewing.',
                      );
                      return;
                    }
                    void save({
                      kind: 'assignment',
                      personId,
                      teamId:
                        state.nodes.find(node => node.id === placementId)?.kind === 'TEAM'
                          ? placementId
                          : null,
                      departmentId:
                        state.nodes.find(node => node.id === placementId)?.kind === 'DEPARTMENT'
                          ? placementId
                          : null,
                      managerId: managerId || null,
                    });
                  }}
                >
                  <fieldset className="form-dialog-fields" disabled={busy}>
                    <label>
                      Person
                      <select
                        required
                        value={personId}
                        onChange={event => selectPerson(event.target.value)}
                      >
                        <option value="">Choose a person</option>
                        {activePeople.map(person => (
                          <option key={person.id} value={person.id}>
                            {person.displayName} · {person.employeeCode}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Accounts/Clients or project
                      <select
                        value={placementId}
                        onChange={event => setPlacementId(event.target.value)}
                      >
                        <option value="">No account/client or project assigned</option>
                        {placementId && !placementValid && (
                          <option value={placementId} disabled>
                            {state.nodes.find(node => node.id === placementId)?.name ??
                              'Existing placement'}{' '}
                            · Needs mapping
                          </option>
                        )}
                        {state.nodes
                          .filter(
                            node =>
                              (node.kind === 'DEPARTMENT' || node.kind === 'TEAM') &&
                              organizationPathValid(state.nodes, node.id),
                          )
                          .map(node => (
                            <option key={node.id} value={node.id}>
                              {teamPath(node.id)} · {labels[node.kind]}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Direct reporting manager
                      <select
                        value={managerId}
                        onChange={event => setManagerId(event.target.value)}
                      >
                        <option value="">No reporting manager</option>
                        {activePeople
                          .filter(
                            person =>
                              person.id !== personId &&
                              !lineage(person.id).some(manager => manager.id === personId),
                          )
                          .map(person => (
                            <option key={person.id} value={person.id}>
                              {person.displayName} · {person.employeeCode}
                            </option>
                          ))}
                      </select>
                    </label>
                    <p className="access-help">
                      This is a single organization placement. Business project memberships are
                      managed separately and can include multiple projects.
                    </p>
                    <p className="access-help">
                      Choose the person they report to directly. Higher reporting levels follow that
                      manager’s own reporting line.
                    </p>
                  </fieldset>
                </form>
              </FormDialog>
            )
          )}
        </div>
      </div>
    </div>
  );
}
