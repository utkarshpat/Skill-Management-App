import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExcelBulkActions } from './ExcelBulkActions';
import { Plus, Search, BookOpen } from 'lucide-react';
import { authenticatedFetch } from './auth';
import { FormDialog } from './FormDialog';
import { CommonProficiency } from './CommonProficiency';
import { AskCatalogueGenie } from './AskCatalogueGenie';
import {
  CatalogueCertificationPicker,
  type CatalogueCertification,
} from './CatalogueCertificationPicker';
import './catalogue.css';
import { commonLevels, displayProficiencyName } from './proficiency';
import { useSearchParams } from 'react-router';
import { readApiResponse } from './api-response';
import { BusinessWorkflows } from './business/BusinessWorkflows';
import { DomainExperienceCatalogue } from './DomainExperience';
import type { BusinessContext } from './business/business-model';
import './business/business.css';

export function SkillCatalogue({
  actionsContainer,
  onChanged,
  amendmentsAllowed = false,
  experienceCatalogueAllowed = false,
  experienceRequestsAllowed = false,
}: {
  actionsContainer: HTMLElement | null;
  onChanged?: () => void;
  amendmentsAllowed?: boolean;
  experienceCatalogueAllowed?: boolean;
  experienceRequestsAllowed?: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const amendments =
    amendmentsAllowed && ['amendments', 'certifications'].includes(params.get('tab') ?? '');
  const certifications = params.get('tab') === 'certifications';
  const experience = params.get('tab') === 'experience' && experienceCatalogueAllowed;
  const [context, setContext] = useState<BusinessContext>();
  const [contextError, setContextError] = useState('');
  const [contextAttempt, setContextAttempt] = useState(0);
  useEffect(() => {
    if (!amendmentsAllowed) {
      setContext(undefined);
      setContextError('');
      return;
    }
    let controller: AbortController | undefined;
    const refreshContext = () => {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      setContextError('');
      authenticatedFetch('/api/business/context', { signal })
        .then(response =>
          readApiResponse<BusinessContext>(response, 'Catalogue amendments are unavailable.'),
        )
        .then(current => {
          if (!signal.aborted) setContext(current);
        })
        .catch(error => {
          if (!signal.aborted) {
            setContext(undefined);
            setContextError(error.message);
          }
        });
    };
    refreshContext();
    window.addEventListener('workspace-access-updated', refreshContext);
    return () => {
      controller?.abort();
      window.removeEventListener('workspace-access-updated', refreshContext);
    };
  }, [amendmentsAllowed, contextAttempt]);
  const amendmentError =
    context && !context.canAmend && !context.canApprove
      ? 'Catalogue amendment access is not assigned.'
      : contextError;
  return (
    <>
      {(amendmentsAllowed || experienceCatalogueAllowed) && (
        <nav className="bo-tabs catalogue-section-tabs" aria-label="Catalogue sections">
          <button
            aria-current={!amendments && !experience ? 'page' : undefined}
            onClick={() => {
              const next = new URLSearchParams(params);
              next.delete('tab');
              next.delete('draftTicket');
              setParams(next);
            }}
          >
            Skills
          </button>
          {amendmentsAllowed && (
            <button
              aria-current={certifications ? 'page' : undefined}
              onClick={() => {
                const next = new URLSearchParams(params);
                next.set('tab', 'certifications');
                next.delete('request');
                setParams(next);
              }}
            >
              Certifications
            </button>
          )}
          {experienceCatalogueAllowed && (
            <button
              aria-current={experience ? 'page' : undefined}
              onClick={() => setParams({ tab: 'experience' })}
            >
              Domains & industries
            </button>
          )}
          {amendmentsAllowed && (
            <button
              className="catalogue-amendment-tab"
              aria-current={amendments && !certifications ? 'page' : undefined}
              onClick={() => {
                const next = new URLSearchParams(params);
                next.set('tab', 'amendments');
                setParams(next);
              }}
            >
              Amendments
            </button>
          )}
        </nav>
      )}
      {experience ? (
        <DomainExperienceCatalogue />
      ) : amendments ? (
        amendmentError ? (
          <div role="alert" className="access-message">
            {amendmentError}
            <button
              className="secondary-button"
              onClick={() => setContextAttempt(value => value + 1)}
            >
              Retry
            </button>
          </div>
        ) : context ? (
          <CatalogueAmendments
            experienceCatalogueAllowed={experienceCatalogueAllowed}
            experienceRequestsAllowed={experienceRequestsAllowed}
            key={certifications ? 'certifications' : 'amendments'}
            certifications={certifications}
            context={context}
          />
        ) : (
          <p role="status">Loading catalogue amendments…</p>
        )
      ) : (
        <SkillDefinitions
          actionsContainer={actionsContainer}
          onChanged={onChanged}
          certificationAccess={amendmentsAllowed ? context : undefined}
        />
      )}
    </>
  );
}

function CatalogueAmendments({
  certifications,
  context,
  experienceCatalogueAllowed,
  experienceRequestsAllowed,
}: {
  certifications: boolean;
  context: BusinessContext;
  experienceCatalogueAllowed: boolean;
  experienceRequestsAllowed: boolean;
}) {
  const [workbookRevision, setWorkbookRevision] = useState(0);
  return (
    <div className="bo-page">
      {certifications && context.canApprove && (
        <ExcelBulkActions
          kind="catalogue"
          showImport
          onImported={() => setWorkbookRevision(value => value + 1)}
        />
      )}
      <BusinessWorkflows
        key={workbookRevision}
        context={context}
        view="amendments"
        catalogueMode={certifications}
        experienceCatalogueAllowed={experienceCatalogueAllowed}
        experienceRequestsAllowed={experienceRequestsAllowed}
      />
    </div>
  );
}

interface Level {
  rank: number;
  name: string;
  description: string;
}
interface Skill {
  skillType?: 'TECHNICAL' | 'FUNCTIONAL';
  vendor?: string | null;
  relatedCertifications?: CatalogueCertification[];
  businessCode?: string | null;
  definitionRevision?: number;
  id?: string;
  name: string;
  category: string;
  description: string;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  levels: Level[];
}
interface State {
  revision: number;
  canManage: boolean;
  total: number;
  page: number;
  pageSize: number;
  skills: Skill[];
}
const blank = (): Skill => ({
  skillType: 'TECHNICAL',
  name: '',
  category: '',
  description: '',
  status: 'DRAFT',
  levels: commonLevels(),
  relatedCertifications: [],
});
async function responseBody(response: Response) {
  const body = await response.json().catch(() => undefined);
  if (!response.ok)
    throw new Error(
      body?.error?.message ??
        (response.status === 403
          ? 'Skill catalogue permission is not assigned.'
          : response.status === 401
            ? 'Sign in to view the catalogue.'
            : 'The catalogue could not be loaded. Please try again.'),
    );
  return body as State;
}
function SkillDefinitions({
  actionsContainer,
  onChanged,
  certificationAccess,
}: {
  actionsContainer: HTMLElement | null;
  onChanged?: () => void;
  certificationAccess?: BusinessContext;
}) {
  const [params, setParams] = useSearchParams();

  const [state, setState] = useState<State>(),
    [search, setSearch] = useState(''),
    [status, setStatus] = useState(''),
    [skillType, setSkillType] = useState(''),
    [page, setPage] = useState(1),
    [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState<Skill>(),
    [draftRevision, setDraftRevision] = useState(0),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const [editorPage, setEditorPage] = useState(0);
  const query = new URLSearchParams({
    search,
    status,
    page: String(page),
    ...(skillType ? { skillType } : {}),
  }).toString();
  const requestedSearch = useRef(search);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    const timer = setTimeout(
      () => {
        requestedSearch.current = search;
        authenticatedFetch('/api/skills?' + query, { signal: controller.signal })
          .then(responseBody)
          .then(body => {
            if (!controller.signal.aborted) setState(body);
          })
          .catch(err => {
            if (!controller.signal.aborted) setError(err.message);
          })
          .finally(() => {
            if (!controller.signal.aborted) setLoading(false);
          });
      },
      search === requestedSearch.current ? 0 : 200,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [search, query, attempt]);
  function create() {
    if (!state?.canManage) return;
    setEditorPage(0);
    setError('');
    setDraft(blank());
    setDraftRevision(state.revision);
    setNotice('');
    requestAnimationFrame(() => nameInput.current?.focus());
  }
  function choose(skill: Skill) {
    setEditorPage(0);
    setDraft({
      ...structuredClone(skill),
      ...(state?.canManage ? { levels: commonLevels() } : {}),
    });
    setDraftRevision(state!.revision);
    setError('');
    setNotice('');
  }
  async function save(nextStatus: Skill['status'] = draft?.status ?? 'DRAFT') {
    if (!draft || !state?.canManage || busy) return;
    if (
      !draft.name.trim() ||
      (draft.skillType === 'FUNCTIONAL' ? !draft.vendor?.trim() : !draft.category.trim())
    ) {
      setError(
        draft.skillType === 'FUNCTIONAL'
          ? 'Enter a skill name and vendor.'
          : 'Enter a skill name and category.',
      );
      if (!draft.name.trim()) nameInput.current?.focus();
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    let saved = false;
    try {
      await responseBody(
        await authenticatedFetch('/api/skills', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...draft,
            status: nextStatus,
            levels: commonLevels(),
            relatedCertificationIds: (draft.relatedCertifications ?? []).map(c => c.id),
            revision: draftRevision,
          }),
        }),
      );
      saved = true;
      setDraft(undefined);
      setNotice('Skill saved.');
      onChanged?.();
      const fresh = await responseBody(await authenticatedFetch('/api/skills?' + query));
      setState(fresh);
    } catch (err) {
      setError(
        (saved ? 'The skill was saved, but refreshing failed. ' : '') +
          (err instanceof Error ? err.message : 'The skill could not be saved.'),
      );
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (params.get('add') !== 'skill' || !state || loading) return;
    if (state.canManage) create();
    const next = new URLSearchParams(params);
    next.delete('add');
    setParams(next, { replace: true });
  }, [params, state, loading, setParams]);
  const actions = (
    <>
      {state && certificationAccess?.canApprove && (
        <ExcelBulkActions
          kind="catalogue"
          showImport
          filter={'?' + new URLSearchParams({ search, status, skillType })}
          onImported={() => setAttempt(value => value + 1)}
        />
      )}
      {state?.canManage && (
        <button className="admin-primary" disabled={busy || loading} onClick={create}>
          <Plus size={17} />
          Add skill
        </button>
      )}
      {(certificationAccess?.canApprove || certificationAccess?.canAmend) && (
        <button
          className="secondary-button"
          onClick={() => {
            const next = new URLSearchParams(params);
            next.set('tab', 'certifications');
            next.set('add', 'certification');
            setParams(next);
          }}
        >
          {certificationAccess?.canApprove ? 'Add certification' : 'Request certification'}
        </button>
      )}
    </>
  );
  return (
    <>
      {actionsContainer ? createPortal(actions, actionsContainer) : actions}
      {error && (
        <div className="access-message" role="alert">
          {error}
          <button
            className="secondary-button"
            disabled={busy}
            onClick={() => setAttempt(value => value + 1)}
          >
            Reload catalogue
          </button>
        </div>
      )}
      {notice && (
        <p className="access-message" role="status">
          {notice}
        </p>
      )}
      <div className="catalogue-layout">
        <section className="profile-panel catalogue-list" aria-label="Skill catalogue">
          <div className="catalogue-filters">
            <label className="list-search">
              <Search size={16} aria-hidden="true" />
              <input
                disabled={busy}
                aria-label="Search skills"
                placeholder="Skill, category or vendor…"
                maxLength={100}
                value={search}
                onChange={event => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
              />
            </label>
            <label className="department-filter">
              Skill type
              <select
                disabled={busy}
                value={skillType}
                onChange={event => {
                  setSkillType(event.target.value);
                  setPage(1);
                }}
              >
                <option value="">All types</option>
                <option value="TECHNICAL">Technical</option>
                <option value="FUNCTIONAL">Functional</option>
              </select>
            </label>
            {state?.canManage && (
              <label className="department-filter">
                Status
                <select
                  disabled={busy}
                  value={status}
                  onChange={event => {
                    setStatus(event.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">All skills</option>
                  <option value="DRAFT">Draft</option>
                  <option value="PUBLISHED">Published</option>
                  <option value="ARCHIVED">Archived</option>
                </select>
              </label>
            )}
          </div>
          {loading && <p role="status">Loading skills…</p>}
          {!loading && state && !state.skills.length && (
            <div className="catalogue-empty">
              <BookOpen size={26} aria-hidden="true" />
              <h2>
                {search || status || skillType
                  ? 'No matching skills'
                  : state.canManage
                    ? 'Your catalogue is ready'
                    : 'No published skills yet'}
              </h2>
              <p>
                {search || status || skillType
                  ? 'Try another search or filter.'
                  : state.canManage
                    ? 'Create a skill and define its proficiency levels.'
                    : 'Published skills will appear here.'}
              </p>
              <AskCatalogueGenie kind="skill" search={search} />
            </div>
          )}
          {!!state?.skills.length && (
            <div className="audit-scroll">
              <table className="catalogue-table">
                <thead>
                  <tr>
                    <th scope="col">Skill</th>
                    <th scope="col">Category</th>
                    {state.canManage && <th scope="col">Status</th>}
                  </tr>
                </thead>
                <tbody>
                  {state.skills.map(skill => (
                    <tr key={skill.id} className={draft?.id === skill.id ? 'selected' : ''}>
                      <th scope="row">
                        <button
                          className="catalogue-open"
                          disabled={busy || loading}
                          aria-pressed={draft?.id === skill.id}
                          onClick={() => choose(skill)}
                        >
                          {skill.name}
                        </button>
                        {skill.businessCode && (
                          <small className="access-help">{skill.businessCode}</small>
                        )}
                      </th>
                      <td>
                        {[skill.category, skill.skillType === 'FUNCTIONAL' && skill.vendor]
                          .filter(Boolean)
                          .join(' · ')}
                      </td>
                      {state.canManage && (
                        <td>
                          <span className={'skill-status ' + skill.status.toLowerCase()}>
                            {skill.status[0] + skill.status.slice(1).toLowerCase()}
                          </span>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {state && state.total > 0 && (
            <div className="catalogue-pagination">
              <span>
                {state.total} skills · Page {state.page} of{' '}
                {Math.ceil(state.total / state.pageSize)}
              </span>
              <button
                className="secondary-button"
                disabled={busy || loading || page <= 1}
                onClick={() => setPage(value => value - 1)}
              >
                Previous
              </button>
              <button
                className="secondary-button"
                disabled={busy || loading || page * state.pageSize >= state.total}
                onClick={() => setPage(value => value + 1)}
              >
                Next
              </button>
            </div>
          )}
        </section>
        {draft && (
          <FormDialog
            readOnly={!state?.canManage}
            title={
              state?.canManage
                ? draft.id
                  ? 'Edit catalogue skill'
                  : 'Add catalogue skill'
                : draft.name
            }
            className="catalogue-editor"
            subtitle={
              state?.canManage
                ? 'Define the skill once. Employees claim their own proficiency and supporting certifications separately.'
                : undefined
            }
            busy={busy}
            onClose={() => setDraft(undefined)}
            formId={state?.canManage ? 'skill-editor' : undefined}
            onSubmit={() => void save('PUBLISHED')}
            page={editorPage}
            onPageChange={setEditorPage}
            message={error && <p role="alert">{error}</p>}
            footer={
              state?.canManage ? (
                <>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busy}
                    onClick={() => setDraft(undefined)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busy || loading}
                    onClick={() => void save('DRAFT')}
                  >
                    Save draft
                  </button>
                  {draft.id && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busy || loading}
                      onClick={() => void save('ARCHIVED')}
                    >
                      Archive skill
                    </button>
                  )}
                  <button
                    type="submit"
                    form="skill-editor"
                    className="primary-button"
                    disabled={busy || loading}
                  >
                    {busy ? 'Saving…' : 'Publish skill'}
                  </button>
                </>
              ) : undefined
            }
            pages={
              state?.canManage
                ? [
                    {
                      label: 'Skill details',
                      content: (
                        <>
                          <div className="dialog-field-grid">
                            <label>
                              Skill name
                              <input
                                ref={nameInput}
                                required
                                maxLength={100}
                                placeholder="e.g. Oracle HCM"
                                value={draft.name}
                                onChange={event => setDraft({ ...draft, name: event.target.value })}
                              />
                            </label>
                            <label>
                              Skill type
                              <select
                                value={draft.skillType ?? 'TECHNICAL'}
                                onChange={event =>
                                  setDraft({
                                    ...draft,
                                    skillType:
                                      event.target.value === 'FUNCTIONAL'
                                        ? 'FUNCTIONAL'
                                        : 'TECHNICAL',
                                  })
                                }
                              >
                                <option value="TECHNICAL">Technical</option>
                                <option value="FUNCTIONAL">Functional</option>
                              </select>
                            </label>
                            {draft.skillType === 'FUNCTIONAL' && (
                              <label>
                                Vendor
                                <input
                                  required
                                  maxLength={100}
                                  value={draft.vendor ?? ''}
                                  onChange={event =>
                                    setDraft({ ...draft, vendor: event.target.value })
                                  }
                                  placeholder="e.g. Oracle or SAP"
                                />
                              </label>
                            )}
                            {draft.skillType !== 'FUNCTIONAL' && (
                              <label>
                                Category
                                <input
                                  required
                                  maxLength={80}
                                  list="skill-categories"
                                  placeholder="e.g. Enterprise applications"
                                  value={draft.category}
                                  onChange={event =>
                                    setDraft({ ...draft, category: event.target.value })
                                  }
                                />
                                <datalist id="skill-categories">
                                  {[...new Set(state.skills.map(skill => skill.category))].map(
                                    category => (
                                      <option key={category} value={category} />
                                    ),
                                  )}
                                </datalist>
                              </label>
                            )}
                          </div>
                          {draft.businessCode && (
                            <p className="access-help">
                              {draft.businessCode} · Definition revision {draft.definitionRevision}
                            </p>
                          )}
                          <label>
                            Description - Optional
                            <textarea
                              maxLength={2000}
                              rows={3}
                              placeholder="e.g. Configure Oracle HCM employee records and core HR workflows."
                              value={draft.description}
                              onChange={event =>
                                setDraft({ ...draft, description: event.target.value })
                              }
                            />
                          </label>
                          <CatalogueCertificationPicker
                            value={draft.relatedCertifications ?? []}
                            disabled={busy}
                            onChange={relatedCertifications =>
                              setDraft({ ...draft, relatedCertifications })
                            }
                          />
                          {draft.id && (
                            <p className="access-help">
                              Saving uses the common four-level criteria. Previous employee claims
                              and historical versions keep their saved criteria.
                            </p>
                          )}
                          <details className="catalogue-framework-reference">
                            <summary>View the common proficiency criteria</summary>
                            <CommonProficiency />
                          </details>
                        </>
                      ),
                    },
                  ]
                : [
                    {
                      label: 'Description',
                      content: (
                        <>
                          <p className="skill-category">
                            {[draft.category, draft.vendor].filter(Boolean).join(' · ')}
                          </p>
                          <p>{draft.description}</p>
                        </>
                      ),
                    },
                    ...draft.levels.map(level => ({
                      label: displayProficiencyName(level.rank, level.name),
                      content: (
                        <>
                          <p>{level.description}</p>
                        </>
                      ),
                    })),
                  ]
            }
          />
        )}
      </div>
    </>
  );
}
