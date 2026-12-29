import {
  Briefcase,
  ChevronDown,
  Factory,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { authenticatedFetch } from './auth';
import { readApiResponse } from './api-response';
import { FormDialog } from './FormDialog';
import { toast } from './toast';
import { displayProficiencyName, proficiencyNames } from './proficiency';
import { BusinessRecordDate } from './business/BusinessRecordDate';
import { RecommendationPicker } from './certifications/RecommendationPicker';
import './recommendations.css';
import './domain-experience.css';

const ownPath = '/api/my-skills/domain-experience';
const queuePath = '/api/skill-reviews/domain-experience';
const cataloguePath = '/api/skills/experience-catalogue';
type Kind = 'DOMAIN' | 'INDUSTRY';
type Status = 'SUBMITTED' | 'APPROVED' | 'CHANGES_REQUESTED' | 'REJECTED';
interface Period {
  domainId: string;
  industryId?: string;
  startOn: string;
  endOn?: string;
  rank: number;
}
interface Experience extends Period {
  id: string;
  revision: number;
  domain: string;
  industry?: string;
  employee?: string;
  summary: string;
  status: Status;
  feedback?: string;
  canReroute?: boolean;
  approved?: Period;
}
interface Term {
  id: string;
  kind: Kind;
  name: string;
}
interface TermRequest extends Term {
  previousName?: string;
  revision: number;
  status?: Status;
  employee?: string;
  reason?: string;
}
interface ExperienceData {
  terms?: Term[];
  entries?: Experience[];
  requests?: TermRequest[];
  canClaim?: boolean;
  canDecide?: boolean;
  total?: number;
}

async function request<T>(path: string, signal?: AbortSignal, body?: object): Promise<T> {
  return readApiResponse<T>(
    await authenticatedFetch(path, {
      signal,
      ...(body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    }),
    'Domain Experience could not be loaded.',
  );
}

function useExperienceData<T>(path: string) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>();
  const key = path + '#' + attempt;
  useEffect(() => {
    const controller = new AbortController();
    request<T>(path, controller.signal).then(
      data => {
        if (!controller.signal.aborted) setState({ key, data });
      },
      error => {
        if (!controller.signal.aborted) setState({ key, error: error.message });
      },
    );
    return () => controller.abort();
  }, [path, key]);
  useEffect(() => {
    const refresh = () => setAttempt(n => n + 1);
    window.addEventListener('workspace-access-updated', refresh);
    return () => window.removeEventListener('workspace-access-updated', refresh);
  }, []);
  return { ...(state?.key === key ? state : undefined), refresh: () => setAttempt(n => n + 1) };
}
function ReadState({ error, refresh }: { error?: string; refresh: () => void }) {
  return error ? (
    <p role="alert">
      {error}{' '}
      <button type="button" className="secondary-button" onClick={refresh}>
        Retry
      </button>
    </p>
  ) : (
    <p role="status">Loading domain experience…</p>
  );
}
type InlineClaim = {
  onBusy: (busy: boolean) => void;
  onChange: () => void;
  submitSlot: HTMLElement | null;
};
function EditDialog({
  title,
  save,
  onClose,
  children,
  label,
  valid = true,
  onBack,
  subtitle,
  inline,
}: {
  title: string;
  save: () => Promise<unknown>;
  onClose: () => void;
  children: ReactNode;
  label: string;
  valid?: boolean;
  onBack?: () => void;
  subtitle?: string;
  inline?: InlineClaim;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const submitting = useRef(false);
  const formId = useId();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || !valid) return;
    submitting.current = true;
    setBusy(true);
    inline?.onBusy(true);
    setError('');
    try {
      await save();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      submitting.current = false;
      setBusy(false);
      inline?.onBusy(false);
    }
  }
  const submitButton = (
    <button className="primary-button" disabled={busy || !valid} type="submit" form={formId}>
      {busy ? 'Saving…' : label}
    </button>
  );
  const actions = (
    <>
      <button
        className="secondary-button"
        disabled={busy}
        type="button"
        onClick={onBack ?? onClose}
      >
        {inline ? 'Back to skills' : onBack ? 'Back' : 'Cancel'}
      </button>
      {!inline && submitButton}
    </>
  );
  const form = (
    <form id={formId} className="dx-form" onSubmit={submit} onChange={inline?.onChange}>
      <fieldset className="dx-fields" disabled={busy}>
        {children}
      </fieldset>
      {error && (
        <p className="dx-form-error" role="alert">
          {error}
        </p>
      )}
      {inline && <div className="dx-inline-actions">{actions}</div>}
      {inline?.submitSlot && createPortal(submitButton, inline.submitSlot)}
    </form>
  );
  if (inline) return form;
  return (
    <FormDialog
      title={title}
      subtitle={subtitle}
      className="dx-editor-dialog"
      busy={busy}
      onClose={onClose}
      footer={actions}
    >
      {form}
    </FormDialog>
  );
}
function TermFields({
  kind,
  name,
  setKind,
  setName,
}: {
  kind: Kind;
  name: string;
  setKind: (kind: Kind) => void;
  setName: (name: string) => void;
}) {
  return (
    <div className="dialog-field-grid">
      <label>
        Catalogue type
        <select value={kind} onChange={e => setKind(e.target.value as Kind)}>
          <option value="DOMAIN">Work domain</option>
          <option value="INDUSTRY">Industry</option>
        </select>
      </label>
      <label>
        Name
        <input
          required
          maxLength={100}
          placeholder={kind === 'DOMAIN' ? 'e.g. Business Analysis or Project Delivery' : undefined}
          value={name}
          onChange={e => setName(e.target.value)}
        />
      </label>
    </div>
  );
}
function TermDialog({
  onClose,
  onSaved,
  admin = false,
  terms = [],
  fixedKind,
  mode,
  onBack,
  initialName = '',
  initialReason = '',
}: {
  onClose: () => void;
  onSaved: () => void;
  admin?: boolean;
  terms?: Term[];
  fixedKind?: Kind;
  mode?: 'new' | 'edit';
  onBack?: () => void;
  initialName?: string;
  initialReason?: string;
}) {
  const [kind, setKind] = useState<Kind>(fixedKind ?? 'DOMAIN'),
    [name, setName] = useState(initialName),
    [targetId, setTargetId] = useState(''),
    [reason, setReason] = useState(initialReason);
  return (
    <EditDialog
      title={
        fixedKind
          ? `${admin ? 'Add' : mode === 'edit' ? 'Request an update to' : 'Request a new'} ${fixedKind === 'DOMAIN' ? 'work domain' : 'industry'}`
          : admin
            ? 'Add catalogue term'
            : 'Request a catalogue change'
      }
      valid={mode !== 'edit' || Boolean(targetId)}
      onClose={onClose}
      onBack={onBack}
      label={admin ? 'Add term' : 'Send request'}
      save={async () => {
        await request(admin ? cataloguePath : ownPath + '/request', undefined, {
          kind,
          name,
          ...(admin ? {} : { reason, ...(targetId ? { targetId } : {}) }),
        });
        if (fixedKind && !admin) toast.success('Catalogue request submitted.');
        onSaved();
      }}
    >
      {!fixedKind && (
        <TermFields
          kind={kind}
          name={name}
          setName={setName}
          setKind={next => {
            setKind(next);
            setTargetId('');
          }}
        />
      )}
      {!admin && (mode === 'edit' || (!mode && terms.some(term => term.kind === kind))) && (
        <label>
          {mode === 'edit' ? 'Existing term' : 'Existing term (optional)'}
          <select
            required={mode === 'edit'}
            value={targetId}
            onChange={e => {
              setTargetId(e.target.value);
              const term = terms.find(t => t.id === e.target.value);
              if (term || mode === 'edit') setName(term?.name ?? '');
            }}
          >
            <option value="">
              {mode === 'edit' ? 'Choose an entry to update' : 'Request a new term'}
            </option>
            {terms
              .filter(t => t.kind === kind)
              .map(term => (
                <option key={term.id} value={term.id}>
                  {term.name}
                </option>
              ))}
          </select>
        </label>
      )}
      {fixedKind && (
        <label>
          {mode === 'edit' ? 'Proposed name' : 'Name'}
          <input
            required
            maxLength={100}
            placeholder={
              kind === 'DOMAIN' ? 'e.g. Business Analysis or Project Delivery' : undefined
            }
            value={name}
            onChange={e => setName(e.target.value)}
          />
        </label>
      )}
      {!admin && (
        <label>
          Business reason
          <textarea
            required
            rows={3}
            maxLength={500}
            value={reason}
            onChange={e => setReason(e.target.value)}
          />
        </label>
      )}
    </EditDialog>
  );
}

export function ExperienceCatalogueEntryDialog({
  kind,
  mode,
  direct,
  onClose,
  onSaved,
  onBack,
  initialName,
  initialReason,
}: {
  kind: Kind;
  mode: 'new' | 'edit';
  direct: boolean;
  onClose: () => void;
  onSaved: () => void;
  onBack: () => void;
  initialName: string;
  initialReason: string;
}) {
  if (mode === 'edit')
    return (
      <ExperienceCatalogueAmendment
        kind={kind}
        onClose={onClose}
        onSaved={onSaved}
        onBack={onBack}
        initialReason={initialReason}
      />
    );
  return (
    <TermDialog
      fixedKind={kind}
      mode="new"
      admin={direct}
      onClose={onClose}
      onSaved={onSaved}
      onBack={onBack}
      initialName={initialName}
      initialReason={initialReason}
    />
  );
}

function ExperienceCatalogueAmendment({
  kind,
  onClose,
  onSaved,
  onBack,
  initialReason,
}: {
  kind: Kind;
  onClose: () => void;
  onSaved: () => void;
  onBack: () => void;
  initialReason: string;
}) {
  const { data, error, refresh } = useExperienceData<ExperienceData>(ownPath);
  return data ? (
    <TermDialog
      fixedKind={kind}
      mode="edit"
      terms={data.terms ?? []}
      onClose={onClose}
      onSaved={onSaved}
      onBack={onBack}
      initialReason={initialReason}
    />
  ) : (
    <FormDialog
      title="Choose a catalogue entry"
      onClose={onClose}
      footer={
        <button type="button" className="secondary-button" onClick={onBack}>
          Back
        </button>
      }
    >
      <ReadState error={error} refresh={refresh} />
    </FormDialog>
  );
}
function ExperienceDialog({
  terms,
  entry,
  onClose,
  onSaved,
  inline,
}: {
  terms: Term[];
  entry?: Experience;
  onClose: () => void;
  onSaved: () => void;
  inline?: InlineClaim;
}) {
  const [intentId] = useState(() => (entry ? undefined : crypto.randomUUID()));
  const [draft, setDraft] = useState({
    domainId: entry?.domainId ?? '',
    industryId: entry?.industryId ?? '',
    startOn: entry?.startOn ?? '',
    endOn: entry?.endOn ?? '',
    rank: entry?.rank ?? 0,
    summary: entry?.summary ?? '',
  });
  const today = new Date().toISOString().slice(0, 10);
  return (
    <EditDialog
      title={entry ? 'Update domain experience' : 'Add domain experience'}
      subtitle="Your reporting manager reviews this experience before it appears in Analytics."
      onClose={onClose}
      inline={inline}
      label="Submit to N+1"
      save={async () => {
        await request(ownPath, undefined, {
          ...draft,
          ...(entry ? { id: entry.id, revision: entry.revision } : { intentId }),
        });
        onSaved();
      }}
    >
      <div className="dialog-field-grid">
        <label>
          Work domain
          <select
            required
            value={draft.domainId}
            onChange={e => setDraft({ ...draft, domainId: e.target.value })}
          >
            <option value="">Select a domain</option>
            {terms
              .filter(t => t.kind === 'DOMAIN')
              .map(t => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          Industry (optional)
          <select
            value={draft.industryId}
            onChange={e => setDraft({ ...draft, industryId: e.target.value })}
          >
            <option value="">None selected</option>
            {terms
              .filter(t => t.kind === 'INDUSTRY')
              .map(t => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          Start date
          <input
            required
            type="date"
            max={today}
            value={draft.startOn}
            onChange={e => setDraft({ ...draft, startOn: e.target.value })}
          />
        </label>
        <label>
          End date (blank if ongoing)
          <input
            type="date"
            min={draft.startOn}
            max={today}
            value={draft.endOn}
            onChange={e => setDraft({ ...draft, endOn: e.target.value })}
          />
        </label>
        <label>
          Proposed level
          <select
            required
            value={draft.rank || ''}
            onChange={e => setDraft({ ...draft, rank: Number(e.target.value) })}
          >
            <option value="">Select a level</option>
            {proficiencyNames.map((n, i) => (
              <option key={n} value={i + 1}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Work summary (optional)
        <textarea
          rows={3}
          maxLength={1000}
          value={draft.summary}
          onChange={e => setDraft({ ...draft, summary: e.target.value })}
        />
      </label>
    </EditDialog>
  );
}
export function DomainExperienceClaimForm({
  onBack,
  onSaved,
  onBusy,
  onChange,
  submitSlot,
}: {
  onBack: () => void;
  onSaved: () => void;
  onBusy: (busy: boolean) => void;
  onChange: () => void;
  submitSlot: HTMLElement | null;
}) {
  const { data, error, refresh } = useExperienceData<ExperienceData>(ownPath);
  return (
    <section className="dx-inline-claim" aria-label="Add domain experience">
      {!data ? (
        <ReadState error={error} refresh={refresh} />
      ) : data.canClaim && data.terms?.some(term => term.kind === 'DOMAIN') ? (
        <ExperienceDialog
          terms={data.terms}
          onClose={onBack}
          onSaved={onSaved}
          inline={{ onBusy, onChange, submitSlot }}
        />
      ) : (
        <p role="status">
          {data.canClaim
            ? 'No work domains are published yet. Request a domain from your profile.'
            : 'You do not have permission to submit domain experience.'}
        </p>
      )}
    </section>
  );
}
export function experienceDuration(months: number) {
  const years = Math.floor(months / 12),
    rest = months % 12;
  return [years ? `${years} yr` : '', rest ? `${rest} mo` : ''].filter(Boolean).join(' ') || '0 mo';
}
export function approvedExperienceTotals(
  entries: Experience[],
  today = new Date().toISOString().slice(0, 10),
) {
  const monthIndex = (value: string) => Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7));
  const byDomain = new Map<string, [number, number][]>();
  for (const { approved } of entries) {
    if (!approved) continue;
    const ranges = byDomain.get(approved.domainId) ?? [];
    ranges.push([monthIndex(approved.startOn), monthIndex(approved.endOn ?? today)]);
    byDomain.set(approved.domainId, ranges);
  }
  return [...byDomain].map(([id, ranges]) => {
    let end = -Infinity,
      months = 0;
    for (const [first, last] of ranges.sort((a, b) => a[0] - b[0])) {
      months += Math.max(0, last - Math.max(first, end + 1) + 1);
      end = Math.max(end, last);
    }
    return { id, months };
  });
}
function Dates({ entry }: { entry: Period }) {
  return (
    <span>
      <BusinessRecordDate value={entry.startOn} /> to{' '}
      {entry.endOn ? <BusinessRecordDate value={entry.endOn} /> : 'Present'}
    </span>
  );
}
export function ProfileDomainExperience() {
  const { data, error, refresh } = useExperienceData<ExperienceData>(ownPath);
  const [editor, setEditor] = useState<Experience | 'term'>();
  const entries = [...(data?.entries ?? [])].sort((a, b) => b.startOn.localeCompare(a.startOn)),
    terms = data?.terms ?? [];
  const updated = () => {
    setEditor(undefined);
    refresh();
  };
  return (
    <section className="profile-information dx-profile" aria-label="Domain experience">
      <header className="dx-profile-heading">
        <span className="profile-card-icon">
          <Briefcase size={19} aria-hidden="true" />
        </span>
        <h3>Domain experience</h3>
      </header>
      {!data ? (
        <ReadState {...{ error, refresh }} />
      ) : (
        <>
          {!entries.length && (
            <div className="dx-profile-empty">
              <p>No domain experience has been submitted.</p>
              {data.canClaim && <p>Add experience from Skills → Add skill → Domain.</p>}
            </div>
          )}
          {entries.some(e => e.approved) && (
            <ul className="dx-totals" aria-label="Approved experience by domain">
              {approvedExperienceTotals(entries).map(({ id, months }) => (
                <li key={id}>
                  {terms.find(t => t.id === id)?.name} <strong>{experienceDuration(months)}</strong>
                </li>
              ))}
            </ul>
          )}
          {entries.length > 0 && (
            <ol className="dx-profile-timeline" aria-label="Experience timeline">
              {entries.map(entry => (
                <li key={entry.id}>
                  <div>
                    <h4>
                      {entry.domain}
                      {entry.industry && ` · ${entry.industry}`}
                    </h4>
                    <p className="dx-experience-meta">
                      <Dates entry={entry} /> · {displayProficiencyName(entry.rank)}
                    </p>
                    {entry.summary && <p>{entry.summary}</p>}
                    {entry.feedback && <p>Reviewer feedback: {entry.feedback}</p>}
                    {entry.approved && entry.status !== 'APPROVED' && (
                      <p>Previous approved experience still appears in Analytics.</p>
                    )}
                  </div>
                  <div className="dx-actions">
                    <span className={`cap-status-pill ${entry.status.toLowerCase()}`}>
                      {entry.status.replaceAll('_', ' ')}
                    </span>
                    {data.canClaim && (entry.status !== 'SUBMITTED' || entry.canReroute) && (
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => setEditor(entry)}
                      >
                        {entry.canReroute ? 'Send to current N+1' : 'Edit'}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}
          {!!data.requests?.length && (
            <details className="dx-profile-requests">
              <summary>My catalogue requests</summary>
              <ul>
                {data.requests.map(r => (
                  <li key={r.id}>
                    {r.previousName && `${r.previousName} → `}
                    {r.name} · {r.status?.replaceAll('_', ' ')}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {data.canClaim && (
            <div className="dx-profile-catalogue-action">
              <button type="button" className="secondary-button" onClick={() => setEditor('term')}>
                Request a domain or industry
              </button>
            </div>
          )}
        </>
      )}
      {editor === 'term' ? (
        <TermDialog terms={terms} onClose={() => setEditor(undefined)} onSaved={updated} />
      ) : (
        editor && (
          <ExperienceDialog
            terms={terms}
            entry={editor}
            onClose={() => setEditor(undefined)}
            onSaved={updated}
          />
        )
      )}
    </section>
  );
}
function DecisionDialog({
  title,
  onClose,
  onSaved,
  path,
  id,
  revision,
  children,
  catalogue = false,
}: {
  title: string;
  onClose: () => void;
  onSaved: () => void;
  path: string;
  id: string;
  revision: number;
  children?: ReactNode;
  catalogue?: boolean;
}) {
  const [status, setStatus] = useState<Status>('APPROVED'),
    [feedback, setFeedback] = useState('');
  return (
    <EditDialog
      title={title}
      onClose={onClose}
      label="Save decision"
      save={async () => {
        await request(path, undefined, { id, revision, status, feedback });
        onSaved();
      }}
    >
      {children}
      <label>
        Decision
        <select value={status} onChange={e => setStatus(e.target.value as Status)}>
          <option value="APPROVED">Approve</option>
          {!catalogue && <option value="CHANGES_REQUESTED">Request changes</option>}
          <option value="REJECTED">Reject</option>
        </select>
      </label>
      {!catalogue && (
        <label>
          Feedback (optional)
          <textarea
            rows={3}
            maxLength={500}
            value={feedback}
            onChange={e => setFeedback(e.target.value)}
          />
        </label>
      )}
    </EditDialog>
  );
}
function Pager({
  total,
  page,
  onPage,
}: {
  total: number;
  page: number;
  onPage: (page: number) => void;
}) {
  return (
    (total > 25 || page > 1) && (
      <div className="bo-pagination">
        <span>Page {page}</span>
        <button
          type="button"
          className="secondary-button"
          onClick={() => onPage(page - 1)}
          disabled={page <= 1}
        >
          Previous
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={() => onPage(page + 1)}
          disabled={page * 25 >= total}
        >
          Next
        </button>
      </div>
    )
  );
}
export function DomainExperienceApprovals() {
  const [page, setPage] = useState(1);
  const { data, error, refresh } = useExperienceData<ExperienceData>(queuePath + '?page=' + page);
  const [selected, setSelected] = useState<Experience>();
  if (data && !data.total && page === 1) return null;
  return (
    <section className="dx-panel" aria-label="Domain experience approvals">
      <header>
        <h2>Domain experience approvals</h2>
      </header>
      {!data ? (
        <ReadState {...{ error, refresh }} />
      ) : (
        <>
          <ul className="dx-timeline">
            {data.entries?.map(entry => (
              <li key={entry.id}>
                <div>
                  <strong>
                    {entry.employee} · {entry.domain}
                  </strong>
                  <p>
                    {entry.industry && `${entry.industry} · `}
                    <Dates entry={entry} /> · {displayProficiencyName(entry.rank)}
                  </p>
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setSelected(entry)}
                >
                  Review experience
                </button>
              </li>
            ))}
          </ul>
          <Pager total={data.total ?? 0} page={page} onPage={setPage} />
        </>
      )}
      {selected && (
        <DecisionDialog
          title={`Review ${selected.domain} experience`}
          path={queuePath}
          id={selected.id}
          revision={selected.revision}
          onClose={() => setSelected(undefined)}
          onSaved={() => {
            setSelected(undefined);
            refresh();
          }}
        >
          <p>
            {selected.employee} · {selected.industry && `${selected.industry} · `}
            {displayProficiencyName(selected.rank)} · <Dates entry={selected} />
          </p>
          {selected.summary && <p>{selected.summary}</p>}
        </DecisionDialog>
      )}
    </section>
  );
}
export function DomainExperienceCatalogue({
  actionsContainer,
}: {
  actionsContainer?: HTMLElement | null;
}) {
  const { data, error, refresh } = useExperienceData<ExperienceData>(cataloguePath);
  const [editor, setEditor] = useState<'new' | TermRequest>();
  const [search, setSearch] = useState('');
  const addTerm = data && (
    <button type="button" className="admin-primary" onClick={() => setEditor('new')}>
      <Plus size={16} aria-hidden="true" /> Add term
    </button>
  );
  const saved = () => {
    setEditor(undefined);
    refresh();
  };
  return (
    <section className="bo-page dx-catalogue" aria-label="Domain and industry catalogue">
      <div className="bo-panel">
        <header className="bo-record-heading">
          <h2 className="bo-panel-title">Domain and industry catalogue</h2>
          {actionsContainer ? createPortal(addTerm, actionsContainer) : addTerm}
        </header>
        {!data ? (
          <ReadState {...{ error, refresh }} />
        ) : (
          <>
            {data.canDecide && !!data.requests?.length && (
              <button
                type="button"
                className="secondary-button"
                onClick={() =>
                  document.getElementById('domain-requests')?.scrollIntoView({ block: 'center' })
                }
              >
                Pending domain and industry requests ({data.requests.length})
              </button>
            )}
            <label className="dx-catalogue-search">
              <Search size={17} aria-hidden="true" />
              <input
                type="search"
                aria-label="Search domains and industries"
                placeholder="Search domains and industries…"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
            </label>
            <div className="dx-catalogue-grid">
              {(
                [
                  { kind: 'DOMAIN', heading: 'Work domains', Icon: Briefcase },
                  { kind: 'INDUSTRY', heading: 'Industries', Icon: Factory },
                ] as const
              ).map(({ kind, heading, Icon }) => {
                const terms = data.terms?.filter(term => term.kind === kind) ?? [];
                const visible = terms.filter(term =>
                  term.name.toLowerCase().includes(search.trim().toLowerCase()),
                );
                return (
                  <div className="dx-catalogue-list" key={kind}>
                    <header>
                      <span className="profile-card-icon">
                        <Icon size={17} aria-hidden="true" />
                      </span>
                      <h3>{heading}</h3>
                      <span className="dx-catalogue-count" aria-label={`${visible.length} terms`}>
                        {visible.length}
                      </span>
                    </header>
                    {visible.length ? (
                      <ul>
                        {visible.map(term => (
                          <li key={term.id}>{term.name}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="bo-empty">
                        {search.trim() ? 'No matching terms.' : 'No terms added yet.'}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
            {data.canDecide && (
              <section id="domain-requests" className="dx-catalogue-requests">
                <h3>Pending catalogue requests</h3>
                {data.requests?.length ? (
                  <ul className="dx-timeline">
                    {data.requests.map(r => (
                      <li key={r.id}>
                        <div>
                          <strong>
                            {r.previousName && `${r.previousName} → `}
                            {r.name} · {r.kind === 'DOMAIN' ? 'Work domain' : 'Industry'}
                          </strong>
                          <p>
                            {r.employee} · {r.reason}
                          </p>
                        </div>
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => setEditor(r)}
                        >
                          Review request
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="bo-note">No pending catalogue requests.</p>
                )}
              </section>
            )}
          </>
        )}
      </div>
      {editor === 'new' ? (
        <TermDialog admin onClose={() => setEditor(undefined)} onSaved={saved} />
      ) : (
        editor && (
          <DecisionDialog
            catalogue
            title={`Review catalogue request · ${editor.name}`}
            path={cataloguePath + '/decision'}
            id={editor.id}
            revision={editor.revision}
            onClose={() => setEditor(undefined)}
            onSaved={saved}
          >
            <p>{editor.reason}</p>
          </DecisionDialog>
        )
      )}
    </section>
  );
}

interface AnalyticsResult {
  total: number;
  terms?: Term[];
  asOf?: string;
  scopeLabel?: string;
  hierarchyLabel?: string;
  rows: {
    employee: string;
    employeeCode: string;
    domain: string;
    rank: number;
    months: number;
    latestOn: string;
    industries?: { name: string }[];
  }[];
}
const initialFilters = {
  domainId: '',
  industryId: '',
  skillType: '',
  skill: '',
  vendor: '',
  certificate: '',
  minRank: '',
  minMonths: '',
  withinMonths: '',
  sort: 'experience',
};
const emptyTermSearch = { domainId: '', industryId: '' };
export function DomainExperienceAnalytics({
  scopeId,
  hierarchyId,
  search,
}: {
  scopeId: string;
  hierarchyId: string;
  search: string;
}) {
  const scopeKey = JSON.stringify([scopeId, hierarchyId, search]);
  const [draft, setDraft] = useState(initialFilters),
    [filters, setFilters] = useState(initialFilters),
    [termSearch, setTermSearch] = useState(emptyTermSearch),
    [pagination, setPagination] = useState({ key: scopeKey, page: 1 });
  const page = pagination.key === scopeKey ? pagination.page : 1;
  const setPage = (next: number) => setPagination({ key: scopeKey, page: next });
  useEffect(() => {
    setPagination(current => (current.key === scopeKey ? current : { key: scopeKey, page: 1 }));
  }, [scopeKey]);
  const query = new URLSearchParams(
    Object.entries({
      ...filters,
      minMonths: filters.minMonths === '' ? '' : String(Math.ceil(Number(filters.minMonths) * 12)),
      scopeId,
      hierarchyId,
      employee: search,
      page: String(page),
    }).filter(([, v]) => v),
  );
  const { data, error, refresh } = useExperienceData<AnalyticsResult>(
    '/api/business/domain-experience?' + query,
  );
  const set = (name: keyof typeof draft, value: string) => setDraft(d => ({ ...d, [name]: value }));
  const hasFilters = (Object.keys(initialFilters) as (keyof typeof initialFilters)[]).some(
    key => draft[key] !== initialFilters[key] || filters[key] !== initialFilters[key],
  );
  const moreFilterCount = [
    filters.skill,
    filters.vendor,
    filters.certificate,
    filters.skillType,
    filters.withinMonths,
  ].filter(Boolean).length;
  const pending = !data && !error;
  const unselectedSearch = (['domainId', 'industryId'] as const).some(
    field => !draft[field] && termSearch[field].trim(),
  );
  return (
    <section className="bo-panel bo-records dx-analytics" aria-label="Domain experience analytics">
      <header className="bo-record-heading">
        <div>
          <h2 className="bo-panel-title">Domain experience</h2>
          <p className="bo-note">Approved experience by employee and work domain.</p>
        </div>
        <button
          type="button"
          className="secondary-button"
          disabled={!data}
          onClick={() => {
            const analyticsFilters = Object.fromEntries(query);
            delete analyticsFilters.page;
            window.dispatchEvent(
              new CustomEvent('assistant-context-request', {
                detail: {
                  analyticsFilters: { ...analyticsFilters, view: 'domain-experience' },
                  prompt:
                    'Summarize the approved domain experience in my current Analytics view. State the filters, scope, as-of time and matching record count.',
                },
              }),
            );
          }}
        >
          <Sparkles size={15} aria-hidden="true" /> Ask Genie about domain experience
        </button>
      </header>
      <form
        className="dx-analytics-form"
        onSubmit={e => {
          e.preventDefault();
          if (unselectedSearch) return;
          setPage(1);
          setFilters(draft);
        }}
      >
        <div className="bo-record-filters dx-analytics-fields">
          {(
            [
              { field: 'domainId', kind: 'DOMAIN', label: 'Work domain', any: 'All work domains' },
              { field: 'industryId', kind: 'INDUSTRY', label: 'Industry', any: 'All industries' },
            ] as const
          ).map(({ field, kind, label, any }) => {
            const terms = (data?.terms ?? []).filter(term => term.kind === kind);
            const selected = terms.find(term => term.id === draft[field]);
            const searchText = draft[field] ? '' : termSearch[field].trim().toLowerCase();
            const matches = terms.filter(term => term.name.toLowerCase().includes(searchText));
            return (
              <RecommendationPicker
                key={field}
                label={label}
                placeholder={any}
                query={termSearch[field]}
                selected={selected}
                options={searchText ? matches : [{ id: '', name: any }, ...matches]}
                onQueryChange={value => {
                  set(field, '');
                  setTermSearch(current => ({ ...current, [field]: value }));
                }}
                onSelect={option => {
                  set(field, option.id);
                  setTermSearch(current => ({ ...current, [field]: option.id ? option.name : '' }));
                }}
                describe={() => ''}
                maxLength={100}
                status={
                  !data
                    ? 'Catalogue options are unavailable while results load.'
                    : data.terms === undefined
                      ? 'Catalogue options are unavailable.'
                      : searchText && !matches.length
                        ? 'No matching catalogue terms.'
                        : undefined
                }
              />
            );
          })}
          <label>
            Minimum domain level
            <select
              className="bo-select"
              value={draft.minRank}
              onChange={e => set('minRank', e.target.value)}
            >
              <option value="">Any level</option>
              {proficiencyNames.map((level, i) => (
                <option key={level} value={i + 1}>
                  {level}
                </option>
              ))}
            </select>
          </label>
          <label>
            Minimum years
            <input
              className="bo-input"
              type="number"
              min="0"
              max="100"
              step="0.1"
              placeholder="Any duration"
              value={draft.minMonths}
              onChange={e => set('minMonths', e.target.value)}
            />
          </label>
          <label>
            Sort by
            <select
              className="bo-select"
              value={draft.sort}
              onChange={e => set('sort', e.target.value)}
            >
              <option value="experience">Most experience</option>
              <option value="level">Highest approved level</option>
              <option value="recent">Most recent</option>
              <option value="employee">Employee name</option>
            </select>
          </label>
        </div>
        <details className="dx-analytics-extra">
          <summary>
            <SlidersHorizontal size={15} aria-hidden="true" />
            More filters{moreFilterCount > 0 && ` (${moreFilterCount})`}
            <ChevronDown size={15} aria-hidden="true" />
          </summary>
          <div className="bo-record-filters dx-analytics-fields">
            {(
              [
                ['skill', 'Approved skill'],
                ['vendor', 'Skill vendor'],
                ['certificate', 'Current approved certificate'],
              ] as const
            ).map(([name, label]) => (
              <label key={name}>
                {label}
                <input
                  className="bo-input"
                  value={draft[name]}
                  maxLength={100}
                  onChange={e => set(name, e.target.value)}
                />
              </label>
            ))}
            <label>
              Skill type
              <select
                className="bo-select"
                value={draft.skillType}
                onChange={e => set('skillType', e.target.value)}
              >
                <option value="">Any skill type</option>
                <option value="TECHNICAL">Technical</option>
                <option value="FUNCTIONAL">Functional</option>
              </select>
            </label>
            <label>
              Worked within (months)
              <input
                className="bo-input"
                type="number"
                min="0"
                max="1200"
                value={draft.withinMonths}
                onChange={e => set('withinMonths', e.target.value)}
              />
            </label>
          </div>
        </details>
        <div className="dx-analytics-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={!hasFilters && !termSearch.domainId && !termSearch.industryId}
            onClick={() => {
              setDraft(initialFilters);
              setFilters(initialFilters);
              setTermSearch(emptyTermSearch);
              setPage(1);
            }}
          >
            <RotateCcw size={15} aria-hidden="true" /> Clear filters
          </button>
          {unselectedSearch && (
            <span className="bo-note">Select a catalogue option to apply the filter.</span>
          )}
          <button className="primary-button" type="submit" disabled={unselectedSearch}>
            Apply filters
          </button>
        </div>
      </form>
      <div className="bo-record-results dx-analytics-results" aria-busy={pending}>
        {pending && (
          <p className="bo-record-loading" role="status">
            Loading matching experience…
          </p>
        )}
        {error && (
          <div className="bo-error" role="alert">
            {error}{' '}
            <button type="button" className="secondary-button" onClick={refresh}>
              Retry
            </button>
          </div>
        )}
        {data && (
          <>
            <p className="bo-note" role="status">
              {data.total.toLocaleString()}{' '}
              {data.total === 1 ? 'matching record' : 'matching records'}
              {data.scopeLabel && ` · ${data.scopeLabel}`}
              {data.hierarchyLabel && ` · ${data.hierarchyLabel}`}
              {data.asOf && ` · As of ${new Date(data.asOf).toLocaleString()}`}
            </p>
            {data.rows.length ? (
              <div
                className="bo-table-wrap dx-analytics-table"
                role="region"
                aria-label="Domain experience results"
                tabIndex={0}
              >
                <table aria-label="Approved domain experience">
                  <thead>
                    <tr>
                      <th scope="col">Employee</th>
                      <th scope="col">Work domain</th>
                      <th scope="col">Industries</th>
                      <th scope="col">Approved level</th>
                      <th scope="col">Experience</th>
                      <th scope="col">Last worked</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map(row => (
                      <tr key={row.employeeCode + ':' + row.domain}>
                        <td>
                          <strong>{row.employee}</strong>
                          <small className="dx-employee-code">{row.employeeCode}</small>
                        </td>
                        <td>{row.domain}</td>
                        <td>{row.industries?.map(i => i.name).join(', ') || '—'}</td>
                        <td>{displayProficiencyName(row.rank)}</td>
                        <td className="dx-duration">{experienceDuration(row.months)}</td>
                        <td>
                          <BusinessRecordDate value={row.latestOn} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="bo-empty">
                {data.total
                  ? 'This page is empty. Go back a page to view matching records.'
                  : 'No approved experience matches the current scope and filters.'}
              </p>
            )}
            <Pager total={data.total} page={page} onPage={setPage} />
          </>
        )}
      </div>
    </section>
  );
}
