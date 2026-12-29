import { createPortal } from 'react-dom';
import { peopleCriterionLabel } from './people-search-prompt';
import { useSearchParams } from 'react-router';
import { organizationKindLabel } from '../organization-labels';
import { businessDraftHandoff } from './business-draft-handoff';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { authenticatedFetch } from '../auth';
import { readApiResponse } from '../api-response';
import { FormDialog } from '../FormDialog';
import { ExperienceCatalogueEntryDialog } from '../DomainExperience';
import { AskCatalogueGenie } from '../AskCatalogueGenie';
import { CommonProficiency } from '../CommonProficiency';
import { commonLevels, displayProficiencyName } from '../proficiency';
import {
  CatalogueCertificationPicker,
  type CatalogueCertification,
} from '../CatalogueCertificationPicker';
import '../catalogue.css';
import {
  mappedSkillLabel,
  unavailableMappedSkills,
  type BusinessContext,
  type KnownSkill,
} from './business-model';
interface Master {
  skillType?: 'TECHNICAL' | 'FUNCTIONAL';
  vendor?: string;
  catalogueRevision?: number;
  id: string;
  name: string;
  category?: string;
  providerId?: string;
  provider?: string;
  description?: string;
  active?: boolean;
  levels?: { rank: number; description: string }[];
  relatedSkillIds?: string[];
  relatedCertifications?: CatalogueCertification[];
}
interface Masters {
  revision: number;
  providers: Master[];
  certifications: Master[];
  skills: Master[];
  page: number;
  pageSize: number;
  providerTotal: number;
  certificationTotal: number;
  skillTotal: number;
}
export type ReviewDraft =
  | {
      type: 'SKILL';
      id?: string;
      name: string;
      category: string;
      skillType?: 'TECHNICAL' | 'FUNCTIONAL';
      vendor?: string;
    }
  | { type: 'CERTIFICATION'; name: string; provider: string; category: string };
interface Amendment {
  id: string;
  type: string;
  employee: string;
  definition: Record<string, unknown>;
  reason: string;
  status: string;
  revision: number;
  decisionNote: string | null;
  isNew?: boolean;
  createdAt?: string;
  decidedAt?: string;
  currentDefinition?: Record<string, unknown>;
  targetChanged?: boolean;
}
interface Demand {
  id: string;
  title: string;
  description: string;
  revision: number;
  scopeKind: string;
  requirements: { skills: { id: string; minRank: number }[]; certifications: string[] };
}
interface List {
  revision: number;
  rows: (Amendment | Demand)[];
  total: number;
  page: number;
  pageSize: number;
  canApprove?: boolean;
}
interface Matches {
  id: string;
  revision: number;
  asOf: string;
  required: number;
  total: number;
  page: number;
  pageSize: number;
  rows: {
    id: string;
    employee: string;
    employeeCode: string;
    matched: number;
    eligible: boolean;
    shortlisted: boolean;
    criteria: { type: string; name: string; matched: boolean; criterion: string }[];
  }[];
}
interface Preview {
  receipt: string;
  command: { operation: string; payload: Record<string, unknown> };
  details: Record<string, unknown>;
  revision: number;
}
function workflowUnavailable(error: { status?: number }) {
  return error.status === 401 || error.status === 403 || error.status === 404;
}

export function BusinessWorkflows({
  context,
  view,
  reviewDraft,
  onReviewClose,
  actionsContainer,
  catalogueBulkAction,
  catalogueMode = false,
  catalogueReviewQueue = false,
  experienceCatalogueAllowed = false,
  experienceRequestsAllowed = false,
}: {
  context: BusinessContext;
  reviewDraft?: ReviewDraft;
  onReviewClose?: (saved: boolean) => void;
  view: 'amendments' | 'demand';
  actionsContainer?: HTMLElement | null;
  catalogueBulkAction?: React.ReactNode;
  catalogueMode?: boolean;
  catalogueReviewQueue?: boolean;
  experienceCatalogueAllowed?: boolean;
  experienceRequestsAllowed?: boolean;
}) {
  const [routeParams, setParams] = useSearchParams();
  const params = reviewDraft ? new URLSearchParams() : routeParams;
  const directCatalogue = !reviewDraft && view === 'amendments' && context.canApprove;
  const [prefilled, setPrefilled] = useState(!reviewDraft);
  const [requestDetail, setRequestDetail] = useState<Amendment>();
  const [requestError, setRequestError] = useState('');
  const [openDefinitions, setOpenDefinitions] = useState<Set<string>>(() => new Set());
  const [amendmentStep, setAmendmentStep] = useState(reviewDraft ? 1 : 0);
  const [amendmentMode, setAmendmentMode] = useState<'new' | 'edit'>('new');
  const [selectedMaster, setSelectedMaster] = useState<Master>();
  const [providerName, setProviderName] = useState('');
  const [masterSearch, setMasterSearch] = useState(''),
    [masterTerm, setMasterTerm] = useState(reviewDraft?.name ?? ''),
    [masterPage, setMasterPage] = useState(1);
  const [list, setList] = useState<List>(),
    [masters, setMasters] = useState<Masters>(),
    [error, setError] = useState(''),
    [page, setPage] = useState(1),
    [attempt, setAttempt] = useState(0),
    [composing, setComposing] = useState(Boolean(reviewDraft)),
    [type, setType] = useState('CERTIFICATION'),
    [skillType, setSkillType] = useState<'TECHNICAL' | 'FUNCTIONAL'>('TECHNICAL'),
    [vendor, setVendor] = useState(''),
    [target, setTarget] = useState(''),
    [name, setName] = useState(''),
    [category, setCategory] = useState(''),
    [description, setDescription] = useState(''),
    [provider, setProvider] = useState(''),
    [relatedCertifications, setRelatedCertifications] = useState<CatalogueCertification[]>([]),
    [suggestSkills, setSuggestSkills] = useState(false),
    [relatedSkillIds, setRelatedSkillIds] = useState<string[]>([]),
    [knownSkills, setKnownSkills] = useState<Record<string, KnownSkill>>({}),
    [reason, setReason] = useState(''),
    [active, setActive] = useState(true),
    [scope, setScope] = useState(''),
    [skills, setSkills] = useState<{ id: string; minRank: number }[]>([]),
    [certs, setCerts] = useState<string[]>([]),
    [decision, setDecision] = useState<{ operation: string; payload: Record<string, unknown> }>(),
    [note, setNote] = useState(''),
    [preview, setPreview] = useState<Preview>(),
    [busy, setBusy] = useState(false),
    [matches, setMatches] = useState<Matches>(),
    [matching, setMatching] = useState<string>(),
    [matchPage, setMatchPage] = useState(1),
    [matchAttempt, setMatchAttempt] = useState(0),
    guard = useRef(false),
    intent = useRef('');
  const requestId =
    view === 'amendments'
      ? params.get('request') ||
        (decision?.operation !== 'SHORTLIST' ? String(decision?.payload.id ?? '') : '')
      : '';
  const needsMasters =
    catalogueMode ||
    composing ||
    Boolean(requestId) ||
    openDefinitions.size > 0 ||
    params.get('add') === 'certification' ||
    Boolean(params.get('draftTicket') && context.actorId);
  useEffect(() => {
    setRequestDetail(undefined);
  }, [requestId]);
  useEffect(() => {
    setRequestError('');
    if (!requestId) return;
    const abort = new AbortController();
    authenticatedFetch('/api/business/workflow/amendment?id=' + encodeURIComponent(requestId), {
      signal: abort.signal,
    })
      .then(r => readApiResponse<Amendment>(r, 'This request could not be loaded.'))
      .then(r => {
        if (!abort.signal.aborted) setRequestDetail(r);
      })
      .catch(e => {
        if (abort.signal.aborted) return;
        if (workflowUnavailable(e)) setRequestDetail(undefined);
        setRequestError(e.message);
      });
    return () => abort.abort();
  }, [requestId, attempt]);
  const closeRequest = () => {
    const next = new URLSearchParams(params);
    next.delete('request');
    setParams(next, { replace: true });
  };
  useEffect(() => {
    setPage(1);
    setList(undefined);
    setMatches(undefined);
    setMatching(undefined);
    setError('');
  }, [view]);
  useEffect(() => {
    setList(undefined);
    setOpenDefinitions(current => (current.size ? new Set() : current));
  }, [view, catalogueMode, page]);
  useEffect(() => {
    if (catalogueMode || reviewDraft) return;
    const abort = new AbortController();
    setError('');
    authenticatedFetch(
      '/api/business/workflow/' +
        (view === 'amendments' ? 'amendments' : 'demands') +
        '?page=' +
        page,
      { signal: abort.signal },
    )
      .then(r => readApiResponse<List>(r, 'Workflow records are unavailable.'))
      .then(records => {
        if (!abort.signal.aborted) setList(records);
      })
      .catch(e => {
        if (abort.signal.aborted) return;
        if (workflowUnavailable(e)) {
          setList(undefined);
          setOpenDefinitions(new Set());
        }
        setError(e.message);
      });
    return () => abort.abort();
  }, [view, catalogueMode, page, attempt]);
  useEffect(() => {
    const refresh = () => setAttempt(n => n + 1);
    window.addEventListener('business-changed', refresh);
    window.addEventListener('notifications-remote-updated', refresh);
    return () => {
      window.removeEventListener('business-changed', refresh);
      window.removeEventListener('notifications-remote-updated', refresh);
    };
  }, []);
  useEffect(() => {
    setMasters(undefined);
  }, [needsMasters, view, masterPage, masterTerm]);
  useEffect(() => {
    if (!needsMasters) return;
    const abort = new AbortController();
    const load = async (search: string, page: number) =>
      readApiResponse<Masters>(
        await authenticatedFetch(
          '/api/business/workflow/masters?' +
            new URLSearchParams({
              page: String(page),
              search,
              includeInactive: String(view === 'amendments'),
            }),
          { signal: abort.signal },
        ),
        'Master choices are unavailable.',
      );
    load(masterTerm, masterPage)
      .then(async choices => {
        if (!reviewDraft || prefilled || abort.signal.aborted) return choices;
        const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
        const find = (page: Masters) =>
          reviewDraft.type === 'SKILL'
            ? page.skills.find(item =>
                reviewDraft.id ? same(item.id, reviewDraft.id) : same(item.name, reviewDraft.name),
              )
            : page.certifications.find(
                item =>
                  same(item.name, reviewDraft.name) &&
                  same(item.provider ?? '', reviewDraft.provider),
              );
        let target = find(choices);
        const total =
          reviewDraft.type === 'SKILL' ? choices.skillTotal : choices.certificationTotal;
        for (let page = 2; !target && (page - 1) * choices.pageSize < total; page++) {
          const more = await load(masterTerm, page);
          if (more.revision !== choices.revision)
            throw Error('Catalogue changed. Retry the request.');
          target = find(more);
        }
        if (!target && reviewDraft.type === 'SKILL' && reviewDraft.id)
          throw Error('The claimed skill is unavailable in the current catalogue.');
        let issuer: Master | undefined;
        if (!target && reviewDraft.type === 'CERTIFICATION') {
          const providers = await load(reviewDraft.provider, 1);
          if (providers.revision !== choices.revision)
            throw Error('Catalogue changed. Retry the request.');
          issuer = providers.providers.find(
            p => p.active !== false && same(p.name, reviewDraft.provider),
          );
          for (
            let page = 2;
            !issuer && (page - 1) * providers.pageSize < providers.providerTotal;
            page++
          ) {
            const more = await load(reviewDraft.provider, page);
            if (more.revision !== choices.revision)
              throw Error('Catalogue changed. Retry the request.');
            issuer = more.providers.find(
              p => p.active !== false && same(p.name, reviewDraft.provider),
            );
          }
        }
        if (abort.signal.aborted) return choices;
        intent.current = crypto.randomUUID();
        setType(reviewDraft.type);
        setAmendmentStep(1);
        setName(target?.name ?? reviewDraft.name);
        setCategory(target?.category ?? reviewDraft.category);
        if (!target && reviewDraft.type === 'SKILL') {
          setAmendmentMode('new');
          setSkillType(reviewDraft.skillType ?? 'TECHNICAL');
          setVendor(reviewDraft.vendor ?? '');
        }
        setReason(
          'Please review this catalogue entry for a pending ' +
            (reviewDraft.type === 'SKILL' ? 'skill' : 'certificate') +
            ' claim.',
        );
        setProvider(target?.providerId ?? issuer?.id ?? '');
        setProviderName(
          target?.provider ?? (reviewDraft.type === 'CERTIFICATION' ? reviewDraft.provider : ''),
        );
        if (target) {
          setTarget(target.id);
          setSelectedMaster({ ...target, catalogueRevision: choices.revision });
          setAmendmentMode('edit');
          setSkillType(target.skillType ?? 'TECHNICAL');
          setVendor(target.vendor ?? '');
          setDescription(target.description ?? '');
          setActive(target.active !== false);
          setRelatedCertifications(
            (target.relatedCertifications ?? []).map(c => ({ ...c, id: c.id.toLowerCase() })),
          );
          setRelatedSkillIds((target.relatedSkillIds ?? []).map(id => id.toLowerCase()));
          setSuggestSkills(Boolean(target.relatedSkillIds?.length));
        }
        setPrefilled(true);
        return choices;
      })
      .then(choices => {
        if (!abort.signal.aborted) {
          setMasters(choices);
          setKnownSkills(prev => {
            const next = { ...prev };
            for (const skill of choices.skills ?? [])
              next[skill.id.toLowerCase()] = { name: skill.name, active: skill.active !== false };
            return next;
          });
        }
      })
      .catch(e => {
        if (abort.signal.aborted) return;
        if (workflowUnavailable(e)) {
          setMasters(undefined);
          setKnownSkills({});
        }
        setError(e.message);
      });
    return () => abort.abort();
  }, [needsMasters, view, masterPage, masterTerm, attempt]);
  useEffect(() => {
    setMatches(undefined);
  }, [matching, matchPage, matchAttempt]);
  useEffect(() => {
    if (!matching) return;
    const abort = new AbortController();
    authenticatedFetch(`/api/business/workflow/matches?id=${matching}&page=${matchPage}`, {
      signal: abort.signal,
    })
      .then(r => readApiResponse<Matches>(r, 'Matching could not be completed.'))
      .then(v => {
        if (!abort.signal.aborted) setMatches(v);
      })
      .catch(e => {
        if (abort.signal.aborted) return;
        if (workflowUnavailable(e)) setMatches(undefined);
        setError(e.message);
      });
    return () => abort.abort();
  }, [matching, matchPage, attempt, matchAttempt]);
  const start = () => {
    intent.current = crypto.randomUUID();
    setComposing(true);
    setAmendmentStep(0);
    setAmendmentMode('new');
    setSelectedMaster(undefined);
    setProviderName('');
    setType('CERTIFICATION');
    setSkillType('TECHNICAL');
    setVendor('');
    setRelatedSkillIds([]);
    setRelatedCertifications([]);
    setSuggestSkills(false);
    setPreview(undefined);
    setDecision(undefined);
    setError('');
    setName('');
    setCategory('');
    setDescription('');
    setReason('');
    setTarget('');
    setActive(true);
    setSkills([]);
    setCerts([]);
    setScope('');
    setProvider('');
    setMasterSearch('');
    setMasterTerm('');
    setMasterPage(1);
  };
  useEffect(() => {
    if (params.get('add') !== 'certification' || !masters) return;
    const next = new URLSearchParams(params);
    next.delete('add');
    setParams(next, { replace: true });
    if (!context.canAmend && !context.canApprove) return;
    start();
    setAmendmentStep(1);
  }, [params, masters, context.canAmend, context.canApprove, setParams]);
  async function prepare(command: { operation: string; payload: Record<string, unknown> }) {
    if (guard.current) return;
    guard.current = true;
    setBusy(true);
    setError('');
    try {
      setPreview(
        await readApiResponse<Preview>(
          await authenticatedFetch('/api/business/workflow/preview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(command),
          }),
          'This action could not be previewed.',
        ),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }
  async function submit() {
    if (guard.current || !preview) return;
    guard.current = true;
    setBusy(true);
    setError('');
    try {
      const saved = await readApiResponse<{ id: string }>(
        await authenticatedFetch('/api/business/workflow', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...preview.command, previewReceipt: preview.receipt }),
        }),
        'The result is uncertain. Refresh records before retrying.',
      );
      setPreview(undefined);
      setDecision(undefined);
      setComposing(false);
      setPage(1);
      if (reviewDraft) onReviewClose?.(true);
      else if (preview.command.operation === 'PROPOSE' && saved.id) {
        const next = new URLSearchParams(params);
        next.set('request', saved.id);
        setParams(next);
      }
      window.dispatchEvent(new Event('business-changed'));
      window.dispatchEvent(new Event('notifications-updated'));
    } catch (e) {
      setError(
        (e as Error).message + ' Refresh records to check whether it saved before retrying.',
      );
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }
  function draft() {
    if (!masters) return;
    if (reviewDraft && type === 'CERTIFICATION' && !provider) {
      setError(
        'Choose an approved provider. If the issuer is missing, request that provider first.',
      );
      return;
    }
    if (view === 'amendments' && type === 'CERTIFICATION') {
      const archived = unavailableMappedSkills(relatedSkillIds, knownSkills);
      if (archived.length) {
        setError(
          `Remove archived skill${archived.length > 1 ? 's' : ''} before saving: ${archived.join(', ')}.`,
        );
        return;
      }
    }
    if (view === 'amendments')
      void prepare({
        operation: directCatalogue ? 'SAVE_MASTER' : 'PROPOSE',
        payload: {
          id: intent.current,
          revision: selectedMaster?.catalogueRevision ?? masters.revision,
          type,
          targetId: target || null,
          name,
          category,
          description,
          ...(type === 'CERTIFICATION' && provider === '__new__' && directCatalogue
            ? { providerName }
            : { providerId: provider }),
          criteria: commonLevels().map(level => level.description),
          ...(type === 'SKILL'
            ? { relatedCertificationIds: relatedCertifications.map(c => c.id), skillType, vendor }
            : {}),
          ...(type === 'CERTIFICATION' ? { relatedSkillIds } : {}),
          reason,
          active,
        },
      });
    else
      void prepare({
        operation: 'SAVE_DEMAND',
        payload: {
          id: intent.current,
          revision: masters.revision,
          scopeId: scope,
          title: name,
          description,
          requirements: { skills, certifications: certs },
        },
      });
  }
  useEffect(() => {
    const ticket = params.get('draftTicket');
    if (!ticket || !masters || !context.actorId) return;
    const draft = businessDraftHandoff.take(context.actorId, ticket);
    const next = new URLSearchParams(params);
    next.delete('draftTicket');
    setParams(next, { replace: true });
    if (!draft) {
      setError('This draft expired or belongs to another session. Ask AI to prepare it again.');
      return;
    }
    if (
      (draft.kind === 'amendment_draft' && !context.canAmend && !context.canApprove) ||
      (draft.kind === 'demand_draft' && !context.canDemandCreate)
    ) {
      setError('This draft is no longer permitted.');
      return;
    }
    if ((draft.kind === 'amendment_draft') !== (view === 'amendments')) {
      setError('Open the matching draft section and ask AI again.');
      return;
    }
    start();
    setName(draft.title.slice(0, view === 'demand' ? 150 : 100));
    setDescription(draft.body.slice(0, 2000));
    setReason(draft.summary.slice(0, 1000));
    setTarget('');
    setPreview(undefined);
  }, [
    params,
    masters,
    context.actorId,
    context.canAmend,
    context.canApprove,
    context.canDemandCreate,
    view,
    setParams,
  ]);
  const choices =
    type === 'SKILL'
      ? masters?.skills
      : type === 'PROVIDER'
        ? masters?.providers
        : masters?.certifications;
  const masterTotal =
    view === 'demand'
      ? Math.max(
          masters?.providerTotal ?? 0,
          masters?.certificationTotal ?? 0,
          masters?.skillTotal ?? 0,
        )
      : amendmentStep === 1 && type === 'CERTIFICATION'
        ? Math.max(masters?.providerTotal ?? 0, masters?.skillTotal ?? 0)
        : amendmentStep === 1 || type === 'PROVIDER'
          ? (masters?.providerTotal ?? 0)
          : type === 'SKILL'
            ? (masters?.skillTotal ?? 0)
            : (masters?.certificationTotal ?? 0);
  const termKind = type === 'DOMAIN' || type === 'INDUSTRY' ? type : undefined;
  const typeLabel = termKind
    ? termKind === 'DOMAIN'
      ? 'Work domain'
      : 'Industry'
    : type === 'SKILL'
      ? skillType === 'FUNCTIONAL'
        ? 'Functional skill'
        : 'Technical skill'
      : type === 'PROVIDER'
        ? 'Provider'
        : 'Certification';
  function resetSelection(nextType: string, nextMode: 'new' | 'edit', nextSkillType = skillType) {
    if (nextType === type && nextMode === amendmentMode && nextSkillType === skillType) return;
    setType(nextType);
    setSkillType(nextSkillType);
    setVendor('');
    setAmendmentMode(nextMode);
    setTarget('');
    setSelectedMaster(undefined);
    if (amendmentMode !== 'new' || nextMode !== 'new') {
      setName('');
      setDescription('');
    }
    setCategory('');
    setProvider('');
    setProviderName('');
    setRelatedSkillIds([]);
    setRelatedCertifications([]);
    setSuggestSkills(false);
    setActive(true);
    setMasterSearch('');
    setMasterTerm('');
    setMasterPage(1);
    setError('');
  }
  function selectMaster(id: string) {
    const item = choices?.find(c => c.id === id);
    setTarget(id);
    setSelectedMaster(item ? { ...item, catalogueRevision: masters?.revision } : undefined);
    setName(item?.name ?? '');
    setCategory(item?.category ?? '');
    setSkillType(item?.skillType ?? 'TECHNICAL');
    setVendor(item?.vendor ?? '');
    setProvider(item?.providerId ?? '');
    setProviderName(item?.provider ?? '');
    setDescription(item?.description ?? '');
    setRelatedSkillIds((item?.relatedSkillIds ?? []).map(id => id.toLowerCase()));
    setActive(item?.active ?? true);
    setRelatedCertifications(
      (item?.relatedCertifications ?? []).map(c => ({ ...c, id: c.id.toLowerCase() })),
    );
    setSuggestSkills(!!item?.relatedSkillIds?.length);
  }
  function nextAmendmentStep() {
    if (!termKind && amendmentMode === 'edit' && !target) {
      setError('Choose the catalogue entry you want to update.');
      return;
    }
    setMasterSearch('');
    setMasterTerm('');
    setMasterPage(1);
    setError('');
    setAmendmentStep(1);
  }
  const reviewQueue = catalogueReviewQueue && directCatalogue;
  const actions = reviewQueue ? (
    <button
      type="button"
      className="secondary-button"
      disabled={!list || busy}
      onClick={() => setAttempt(n => n + 1)}
    >
      <RotateCcw size={15} aria-hidden="true" /> Refresh requests
    </button>
  ) : (
    <>
      {catalogueBulkAction}
      <button
        type="button"
        className={actionsContainer ? 'admin-primary' : 'primary-button'}
        disabled={
          (catalogueMode && !masters) ||
          (!catalogueMode && !list) ||
          (view === 'amendments'
            ? !context.canAmend && !context.canApprove
            : !context.canDemandCreate)
        }
        onClick={() => {
          start();
          if (catalogueMode) setAmendmentStep(1);
        }}
      >
        <Plus size={15} aria-hidden="true" />
        {view === 'amendments'
          ? catalogueMode
            ? directCatalogue
              ? 'Add certification'
              : 'Request certification'
            : directCatalogue
              ? 'Add catalogue entry'
              : 'New catalogue request'
          : 'New demand'}
      </button>
    </>
  );
  const overview = (
    <>
      <div className="bo-record-heading">
        <div>
          <h2>
            {catalogueMode
              ? 'Certifications'
              : view === 'amendments'
                ? reviewQueue
                  ? 'Catalogue approvals'
                  : 'Catalogue requests'
                : 'Demand & matching'}
          </h2>
          <p className="bo-note">
            {view === 'amendments'
              ? reviewQueue
                ? 'Review requests for skills, certifications and issuers here. For domain and industry requests, open Domains & industries.'
                : directCatalogue
                  ? catalogueMode
                    ? 'Manage published certifications and their issuers.'
                    : 'Add or update catalogue entries directly.'
                  : 'Request a catalogue addition or amendment. An authorized administrator decides on it before the catalogue changes.'
              : 'Match explicit requirements against approved skills and current approved credentials. Missing evidence means “not established”; availability is not assessed.'}
          </p>
        </div>
        {actionsContainer ? createPortal(actions, actionsContainer) : actions}
      </div>
      {error && (
        <p className="bo-error" role="alert">
          {error}{' '}
          <button
            type="button"
            className="secondary-button bo-btn-sm"
            onClick={() => {
              setPreview(undefined);
              setDecision(undefined);
              setAttempt(n => n + 1);
            }}
          >
            <RotateCcw size={13} aria-hidden="true" />
            Refresh records
          </button>
        </p>
      )}
      {catalogueMode && (
        <>
          <div className="bo-record-filters catalogue-cert-filters">
            <input
              aria-label="Search catalogue certifications"
              placeholder="Search certification or issuer"
              value={masterSearch}
              maxLength={100}
              onChange={e => setMasterSearch(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  setMasterTerm(masterSearch);
                  setMasterPage(1);
                }
              }}
            />
            <button
              className="secondary-button"
              onClick={() => {
                setMasterTerm(masterSearch);
                setMasterPage(1);
              }}
            >
              Search
            </button>
          </div>
          {!masters && !error && <p role="status">Loading certifications...</p>}
          {masters && (
            <>
              <div className="bo-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Certification</th>
                      <th>Issuer</th>
                      <th>Category</th>
                      <th>Availability</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {masters.certifications.map(c => (
                      <tr key={c.id}>
                        <td>
                          <strong>{c.name}</strong>
                          {c.description && <p>{c.description}</p>}
                          <small>{c.relatedSkillIds?.length ?? 0} suggested skills</small>
                        </td>
                        <td>{c.provider}</td>
                        <td>{c.category}</td>
                        <td>{c.active === false ? 'Retired' : 'Available'}</td>
                        <td>
                          <button
                            className="secondary-button"
                            onClick={() => {
                              start();
                              setType('CERTIFICATION');
                              setAmendmentMode('edit');
                              setTarget(c.id);
                              setSelectedMaster({ ...c, catalogueRevision: masters.revision });
                              setName(c.name);
                              setCategory(c.category ?? '');
                              setDescription(c.description ?? '');
                              setProvider(c.providerId ?? '');
                              setProviderName(c.provider ?? '');
                              setRelatedSkillIds(
                                (c.relatedSkillIds ?? []).map(id => id.toLowerCase()),
                              );
                              setSuggestSkills(!!c.relatedSkillIds?.length);
                              setActive(c.active !== false);
                              setAmendmentStep(1);
                            }}
                          >
                            {directCatalogue ? 'Edit certification' : 'Request amendment'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!masters.certifications.length && (
                  <div className="bo-empty">
                    <p>No matching certifications. Try another search or add a new entry.</p>
                    <AskCatalogueGenie kind="certificate" search={masterTerm} />
                  </div>
                )}
              </div>
              <footer className="bo-pagination">
                <span>
                  {masters.certificationTotal} certifications - page {masterPage}
                </span>
                <button
                  className="secondary-button"
                  disabled={masterPage <= 1}
                  onClick={() => setMasterPage(n => n - 1)}
                >
                  Previous
                </button>
                <button
                  className="secondary-button"
                  disabled={masterPage * masters.pageSize >= masters.certificationTotal}
                  onClick={() => setMasterPage(n => n + 1)}
                >
                  Next
                </button>
              </footer>
            </>
          )}
        </>
      )}
      {!catalogueMode && !list && !error && (
        <div className="bo-skeleton" aria-label="Loading workflow records" />
      )}
      {!catalogueMode && list && (
        <>
          <div className="bo-table-wrap">
            <table>
              <thead>
                <tr>
                  {view === 'amendments' ? (
                    <>
                      <th>Definition</th>
                      <th>Proposer</th>
                      <th>Status</th>
                      <th>Reason / feedback</th>
                      <th>Action</th>
                    </>
                  ) : (
                    <>
                      <th>Demand</th>
                      <th>Scope</th>
                      <th>Requirements</th>
                      <th>Action</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {(reviewQueue
                  ? [...list.rows].sort(
                      (a, b) =>
                        Number((b as Amendment).status === 'SUBMITTED') -
                        Number((a as Amendment).status === 'SUBMITTED'),
                    )
                  : list.rows
                ).map(row =>
                  view === 'amendments'
                    ? (() => {
                        const a = row as Amendment;
                        return (
                          <tr key={a.id}>
                            <td>
                              <button
                                type="button"
                                className="secondary-button bo-btn-sm"
                                onClick={() => {
                                  const next = new URLSearchParams(params);
                                  next.set('request', a.id);
                                  setParams(next);
                                }}
                              >
                                View request
                              </button>
                              {String(a.definition.name)}
                              <small> · {a.type}</small>
                            </td>
                            <td>{a.employee}</td>
                            <td>
                              <span
                                className={
                                  a.status === 'SUBMITTED' ? 'catalogue-pending' : undefined
                                }
                              >
                                {(
                                  {
                                    SUBMITTED: 'Pending admin approval',
                                    APPROVED: 'Approved',
                                    REJECTED: 'Not approved',
                                  } as Record<string, string>
                                )[a.status] ?? a.status}
                              </span>
                            </td>
                            <td>
                              <p>
                                <strong>Reason:</strong> {a.reason}
                              </p>
                              {a.decisionNote && (
                                <p>
                                  <strong>Admin feedback:</strong> {a.decisionNote}
                                </p>
                              )}
                              {a.createdAt && (
                                <small>
                                  Submitted {new Date(a.createdAt).toLocaleDateString()}
                                </small>
                              )}
                              {a.decidedAt && (
                                <small>
                                  {' '}
                                  · Decided {new Date(a.decidedAt).toLocaleDateString()}
                                </small>
                              )}
                              <details
                                onToggle={event => {
                                  const open = event.currentTarget.open;
                                  setOpenDefinitions(previous => {
                                    if (previous.has(a.id) === open) return previous;
                                    const next = new Set(previous);
                                    if (open) next.add(a.id);
                                    else next.delete(a.id);
                                    return next;
                                  });
                                }}
                              >
                                <summary>Definition details</summary>
                                <DefinitionPreview
                                  details={a.definition}
                                  masters={masters}
                                  context={context}
                                />
                              </details>
                            </td>
                            <td>
                              {context.canApprove &&
                                list.canApprove &&
                                a.status === 'SUBMITTED' && (
                                  <>
                                    <button
                                      type="button"
                                      className="secondary-button bo-btn-sm bo-btn-approve"
                                      onClick={() => {
                                        setDecision({
                                          operation: 'APPROVE_AMENDMENT',
                                          payload: { id: a.id, revision: a.revision },
                                        });
                                        setNote('');
                                        setError('');
                                      }}
                                    >
                                      <Check size={13} aria-hidden="true" />
                                      Open approval
                                    </button>
                                    <button
                                      type="button"
                                      className="secondary-button bo-btn-sm bo-btn-reject"
                                      onClick={() => {
                                        setDecision({
                                          operation: 'REJECT_AMENDMENT',
                                          payload: { id: a.id, revision: a.revision },
                                        });
                                        setNote('');
                                        setError('');
                                      }}
                                    >
                                      <X size={13} aria-hidden="true" />
                                      Reject
                                    </button>
                                  </>
                                )}
                            </td>
                          </tr>
                        );
                      })()
                    : (() => {
                        const d = row as Demand;
                        return (
                          <tr key={d.id}>
                            <td>
                              <strong>{d.title}</strong>
                              <p className="bo-note">{d.description}</p>
                            </td>
                            <td>{organizationKindLabel(d.scopeKind)}</td>
                            <td>
                              {d.requirements.skills.length} skills ·{' '}
                              {d.requirements.certifications.length} credentials
                            </td>
                            <td>
                              <button
                                type="button"
                                className="secondary-button bo-btn-sm"
                                disabled={!context.canMatch}
                                onClick={() => {
                                  setMatching(d.id);
                                  setMatchPage(1);
                                  setMatches(undefined);
                                  setMatchAttempt(n => n + 1);
                                }}
                              >
                                <Search size={13} aria-hidden="true" />
                                Find matches
                              </button>
                            </td>
                          </tr>
                        );
                      })(),
                )}
              </tbody>
            </table>
            {!list.rows.length && (
              <p className="bo-empty">
                {view === 'amendments'
                  ? reviewQueue
                    ? 'No catalogue requests awaiting review.'
                    : 'No catalogue requests yet.'
                  : 'Create a demand to explore explainable matches in your scope.'}
              </p>
            )}
          </div>
          <footer className="bo-pagination">
            <span>
              {list.total} records · page {page}
            </span>
            <button
              type="button"
              className="secondary-button"
              disabled={page <= 1}
              onClick={() => setPage(n => n - 1)}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              Previous
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={page * list.pageSize >= list.total}
              onClick={() => setPage(n => n + 1)}
            >
              Next
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </footer>
        </>
      )}
      {matching && (
        <section className="bo-panel">
          <h2>Candidate matches</h2>
          <p className="bo-note">
            {matches
              ? 'As of ' + new Date(matches.asOf).toLocaleString()
              : 'Checking current approved records…'}
            . Exact master credential name and provider matching; expired credentials are excluded.
          </p>
          {matches && (
            <>
              <div className="bo-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th>Coverage</th>
                      <th>Criteria</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {matches.rows.map(p => (
                      <tr key={p.id}>
                        <td>
                          <strong>{p.employee}</strong>
                          <p className="bo-note">{p.employeeCode}</p>
                        </td>
                        <td>
                          {p.matched} / {matches.required}
                          <p>
                            {p.eligible
                              ? 'Requirements established'
                              : 'Some requirements not established'}
                          </p>
                        </td>
                        <td>
                          {p.criteria.map(c => (
                            <p key={c.type + c.name}>
                              {c.matched ? '✓' : '—'} {c.name}
                              <small> · {peopleCriterionLabel(c.criterion)}</small>
                            </p>
                          ))}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="secondary-button bo-btn-sm"
                            disabled={!context.canShortlist || !p.eligible || p.shortlisted}
                            onClick={() => {
                              setDecision({
                                operation: 'SHORTLIST',
                                payload: {
                                  id: matches.id,
                                  revision: matches.revision,
                                  personId: p.id,
                                },
                              });
                              setNote('');
                            }}
                          >
                            <Plus size={13} aria-hidden="true" />
                            {p.shortlisted ? 'Shortlisted' : 'Open shortlist'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!matches.rows.length && (
                  <p className="bo-empty">No current authorized candidates in this demand scope.</p>
                )}
              </div>
              <footer className="bo-pagination">
                <span>
                  {matches.total} candidates · page {matchPage}
                </span>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={matchPage <= 1}
                  onClick={() => setMatchPage(n => n - 1)}
                >
                  <ChevronLeft size={14} aria-hidden="true" />
                  Previous
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={matchPage * matches.pageSize >= matches.total}
                  onClick={() => setMatchPage(n => n + 1)}
                >
                  Next
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              </footer>
            </>
          )}
        </section>
      )}
    </>
  );
  return (
    <section className={reviewDraft ? undefined : 'bo-panel'}>
      {!reviewDraft && overview}
      {reviewDraft && !prefilled && (
        <FormDialog title="Catalogue amendment request" onClose={() => onReviewClose?.(false)}>
          {error ? (
            <p role="alert">
              {error}{' '}
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setAttempt(n => n + 1);
                }}
              >
                Retry
              </button>
            </p>
          ) : (
            <p role="status">Checking catalogue entries…</p>
          )}
        </FormDialog>
      )}
      {composing && !preview && termKind && amendmentStep === 1 && (
        <ExperienceCatalogueEntryDialog
          kind={termKind}
          mode={amendmentMode}
          direct={experienceCatalogueAllowed}
          initialName={name}
          initialReason={reason.slice(0, 500)}
          onClose={() => setComposing(false)}
          onBack={() => setAmendmentStep(0)}
          onSaved={() => {
            setComposing(false);
            window.dispatchEvent(new Event('business-changed'));
          }}
        />
      )}
      {prefilled && composing && !preview && !(termKind && amendmentStep === 1) && (
        <FormDialog
          title={
            view === 'amendments'
              ? amendmentStep === 0
                ? 'Add or amend a catalogue entry'
                : `${amendmentMode === 'new' ? 'Add' : 'Amend'} ${typeLabel.toLowerCase()}`
              : 'New scoped demand'
          }
          className={
            reviewDraft
              ? 'bo-amendment-dialog bo-review-request'
              : view === 'amendments'
                ? 'bo-amendment-dialog'
                : ''
          }
          subtitle={
            view === 'amendments'
              ? termKind
                ? 'Add a term to the experience catalogue or request a change for review.'
                : directCatalogue
                  ? 'Save directly to the catalogue after reviewing your changes.'
                  : 'Suggest a catalogue change for review.'
              : undefined
          }
          page={view === 'amendments' ? amendmentStep : undefined}
          initialFocus={reviewDraft ? 'input[name="catalogue-entry-name"]' : undefined}
          busy={busy}
          onClose={() => (reviewDraft ? onReviewClose?.(false) : setComposing(false))}
          onSubmit={view === 'amendments' && amendmentStep === 0 ? nextAmendmentStep : draft}
          formId="business-compose"
          footer={
            <>
              {!reviewDraft && view === 'amendments' && amendmentStep === 1 && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => {
                    setMasterSearch('');
                    setMasterTerm('');
                    setMasterPage(1);
                    setError('');
                    setAmendmentStep(0);
                  }}
                >
                  <ChevronLeft size={14} aria-hidden="true" /> Back
                </button>
              )}
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={() => (reviewDraft ? onReviewClose?.(false) : setComposing(false))}
              >
                Cancel
              </button>
              {view === 'amendments' && amendmentStep === 0 ? (
                <button
                  key="next-amendment-step"
                  type="button"
                  className="primary-button"
                  disabled={
                    busy || (!termKind && amendmentMode === 'edit' && (!target || !masters))
                  }
                  onClick={nextAmendmentStep}
                >
                  Next: entry details <ArrowRight size={14} aria-hidden="true" />
                </button>
              ) : (
                <button
                  key="preview-proposal"
                  className="primary-button"
                  disabled={busy || !masters}
                  type="submit"
                  form="business-compose"
                >
                  {view === 'amendments'
                    ? directCatalogue
                      ? 'Preview changes'
                      : 'Preview request'
                    : 'Preview proposal'}{' '}
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
              )}
            </>
          }
        >
          {view === 'amendments' && !reviewDraft && (
            <div
              className="bo-amendment-progress"
              aria-label={directCatalogue ? 'Catalogue save steps' : 'Request steps'}
            >
              <span aria-current={amendmentStep === 0 ? 'step' : undefined}>1 · Choose change</span>
              <span aria-current={amendmentStep === 1 ? 'step' : undefined}>2 · Entry details</span>
              <span>{directCatalogue ? '3 · Preview & save' : '3 · Preview & submit'}</span>
            </div>
          )}
          <div className="bo-page bo-admin-form">
            {view === 'amendments' && amendmentStep === 0 && (
              <section className="bo-full bo-amendment-choice">
                <h3>What would you like to change?</h3>
                <div
                  className="bo-amendment-options"
                  role="group"
                  aria-label="Catalogue entry type"
                >
                  {(
                    [
                      { type: 'SKILL', label: 'Technical skill', skillType: 'TECHNICAL' },
                      { type: 'SKILL', label: 'Functional skill', skillType: 'FUNCTIONAL' },
                      { type: 'CERTIFICATION', label: 'Certification' },
                      { type: 'PROVIDER', label: 'Provider' },
                      ...(experienceCatalogueAllowed || experienceRequestsAllowed
                        ? [
                            { type: 'DOMAIN', label: 'Work domain' },
                            { type: 'INDUSTRY', label: 'Industry' },
                          ]
                        : []),
                    ] as const
                  ).map(option => (
                    <button
                      type="button"
                      key={option.label}
                      aria-pressed={
                        type === option.type &&
                        (!('skillType' in option) || option.skillType === skillType)
                      }
                      onClick={() =>
                        resetSelection(
                          option.type,
                          !experienceRequestsAllowed &&
                            (option.type === 'DOMAIN' || option.type === 'INDUSTRY')
                            ? 'new'
                            : amendmentMode,
                          'skillType' in option ? option.skillType : 'TECHNICAL',
                        )
                      }
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <h3>What needs to happen?</h3>
                <div className="bo-amendment-options" role="group" aria-label="Request action">
                  <button
                    type="button"
                    aria-pressed={amendmentMode === 'new'}
                    onClick={() => resetSelection(type, 'new')}
                  >
                    <strong>Add a new entry</strong>
                    <span>Something is missing from the catalogue.</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={amendmentMode === 'edit'}
                    disabled={Boolean(termKind && !experienceRequestsAllowed)}
                    onClick={() => resetSelection(type, 'edit')}
                  >
                    <strong>Update an existing entry</strong>
                    <span>
                      {termKind
                        ? 'Request a name correction for review.'
                        : 'Correct details or retire an outdated entry.'}
                    </span>
                  </button>
                </div>
                {amendmentMode === 'new' && (
                  <p className="bo-note">Next, enter the new {typeLabel.toLowerCase()} details.</p>
                )}
              </section>
            )}
            {view === 'amendments' && amendmentStep === 1 && (
              <section className="bo-full bo-amendment-summary">
                <strong>
                  {amendmentMode === 'edit'
                    ? `Update ${typeLabel.toLowerCase()}: ${selectedMaster?.name ?? name}`
                    : `Add a new ${typeLabel.toLowerCase()}`}
                </strong>
                <p>
                  {directCatalogue
                    ? 'Check and confirm to save this catalogue entry. No amendment request is created.'
                    : amendmentMode === 'edit'
                      ? 'The existing catalogue entry stays unchanged until an administrator approves your request.'
                      : 'Your request must be approved before this entry appears in the catalogue.'}
                </p>
              </section>
            )}
            {(view === 'demand' ||
              (amendmentStep === 0 && amendmentMode === 'edit' && !termKind) ||
              (amendmentStep === 1 && type === 'CERTIFICATION')) && (
              <div className="bo-full bo-record-filters bo-choice-search">
                <div className="bo-filter-search-label">
                  <label htmlFor="bo-definition-search">
                    {view === 'demand'
                      ? 'Search approved definitions'
                      : amendmentStep === 1
                        ? 'Find approved providers or related skills'
                        : `Find an existing ${typeLabel.toLowerCase()}`}
                  </label>
                  <div className="bo-search-field-wrap">
                    <Search size={15} className="bo-search-icon" aria-hidden="true" />
                    <input
                      id="bo-definition-search"
                      maxLength={100}
                      value={masterSearch}
                      onChange={e => setMasterSearch(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          setMasterTerm(masterSearch);
                          setMasterPage(1);
                        }
                      }}
                      placeholder={
                        view === 'demand'
                          ? 'Skill, credential or provider…'
                          : amendmentStep === 1
                            ? 'Search provider or skill name…'
                            : `Search ${typeLabel.toLowerCase()} name…`
                      }
                    />
                    {masterSearch && (
                      <button
                        type="button"
                        className="bo-search-clear"
                        aria-label="Clear search"
                        onClick={() => {
                          setMasterSearch('');
                          setMasterTerm('');
                          setMasterPage(1);
                        }}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="secondary-button bo-filter-action-btn"
                  onClick={() => {
                    setMasterTerm(masterSearch);
                    setMasterPage(1);
                  }}
                >
                  <Search size={14} aria-hidden="true" />
                  Search
                </button>
                {(view === 'demand' ||
                  masterPage > 1 ||
                  masterTotal > (masters?.pageSize ?? 20)) && (
                  <>
                    <button
                      type="button"
                      className="secondary-button bo-filter-action-btn"
                      disabled={masterPage <= 1}
                      onClick={() => setMasterPage(n => n - 1)}
                    >
                      <ChevronLeft size={14} aria-hidden="true" />
                      Previous results
                    </button>
                    <button
                      type="button"
                      className="secondary-button bo-filter-action-btn"
                      disabled={!masters || masterPage * masters.pageSize >= masterTotal}
                      onClick={() => setMasterPage(n => n + 1)}
                    >
                      Next results
                      <ChevronRight size={14} aria-hidden="true" />
                    </button>
                  </>
                )}
                <p className="bo-note">
                  {masters
                    ? `Page ${masters.page} · ${masterTotal} matching entries. ${view === 'demand' ? `${skills.length} skills and ${certs.length} credentials selected across pages.` : ''}`
                    : 'Loading choices…'}
                </p>
              </div>
            )}
            {view === 'amendments' &&
              amendmentStep === 0 &&
              amendmentMode === 'edit' &&
              !termKind && (
                <label className="bo-full">
                  Existing {type === 'SKILL' ? 'skill' : typeLabel.toLowerCase()}{' '}
                  <span className="bo-required">*</span>
                  <select
                    value={target}
                    onChange={e => selectMaster(e.target.value)}
                    disabled={!masters}
                  >
                    <option value="">Choose an entry to update</option>
                    {target && !choices?.some(c => c.id === target) && (
                      <option value={target}>{selectedMaster?.name ?? name}</option>
                    )}
                    {choices?.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {type === 'SKILL'
                          ? c.skillType === 'FUNCTIONAL'
                            ? ' · Functional'
                            : ' · Technical'
                          : ''}
                        {type === 'SKILL' && c.vendor ? ` · ${c.vendor}` : ''}
                        {c.active === false ? ' (retired)' : ''}
                      </option>
                    ))}
                  </select>
                  {masters && !choices?.length && (
                    <span className="bo-note">
                      No matching entries. Try another search or choose Add a new entry.
                    </span>
                  )}
                </label>
              )}
            {(view === 'demand' || amendmentStep === 1) && (
              <>
                <label>
                  <span>
                    Name <span className="bo-required">*</span>
                  </span>
                  <input
                    name="catalogue-entry-name"
                    required
                    maxLength={view === 'demand' ? 150 : 100}
                    placeholder={
                      type === 'CERTIFICATION'
                        ? 'e.g. Oracle Cloud Infrastructure Foundations Associate'
                        : type === 'SKILL'
                          ? 'e.g. Oracle HCM'
                          : 'e.g. Oracle'
                    }
                    value={name}
                    onChange={e => setName(e.target.value)}
                  />
                </label>
                {view === 'amendments' && type === 'SKILL' && (
                  <>
                    <label>
                      Skill type
                      <select
                        value={skillType}
                        onChange={e =>
                          setSkillType(e.target.value === 'FUNCTIONAL' ? 'FUNCTIONAL' : 'TECHNICAL')
                        }
                      >
                        <option value="TECHNICAL">Technical</option>
                        <option value="FUNCTIONAL">Functional</option>
                      </select>
                    </label>
                    {skillType === 'FUNCTIONAL' && (
                      <label>
                        Vendor
                        <input
                          required
                          value={vendor}
                          placeholder="e.g. Oracle or SAP"
                          maxLength={100}
                          onChange={e => setVendor(e.target.value)}
                        />
                      </label>
                    )}
                  </>
                )}
                {view === 'amendments' &&
                  type !== 'PROVIDER' &&
                  !(type === 'SKILL' && skillType === 'FUNCTIONAL') && (
                    <label>
                      <span>
                        Category <span className="bo-required">*</span>
                      </span>
                      <input
                        required
                        maxLength={80}
                        value={category}
                        onChange={e => setCategory(e.target.value)}
                      />
                    </label>
                  )}
                {view === 'amendments' && type === 'CERTIFICATION' && (
                  <label>
                    <span>
                      Provider <span className="bo-required">*</span>
                    </span>
                    <select
                      required
                      value={provider}
                      onChange={e => {
                        setProvider(e.target.value);
                        setProviderName(
                          masters?.providers.find(p => p.id === e.target.value)?.name ?? '',
                        );
                      }}
                    >
                      <option value="">
                        {reviewDraft && providerName
                          ? providerName + ' · Select approved provider'
                          : 'Choose approved provider'}
                      </option>
                      {directCatalogue && <option value="__new__">Enter a new issuer</option>}
                      {provider &&
                        provider !== '__new__' &&
                        !masters?.providers.some(p => p.id === provider) && (
                          <option value={provider}>
                            {providerName || 'Previously selected provider'}
                          </option>
                        )}
                      {masters?.providers
                        .filter(p => p.active !== false)
                        .map(p => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                    <span className="bo-note">
                      {directCatalogue
                        ? 'Choose the issuing organization. A new issuer is saved with this certification; an existing matching issuer is reused.'
                        : reviewDraft
                          ? 'Use the provider search below. If the issuer is missing, request that provider first.'
                          : 'Use the provider search above. If the issuer is missing, request that provider first.'}
                    </span>
                    {reviewDraft?.type === 'CERTIFICATION' && !provider && (
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={busy}
                        onClick={() => {
                          resetSelection('PROVIDER', 'new');
                          setName(reviewDraft.provider);
                          setReason('Please add this issuer for a pending certificate claim.');
                          setMasterTerm(reviewDraft.provider);
                        }}
                      >
                        Request provider first
                      </button>
                    )}
                  </label>
                )}
                {view === 'amendments' &&
                  type === 'CERTIFICATION' &&
                  directCatalogue &&
                  provider === '__new__' && (
                    <label>
                      New issuer name
                      <input
                        aria-label="New issuer name"
                        required
                        maxLength={100}
                        placeholder="e.g. Oracle"
                        value={providerName}
                        onChange={e => setProviderName(e.target.value)}
                      />
                    </label>
                  )}
                <label className="bo-full">
                  Description - Optional
                  <textarea
                    placeholder={
                      type === 'CERTIFICATION'
                        ? 'e.g. Validates foundational knowledge of Oracle Cloud services.'
                        : 'e.g. Configure Oracle HCM employee records and core HR workflows.'
                    }
                    maxLength={2000}
                    value={description}
                    onChange={e => setDescription(e.target.value)}
                  />
                </label>
                {view === 'amendments' && type === 'CERTIFICATION' && (
                  <fieldset className="bo-panel catalogue-association">
                    <legend>Associated catalogue skills - Optional</legend>
                    <p className="bo-note">
                      Suggest these skills when this credential is selected. Employees confirm each
                      skill and its proficiency. They may skip these suggestions, choose any other
                      published skill, add extra skills, or submit the certification on its own.
                    </p>
                    <div className="catalogue-choice-row">
                      <label>
                        <input
                          type="radio"
                          name="certification-skill-suggestions"
                          checked={!suggestSkills}
                          onChange={() => {
                            setSuggestSkills(false);
                            setRelatedSkillIds([]);
                          }}
                        />
                        No default skill suggestions
                      </label>
                      <label>
                        <input
                          type="radio"
                          name="certification-skill-suggestions"
                          checked={suggestSkills}
                          onChange={() => setSuggestSkills(true)}
                        />
                        Suggest related skills
                      </label>
                    </div>
                    {suggestSkills && (
                      <>
                        <span>{relatedSkillIds.length}/20 selected</span>
                        <div className="catalogue-selected">
                          {relatedSkillIds.map(id => (
                            <button
                              type="button"
                              className="secondary-button"
                              key={id}
                              onClick={() =>
                                setRelatedSkillIds(previous => previous.filter(v => v !== id))
                              }
                            >
                              Remove {mappedSkillLabel(id, knownSkills)} x
                            </button>
                          ))}
                        </div>
                        <div className="bo-mapping-options">
                          {(masters?.skills ?? [])
                            .filter(skill => skill.active !== false)
                            .map(skill => (
                              <label key={skill.id}>
                                <input
                                  type="checkbox"
                                  checked={relatedSkillIds.includes(skill.id.toLowerCase())}
                                  disabled={
                                    busy ||
                                    (!relatedSkillIds.includes(skill.id.toLowerCase()) &&
                                      relatedSkillIds.length >= 20)
                                  }
                                  onChange={e =>
                                    setRelatedSkillIds(previous =>
                                      e.target.checked
                                        ? [...previous, skill.id.toLowerCase()]
                                        : previous.filter(id => id !== skill.id.toLowerCase()),
                                    )
                                  }
                                />
                                {skill.name}
                              </label>
                            ))}
                        </div>
                        <p className="bo-note">
                          Use the catalogue search above to find more skills. Selections stay
                          selected across search results.
                        </p>
                      </>
                    )}
                  </fieldset>
                )}
                {view === 'amendments' ? (
                  <>
                    <label className="bo-check">
                      <input
                        type="checkbox"
                        checked={active}
                        onChange={e => setActive(e.target.checked)}
                      />{' '}
                      Keep this entry available in the catalogue
                    </label>
                    {type === 'SKILL' && (
                      <div className="bo-full">
                        <CommonProficiency />
                        <CatalogueCertificationPicker
                          value={relatedCertifications}
                          onChange={setRelatedCertifications}
                          disabled={busy}
                        />
                      </div>
                    )}
                    <label className="bo-full">
                      {directCatalogue ? (
                        'Change note - Optional'
                      ) : (
                        <>
                          Why is this change needed? <span className="bo-required">*</span>
                        </>
                      )}
                      <textarea
                        required={!directCatalogue}
                        maxLength={1000}
                        value={reason}
                        onChange={e => setReason(e.target.value)}
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <label>
                      Demand scope <span className="bo-required">*</span>
                      <select required value={scope} onChange={e => setScope(e.target.value)}>
                        <option value="">Choose an allowed scope</option>
                        {context.scopes
                          .filter(s => s.effect === 'ALLOW')
                          .map(s => (
                            <option key={s.id} value={s.id}>
                              {s.label} · {s.kind}
                            </option>
                          ))}
                      </select>
                    </label>
                    <fieldset className="bo-full">
                      <legend>
                        Requirements <span className="bo-required">*</span> · choose 1–20 skills /
                        credentials
                      </legend>
                      <p>Approved skills</p>
                      {masters?.skills.map(s => (
                        <div key={s.id} className="bo-check">
                          <label className="bo-check">
                            <input
                              type="checkbox"
                              checked={skills.some(r => r.id === s.id)}
                              onChange={e =>
                                setSkills(rows =>
                                  e.target.checked
                                    ? [...rows, { id: s.id, minRank: 1 }]
                                    : rows.filter(r => r.id !== s.id),
                                )
                              }
                            />
                            {s.name}
                          </label>
                          {skills.some(r => r.id === s.id) && (
                            <select
                              aria-label={'Minimum level for ' + s.name}
                              value={skills.find(r => r.id === s.id)?.minRank}
                              onChange={e =>
                                setSkills(rows =>
                                  rows.map(r =>
                                    r.id === s.id ? { ...r, minRank: Number(e.target.value) } : r,
                                  ),
                                )
                              }
                            >
                              {[1, 2, 3, 4].map(n => (
                                <option key={n} value={n}>
                                  {displayProficiencyName(n)} or above
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      ))}
                    </fieldset>
                    <fieldset className="bo-full">
                      <legend>Current credential requirements</legend>
                      {masters?.certifications.map(c => (
                        <label key={c.id} className="bo-check">
                          <input
                            type="checkbox"
                            checked={certs.includes(c.id)}
                            onChange={e =>
                              setCerts(rows =>
                                e.target.checked ? [...rows, c.id] : rows.filter(id => id !== c.id),
                              )
                            }
                          />
                          {c.name} · {c.provider}
                        </label>
                      ))}
                    </fieldset>
                  </>
                )}
              </>
            )}
          </div>
          {error && (
            <p className="bo-error" role="alert">
              {error}
            </p>
          )}
        </FormDialog>
      )}
      {decision && !preview && (
        <FormDialog
          title={
            decision.operation === 'SHORTLIST'
              ? 'Open candidate shortlist'
              : 'Open catalogue decision'
          }
          onClose={() => setDecision(undefined)}
          busy={busy}
          onSubmit={() => void prepare({ ...decision, payload: { ...decision.payload, note } })}
          formId="business-decision"
          footer={
            <button
              type="submit"
              form="business-decision"
              className="primary-button"
              disabled={
                busy ||
                (decision.operation !== 'SHORTLIST' &&
                  (!requestDetail ||
                    Boolean(requestError) ||
                    (decision.operation === 'APPROVE_AMENDMENT' &&
                      requestDetail.targetChanged === true)))
              }
            >
              Preview decision
              <ArrowRight size={14} aria-hidden="true" />
            </button>
          }
        >
          {decision.operation !== 'SHORTLIST' &&
            (() => {
              const request = list?.rows.find(row => row.id === decision.payload.id) as
                Amendment | undefined;
              return request ? (
                <section className="bo-amendment-summary">
                  <strong>
                    {request.type === 'SKILL'
                      ? 'Skill'
                      : request.type === 'PROVIDER'
                        ? 'Provider'
                        : 'Certification'}{' '}
                    request
                  </strong>
                  <p>Requested by {request.employee}</p>
                  <p>Reason: {request.reason}</p>
                  {requestDetail ? (
                    <>
                      {requestError && <p role="alert">{requestError}</p>}
                      <AmendmentComparison
                        request={requestDetail}
                        masters={masters}
                        context={context}
                      />
                    </>
                  ) : (
                    <p>{requestError || 'Loading current catalogue details…'}</p>
                  )}
                </section>
              ) : null;
            })()}
          <label>
            Decision note <span className="bo-required">*</span>
            <textarea
              required
              maxLength={1000}
              value={note}
              onChange={e => setNote(e.target.value)}
            />
          </label>
          {error && (
            <p role="alert" className="bo-error">
              {error}
            </p>
          )}
        </FormDialog>
      )}
      {preview && (
        <FormDialog
          title="Preview & confirm"
          className={reviewDraft ? 'bo-review-request' : undefined}
          busy={busy}
          onClose={() => setPreview(undefined)}
          footer={
            <>
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={() => setPreview(undefined)}
              >
                Back
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={busy}
                onClick={() => void submit()}
              >
                <Check size={14} aria-hidden="true" />
                {(
                  {
                    PROPOSE: 'Submit amendment request',
                    SAVE_MASTER: 'Save catalogue entry',
                    SAVE_DEMAND: 'Create demand',
                    APPROVE_AMENDMENT: 'Approve amendment',
                    REJECT_AMENDMENT: 'Reject amendment',
                    SHORTLIST: 'Add to shortlist',
                  } as Record<string, string>
                )[preview.command.operation] ?? 'Confirm'}
              </button>
            </>
          }
        >
          <p>
            Check the details before confirming. The app checks that your access and the record are
            still current, and records the change in history.
          </p>
          {['PROPOSE', 'SAVE_MASTER'].includes(preview.command.operation) && (
            <section className="bo-amendment-summary">
              <strong>
                {preview.command.operation === 'SAVE_MASTER'
                  ? preview.command.payload.targetId
                    ? 'Update catalogue entry'
                    : 'Add catalogue entry'
                  : preview.command.payload.targetId
                    ? 'Request to update an existing entry'
                    : 'Request to add a new entry'}
              </strong>
              {preview.command.operation === 'PROPOSE' && (
                <p>
                  Submitting sends this request to an authorized administrator. The catalogue
                  changes only after approval.
                </p>
              )}
              {type === 'CERTIFICATION' && providerName && <p>Issuer: {providerName}</p>}
              {preview.command.operation === 'SAVE_MASTER' && (
                <p>This saves directly to the catalogue. No amendment request is created.</p>
              )}
              {selectedMaster && (
                <details>
                  <summary>Current catalogue details</summary>
                  <p>
                    <strong>{selectedMaster.name}</strong>
                  </p>
                  {selectedMaster.category && <p>Category: {selectedMaster.category}</p>}
                  {selectedMaster.description && <p>{selectedMaster.description}</p>}
                  <p>{selectedMaster.active === false ? 'Retired' : 'Active'}</p>
                </details>
              )}
            </section>
          )}
          {['APPROVE_AMENDMENT', 'REJECT_AMENDMENT'].includes(preview.command.operation) ? (
            <AmendmentComparison
              request={preview.details as unknown as Amendment}
              masters={masters}
              context={context}
            />
          ) : (
            <DefinitionPreview
              details={preview.details}
              masters={
                masters
                  ? {
                      ...masters,
                      certifications: [...relatedCertifications, ...masters.certifications],
                    }
                  : undefined
              }
              context={context}
            />
          )}
          {error && (
            <p role="alert" className="bo-error">
              {error}
            </p>
          )}
        </FormDialog>
      )}
      {view === 'amendments' && params.get('request') && !decision && !preview && !composing && (
        <FormDialog
          title="Catalogue request details"
          onClose={closeRequest}
          footer={
            <button type="button" className="secondary-button" onClick={closeRequest}>
              Close
            </button>
          }
        >
          {!requestDetail ? (
            <p role={requestError ? 'alert' : undefined}>{requestError || 'Loading request…'}</p>
          ) : (
            <>
              {requestError && <p role="alert">{requestError}</p>}
              <p>
                <strong>
                  {requestDetail.status === 'SUBMITTED'
                    ? 'Pending admin approval'
                    : requestDetail.status === 'APPROVED'
                      ? 'Approved — catalogue updated'
                      : 'Not approved — catalogue unchanged'}
                </strong>
              </p>
              <p>
                <strong>Reason:</strong> {requestDetail.reason}
              </p>
              {requestDetail.decisionNote && (
                <p>
                  <strong>Admin feedback:</strong> {requestDetail.decisionNote}
                </p>
              )}
              {requestDetail.createdAt && (
                <p>Submitted: {new Date(requestDetail.createdAt).toLocaleString()}</p>
              )}
              {requestDetail.decidedAt && (
                <p>Decision: {new Date(requestDetail.decidedAt).toLocaleString()}</p>
              )}
              <AmendmentComparison request={requestDetail} masters={masters} context={context} />
            </>
          )}
        </FormDialog>
      )}
    </section>
  );
}

function AmendmentComparison({
  request,
  masters,
  context,
}: {
  request: Amendment;
  masters?: Masters;
  context: BusinessContext;
}) {
  return (
    <>
      {request.targetChanged && request.status === 'SUBMITTED' && (
        <p role="alert" className="bo-error">
          The catalogue entry changed after this request. Approval is blocked. Reject with feedback
          and ask for a fresh request.
        </p>
      )}
      <div className="bo-amendment-comparison">
        {!request.isNew && (
          <section>
            <h3>Current catalogue entry</h3>
            {request.currentDefinition ? (
              <DefinitionPreview
                details={request.currentDefinition}
                masters={masters}
                context={context}
              />
            ) : (
              <p>This entry is no longer available.</p>
            )}
          </section>
        )}
        <section>
          <h3>{request.isNew ? 'Requested new entry' : 'Requested changes'}</h3>
          <DefinitionPreview details={request.definition} masters={masters} context={context} />
        </section>
      </div>
    </>
  );
}

function DefinitionPreview({
  details,
  masters,
  context,
}: {
  details: Record<string, unknown>;
  masters?: Masters;
  context: BusinessContext;
}) {
  const d = (details.definition ?? details) as Record<string, unknown>;
  const requirements = d.requirements as
    { skills: { id: string; minRank: number }[]; certifications: string[] } | undefined;
  const levels = d.levels as { rank: number; description: string }[] | undefined;
  const mappings = d.relatedSkillIds as string[] | undefined;
  const credentialMappings = d.relatedCertificationIds as string[] | undefined;
  const credentialDetails = d.relatedCertificationDetails as
    { id: string; name: string }[] | undefined;
  const skillDetails = d.relatedSkillDetails as { id: string; name: string }[] | undefined;
  return (
    <div className="bo-page bo-review">
      <h3>{String(d.name ?? d.title ?? 'Approval decision')}</h3>
      <dl>
        {(d.skillType === 'TECHNICAL' || d.skillType === 'FUNCTIONAL') && (
          <>
            <dt>Skill type</dt>
            <dd>{d.skillType === 'TECHNICAL' ? 'Technical' : 'Functional'}</dd>
          </>
        )}
        {typeof d.vendor === 'string' && d.vendor && (
          <>
            <dt>Vendor</dt>
            <dd>{d.vendor}</dd>
          </>
        )}
        {credentialMappings && (
          <>
            <dt>Associated certifications</dt>
            <dd>
              {credentialMappings.length
                ? credentialMappings
                    .map(
                      id =>
                        credentialDetails?.find(c => c.id.toLowerCase() === id.toLowerCase())
                          ?.name ??
                        masters?.certifications.find(c => c.id.toLowerCase() === id.toLowerCase())
                          ?.name ??
                        `Catalogue certification (${id})`,
                    )
                    .join(', ')
                : 'No certification suggestions'}
            </dd>
          </>
        )}
        {mappings && (
          <>
            <dt>Related skills</dt>
            <dd>
              {mappings.length
                ? mappings
                    .map(
                      id =>
                        skillDetails?.find(skill => skill.id.toLowerCase() === id.toLowerCase())
                          ?.name ??
                        masters?.skills.find(skill => skill.id.toLowerCase() === id.toLowerCase())
                          ?.name ??
                        `Catalogue skill (${id})`,
                    )
                    .join(', ')
                : 'No default skill suggestions'}
            </dd>
          </>
        )}
        {!!details.type && (
          <>
            <dt>Master type</dt>
            <dd>{String(details.type)}</dd>
          </>
        )}
        {!!d.category && (
          <>
            <dt>Category</dt>
            <dd>{String(d.category)}</dd>
          </>
        )}
        {!!d.providerId && (
          <>
            <dt>Provider</dt>
            <dd>
              {String(
                d.provider ??
                  masters?.providers.find(p => p.id === d.providerId)?.name ??
                  'Selected provider (rechecked before save)',
              )}
            </dd>
          </>
        )}
        {!!d.scopeId && (
          <>
            <dt>Scope</dt>
            <dd>
              {context.scopes.find(s => s.id === d.scopeId)?.label ?? 'Selected authorized scope'}
            </dd>
          </>
        )}
        {typeof d.active === 'boolean' && (
          <>
            <dt>Definition state</dt>
            <dd>{d.active ? 'Active' : 'Retired'}</dd>
          </>
        )}
        {!!d.description && (
          <>
            <dt>Description</dt>
            <dd>{String(d.description)}</dd>
          </>
        )}
        {!!details.reason && (
          <>
            <dt>Reason</dt>
            <dd>{String(details.reason)}</dd>
          </>
        )}
        {!!details.note && (
          <>
            <dt>Decision note</dt>
            <dd>{String(details.note)}</dd>
          </>
        )}
      </dl>
      {levels && (
        <>
          <CommonProficiency />
          <p className="bo-note">
            Catalogue saves use this common framework. Existing employee claims and historical
            snapshots keep their saved criteria.
          </p>
        </>
      )}
      {requirements && (
        <>
          <h4>Explicit requirements</h4>
          {requirements.skills.map(r => (
            <p key={r.id}>
              {masters?.skills.find(s => s.id === r.id)?.name ?? 'Selected published skill'} · L
              {displayProficiencyName(r.minRank)} or above
            </p>
          ))}
          {requirements.certifications.map(id => (
            <p key={id}>
              {masters?.certifications.find(c => c.id === id)?.name ??
                'Selected approved credential'}{' '}
              · current and approved
            </p>
          ))}
        </>
      )}
    </div>
  );
}
