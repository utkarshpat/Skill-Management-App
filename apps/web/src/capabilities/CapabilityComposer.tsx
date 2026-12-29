import { commonLevels, displayProficiencyName } from '../proficiency';
import { uploadPrivateFile } from '../private-file-upload';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Award,
  Check,
  Info,
  Link2,
  Pencil,
  Plus,
  Search,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { prepareSkillEvidenceFile } from '../evidence-image';
import { ClaimEvidence } from '../ClaimEvidence';
import type { Claim } from '../MySkills';
import { fetchOwnSkillProfile } from '../own-skill-profile';
import { FormDialog } from '../FormDialog';
import { DomainExperienceClaimForm } from '../DomainExperience';
import { RecommendationPicker } from '../certifications/RecommendationPicker';
import { authenticatedFetch } from '../auth';
import { readApiResponse } from '../api-response';
import { toast } from '../toast';
import type { CertificationFields, CertificationRecord } from '../certifications/types';
import type { SkillChoice } from '../SkillClaimWizard';
import {
  CertificateImageUploader,
  useCertificationImage,
} from '../certifications/CertificationImage';
import {
  addCredentialMonths,
  emptyCertification,
  certificationFieldError,
  certificationFields,
} from '../certifications/certification-model';
import { skillDateError } from '../skill-dates';
import {
  relatedSkillIds,
  mergeCertificateSuggestions,
  credentialSkillDefaults,
  activeCertificateSuggestions,
  type CertificateSkillSuggestion,
  submissionPayload,
  type SelectedSkill,
  type SelectedCertificate,
  type Submission,
} from './capability-model';
import '../certifications/certifications.css';
import './capabilities.css';
import { useIntakeFile } from './useIntakeFile';
import { resolveIntakeSkill } from './intake-entry';
import { warnUnsavedUnload } from '../unsaved-unload';
import {
  restoreIntakeCertificates,
  certificateForAutofill,
  mergeCertificateAutofillFields,
} from './certificate-intake';
const root = '/api/capability-submissions';
type CredentialDefinition = {
  id: string;
  name: string;
  provider: string;
  category: string;
  relatedSkills?: SkillChoice[];
};

const UNLISTED_CREDENTIAL_ID = '__unlisted_credential__';

function CredentialDefinitionPicker({
  definitions,
  selected,
  onSelect,
  onEnterUnlisted,
  loading,
}: {
  definitions: CredentialDefinition[];
  selected?: CredentialDefinition;
  onSelect: (definition: CredentialDefinition) => void;
  onEnterUnlisted?: (name: string) => void;
  loading: boolean;
}) {
  const [query, setQuery] = useState<string>();
  const search = query?.trim().toLowerCase() ?? '';
  const matches = definitions.filter(definition =>
    `${definition.name} ${definition.provider} ${definition.category}`
      .toLowerCase()
      .includes(search),
  );
  const showUnlistedOption =
    Boolean(onEnterUnlisted) && (Boolean(search) || (!loading && !matches.length));
  const options: CredentialDefinition[] = showUnlistedOption
    ? [
        ...matches,
        {
          id: UNLISTED_CREDENTIAL_ID,
          name: 'Enter an unlisted certificate',
          provider: 'Not in the approved catalogue',
          category: 'Enter details manually',
        },
      ]
    : matches;
  return (
    <RecommendationPicker
      label="Choose an approved credential definition"
      placeholder="Search certification, issuer or category…"
      maxLength={200}
      query={query ?? ''}
      selected={query === undefined ? selected : undefined}
      options={options}
      isManualEntry={definition => definition.id === UNLISTED_CREDENTIAL_ID}
      describe={definition => `${definition.provider} · ${definition.category}`}
      onQueryChange={setQuery}
      onSelect={definition => {
        if (definition.id === UNLISTED_CREDENTIAL_ID) {
          onEnterUnlisted?.(query?.trim() ?? '');
          setQuery(undefined);
          return;
        }
        onSelect(definition);
        setQuery(undefined);
      }}
      status={
        loading
          ? 'Loading catalogue credentials…'
          : !matches.length && !showUnlistedOption
            ? 'No matching credentials.'
            : undefined
      }
    />
  );
}
type CredentialMatch =
  | {
      status: 'matched';
      credential: { id: string; name: string; provider: string; category: string };
      confidence: number;
    }
  | { status: 'not_found' | 'ambiguous' | 'unreadable' | 'unavailable' };

const catalogueMessages = {
  not_found:
    'Not available in the catalogue. Choose Enter an unlisted certificate and ask your N+1 to request a catalogue amendment if needed.',
  ambiguous:
    'Several catalogue credentials are too close to choose automatically. Select the exact credential, or ask your N+1 for a catalogue amendment if it is missing.',
  unreadable:
    'The certificate name or issuer could not be read. Check the file or select a catalogue credential yourself.',
  unavailable:
    'The catalogue could not be checked. Try autofill again or select the credential yourself.',
  renewal_mismatch:
    'The catalogue match is for a different credential. This renewal still uses the original credential.',
};

type CertificateAutofillMatch = CredentialMatch | { status: 'renewal_mismatch' };

function existingCertificate(record: CertificationRecord): SelectedCertificate {
  return {
    id: record.id,
    revision: record.revision,
    reuse: record.status === 'APPROVED',
    fields: certificationFields(record),
    skillIds: [],
    uploaded: Boolean(record.hasImage),
    ...(record.renewedFromId ? { renewedFromId: record.renewedFromId } : {}),
  };
}

function unlinkCertificateSkill(certificate: SelectedCertificate, skillId: string) {
  if (!certificate.skillIds.includes(skillId)) return [certificate];
  const skillIds = certificate.skillIds.filter(id => id !== skillId);
  if (certificate.reuse && !skillIds.length) return [];
  return [
    {
      ...certificate,
      skillIds,
      automaticSkillIds: certificate.automaticSkillIds?.filter(id => id !== skillId),
    },
  ];
}

function skillDetailsError(skill: SelectedSkill) {
  if (skill.choice.unlisted?.type === 'FUNCTIONAL' && !skill.choice.unlisted.vendor.trim())
    return 'Enter the vendor.';
  if (!skill.reuse && !skill.choice.levels.some(level => level.rank === skill.rank))
    return 'Choose your proficiency.';
  if (
    !skill.reuse &&
    (!Number.isInteger(skill.experienceMonths) ||
      skill.experienceMonths < 0 ||
      skill.experienceMonths > 600)
  )
    return 'Enter experience between 0 and 600 months.';
  return skillDateError(skill.lastUsedOn);
}

function catalogueAutofillMessage(match: CertificateAutofillMatch) {
  return match.status === 'matched'
    ? 'Check the extracted dates and details before submission.'
    : catalogueMessages[match.status];
}
async function json<T>(path: string, body?: object, signal?: AbortSignal) {
  return readApiResponse<T>(
    await authenticatedFetch(path, {
      ...(body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
      signal,
    }),
    'Your changes could not be confirmed.',
  );
}
function FileCard({
  certificate,
  busy,
  onFile,
  onBusy,
  submissionId,
  fileAvailable,
  onStoredFile,
}: {
  certificate: SelectedCertificate;
  busy: boolean;
  onFile: (file: File) => void;
  onBusy: (busy: boolean) => void;
  submissionId: string;
  fileAvailable: boolean;
  onStoredFile: () => void;
}) {
  const saved = useCertificationImage(certificate.revision ? certificate.id : undefined);
  const staged = useIntakeFile(
    certificate.staged ? `${root}/${submissionId}/staged/${certificate.id}` : undefined,
  );
  const stored = certificate.staged ? staged : saved;
  useEffect(() => {
    if (stored.file && !certificate.file && !certificate.uploaded) onStoredFile();
  }, [stored.file?.id, certificate.file, certificate.uploaded]);
  const [local, setLocal] = useState('');
  useEffect(() => {
    if (!certificate.file) {
      setLocal('');
      return;
    }
    const url = URL.createObjectURL(certificate.file);
    setLocal(url);
    return () => URL.revokeObjectURL(url);
  }, [certificate.file]);
  return (
    <CertificateImageUploader
      url={local || stored.url}
      file={
        certificate.file
          ? {
              id: certificate.id,
              fileName: certificate.file.name,
              mimeType: certificate.file.type,
              bytes: certificate.file.size,
            }
          : stored.file
      }
      loading={stored.loading && !local}
      error={stored.error}
      busy={busy || certificate.reuse}
      available={fileAvailable}
      onChange={onFile}
      onBusy={onBusy}
      onRetry={stored.retry}
    />
  );
}
export function CapabilityComposer({
  entry,
  initialSkill,
  initialSkillDraft,
  initialEvidenceFile,
  submissionId,
  renewal,
  initialCredential,
  knownClaims,
  knownFileAvailable,
  allowDomainClaim = false,
  onClose,
  onSaved,
}: {
  entry?: 'skill' | 'certificate';
  allowDomainClaim?: boolean;
  knownClaims?: Claim[];
  knownFileAvailable?: boolean;
  initialSkill?: {
    id?: string;
    name?: string;
    description?: string;
    intent?: 'draft' | 'submit';
  };
  initialSkillDraft?: SelectedSkill;
  initialEvidenceFile?: File;
  submissionId?: string;
  renewal?: { id: string; fields: CertificationFields; skillIds?: string[] };
  initialCredential?: {
    id: string;
    revision: number;
    fields: CertificationFields;
    hasImage?: boolean;
    renewedFromId?: string;
    relatedSkills?: { skillId?: string; id?: string }[];
  };
  onClose: () => void;
  onSaved: () => void;
}) {
  const draftOnly = initialSkill?.intent === 'draft';
  const submitOnly = initialSkill?.intent === 'submit';
  const startWithSkills = entry === 'skill' || (entry === undefined && Boolean(initialSkill));
  const id = useRef(submissionId ?? crypto.randomUUID()),
    version = useRef(0),
    lock = useRef(false),
    mounted = useRef(true);
  const [page, setPage] = useState(startWithSkills ? 1 : 0),
    [hasCertificate, setHasCertificate] = useState(!startWithSkills),
    [skills, setSkills] = useState<SelectedSkill[]>(initialSkillDraft ? [initialSkillDraft] : []),
    [certs, setCerts] = useState<SelectedCertificate[]>(() =>
      startWithSkills
        ? []
        : renewal
          ? [
              {
                id: crypto.randomUUID(),
                revision: 0,
                reuse: false,
                fields: renewal.fields,
                skillIds: [],
                uploaded: false,
                renewedFromId: renewal.id,
              },
            ]
          : initialCredential
            ? [
                {
                  id: initialCredential.id,
                  revision: initialCredential.revision,
                  reuse: false,
                  fields: initialCredential.fields,
                  skillIds:
                    initialCredential.relatedSkills
                      ?.map(s => s.skillId ?? s.id)
                      .filter((v): v is string => Boolean(v)) ?? [],
                  uploaded: Boolean(initialCredential.hasImage),
                  ...(initialCredential.renewedFromId
                    ? { renewedFromId: initialCredential.renewedFromId }
                    : {}),
                },
              ]
            : [
                {
                  id: crypto.randomUUID(),
                  revision: 0,
                  reuse: false,
                  fields: { ...emptyCertification(), expiryDate: '' },
                  skillIds: initialSkillDraft ? [initialSkillDraft.choice.id] : [],
                  uploaded: false,
                  file: initialEvidenceFile,
                },
              ],
    ),
    [busy, setBusy] = useState(false),
    [uploadBusy, setUploadBusy] = useState(false),
    [error, setError] = useState(''),
    [phase, setPhase] = useState(''),
    [discard, setDiscard] = useState(false),
    [recovery, setRecovery] = useState(false);
  const [expandedCertificate, setExpandedCertificate] = useState<string | undefined>(certs[0]?.id);
  const originalCertificateId = useRef<string | undefined>(certs[0]?.id);
  const initialSelectionResolved = useRef(false);
  const [fileRefresh, setFileRefresh] = useState(0);
  const isRenewal = Boolean(renewal) || certs.some(c => Boolean(c.renewedFromId));
  const [autofillingCertificate, setAutofillingCertificate] = useState<string>();
  const [editingSkill, setEditingSkill] = useState<string>();
  const [skillDialogError, setSkillDialogError] = useState('');
  const [pendingEvidence, setPendingEvidence] = useState<Record<string, File[]>>({});
  const loadedCataloguePage = useRef(0);
  const [catalogueAttempt, setCatalogueAttempt] = useState(0);
  const [skillType, setSkillType] = useState<'TECHNICAL' | 'FUNCTIONAL'>('TECHNICAL');
  const [domainTab, setDomainTab] = useState<'active' | 'inactive'>();
  const [domainBusy, setDomainBusy] = useState(false);
  const [domainSubmitSlot, setDomainSubmitSlot] = useState<HTMLSpanElement | null>(null);
  const [linkSkill, setLinkSkill] = useState<string>();
  const [linkSearch, setLinkSearch] = useState('');
  const [manualIdentity, setManualIdentity] = useState<Record<string, boolean>>({});
  const domainDirty = useRef(false);
  const showingDomain = page === 1 && allowDomainClaim && domainTab === 'active';
  const [cataloguePage, setCataloguePage] = useState(1);
  const [catalogueTotal, setCatalogueTotal] = useState(0);
  const [query, setQuery] = useState(''),
    [options, setOptions] = useState<SkillChoice[]>([]),
    [searching, setSearching] = useState(false),
    [ownClaims, setOwnClaims] = useState<any[]>(() => knownClaims ?? []),
    [ownCertificates, setOwnCertificates] = useState<CertificationRecord[]>([]),
    [aiAvailable, setAiAvailable] = useState(false),
    [fileAvailable, setFileAvailable] = useState(knownFileAvailable === true),
    [suggestions, setSuggestions] = useState<CertificateSkillSuggestion[]>([]),
    [catalogueAutofill, setCatalogueAutofill] = useState<Record<string, CertificateAutofillMatch>>(
      {},
    ),
    [catalogueError, setCatalogueError] = useState('');
  const dirty = useRef(Boolean(initialSkillDraft || initialEvidenceFile)),
    request = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current?.abort();
    };
  }, []);
  const [initializing, setInitializing] = useState(true),
    [personalReady, setPersonalReady] = useState(false),
    [bootstrapAttempt, setBootstrapAttempt] = useState(0),
    [definitions, setDefinitions] = useState<CredentialDefinition[]>([]);
  const [draftReady, setDraftReady] = useState(!submissionId);
  const [draftAttempt, setDraftAttempt] = useState(0);
  const [draftLoading, setDraftLoading] = useState(Boolean(submissionId));
  const [optionsError, setOptionsError] = useState('');
  const [availabilityLoading, setAvailabilityLoading] = useState(true);
  const [availabilityAttempt, setAvailabilityAttempt] = useState(0);
  const resolvesInitialSkill = Boolean(initialSkill && !initialSkillDraft);
  const needsInitialSkills = Boolean(
    !submissionId &&
    (resolvesInitialSkill || renewal?.skillIds?.length || initialCredential?.relatedSkills?.length),
  );
  const skillsReady = personalReady || (!needsInitialSkills && knownClaims !== undefined);
  const selectionPending = needsInitialSkills && !personalReady;
  const activeSuggestions = activeCertificateSuggestions(certs, definitions, suggestions);
  const searchTerm = query.trim().toLowerCase();
  const visibleSuggestions = activeSuggestions.filter(
    ({ skill }) =>
      (skill.skillType ?? 'TECHNICAL') === skillType &&
      (!searchTerm ||
        [skill.name, skill.category, skill.vendor].some(value =>
          value?.toLowerCase().includes(searchTerm),
        )),
  );
  const hasUploadedCertificate = certs.some(c => Boolean(c.file || c.uploaded || c.reuse));
  const hasCertificateDetails = certs.some(
    c =>
      c.revision > 0 ||
      Object.values(c.fields).some(
        value => value === null || (typeof value === 'string' && Boolean(value.trim())),
      ),
  );
  const working = busy || uploadBusy || domainBusy || !draftReady || recovery;
  const savingBlocked = working || selectionPending;
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) =>
      warnUnsavedUnload(
        event,
        dirty.current ||
          domainDirty.current ||
          lock.current ||
          uploadBusy ||
          domainBusy ||
          recovery,
      );
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [uploadBusy, domainBusy, recovery]);
  const patchCertificate = (certId: string, patch: Partial<SelectedCertificate>) => {
    dirty.current = true;
    const current = certs.find(c => c.id === certId);
    const identityChanged =
      patch.fields &&
      current &&
      (patch.fields.certificationName !== current.fields.certificationName ||
        patch.fields.provider !== current.fields.provider ||
        patch.fields.category !== current.fields.category);
    if ('file' in patch || identityChanged) {
      setSuggestions(previous =>
        previous.filter(suggestion => suggestion.certificateId !== certId),
      );
      setCatalogueAutofill(previous => {
        const next = { ...previous };
        delete next[certId];
        return next;
      });
    }
    setCerts(old =>
      old.map(c => {
        if (c.id !== certId) return c;
        const next = { ...c, ...patch };
        if (
          identityChanged &&
          (c.automaticSkillIds?.length ||
            activeSuggestions.some(s => s.certificateId === certId) ||
            definitions.some(
              d => d.name === c.fields.certificationName && d.provider === c.fields.provider,
            ))
        ) {
          next.identityReplaced = true;
          next.skillIds = c.skillIds.filter(id => !c.automaticSkillIds?.includes(id));
          next.automaticSkillIds = [];
        }
        return next;
      }),
    );
  };
  const replaceCertificates = (next: SelectedCertificate[]) => {
    dirty.current = true;
    setCerts(next);
    if (certs.length && !next.length) setHasCertificate(false);
  };
  const certificateChoices = [
    ...certs,
    ...ownCertificates
      .filter(
        certificate =>
          certificate.status === 'APPROVED' && !certs.some(c => c.id === certificate.id),
      )
      .map(existingCertificate),
  ];
  const skillCertificates = (skillId: string, existingOnly = false) => {
    const choices = existingOnly
      ? certificateChoices.filter(
          c =>
            c.reuse &&
            `${c.fields.certificationName} ${c.fields.provider}`
              .toLowerCase()
              .includes(linkSearch.trim().toLowerCase()),
        )
      : certificateChoices;
    return (
      <fieldset disabled={working} className="cap-related cap-skill-certificates cap-wide">
        <legend>Supporting certificates</legend>
        {!choices.length && (
          <p>
            {existingOnly
              ? 'No matching approved certificates.'
              : 'No approved certificates or uploads to link.'}
          </p>
        )}
        {certs.length >= 10 && <p>You can include up to 10 certificates in a submission.</p>}
        {choices.map((certificate, index) => {
          const selected = certs.find(c => c.id === certificate.id);
          return (
            <label key={certificate.id}>
              <input
                type="checkbox"
                checked={certificate.skillIds.includes(skillId)}
                disabled={!selected && certs.length >= 10}
                onChange={event => {
                  if (!event.target.checked) {
                    replaceCertificates(
                      certs.flatMap(c =>
                        c.id === certificate.id ? unlinkCertificateSkill(c, skillId) : [c],
                      ),
                    );
                  } else if (selected) {
                    patchCertificate(selected.id, {
                      skillIds: [...new Set([...selected.skillIds, skillId])],
                    });
                  } else {
                    setHasCertificate(true);
                    replaceCertificates([...certs, { ...certificate, skillIds: [skillId] }]);
                  }
                }}
              />
              {certificate.fields.certificationName || `Certificate ${index + 1}`}
              {certificate.fields.provider && ` · ${certificate.fields.provider}`}
              {certificate.reuse && ' · Approved'}
            </label>
          );
        })}
      </fieldset>
    );
  };
  const patchSkill = (skillId: string, patch: Partial<SelectedSkill>) => {
    dirty.current = true;
    setSkills(old => old.map(s => (s.id === skillId ? { ...s, ...patch } : s)));
  };
  function addSkill(choice: SkillChoice) {
    if (
      working ||
      !skillsReady ||
      skills.some(s => s.choice.id === choice.id) ||
      skills.length >= 10
    )
      return;
    setSkillDialogError('');
    setEditingSkill(choice.id);
    const own = ownClaims.find(c =>
      choice.unlisted
        ? (c.name ?? c.skillName)?.trim().toLowerCase() === choice.name.toLowerCase()
        : c.skillId === choice.id,
    );
    if (choice.unlisted && own) {
      setEditingSkill(undefined);
      setError('You already have a claim for this skill. Open it from your skills list.');
      return;
    }
    if (own?.status === 'SUBMITTED') {
      setEditingSkill(undefined);
      setError(
        'This skill is already pending approval. Wait for that decision before including it here.',
      );
      return;
    }
    dirty.current = true;
    setSkills(old => [
      ...old,
      {
        id: own?.id ?? (choice.unlisted ? choice.id : crypto.randomUUID()),
        revision: own?.revision ?? 0,
        choice,
        reuse: own?.status === 'APPROVED',
        rank: own?.rank ?? 0,
        experienceMonths: own?.experienceMonths ?? 0,
        description: own?.description ?? '',
        projects: own?.projects ?? '',
        evidence: own?.evidence ?? '',
        lastUsedOn: own?.lastUsedOn?.slice(0, 10) ?? '',
      },
    ]);
    const suggestedBy = new Set(
      activeSuggestions
        .filter(entry => entry.skill.id === choice.id)
        .map(entry => entry.certificateId),
    );
    if (!suggestedBy.size) {
      const uploaded = certs.filter(c => !c.reuse && (c.file || c.uploaded));
      if (uploaded.length === 1 && !uploaded[0].identityReplaced) suggestedBy.add(uploaded[0].id);
    }
    if (suggestedBy.size)
      setCerts(old =>
        old.map(c =>
          suggestedBy.has(c.id) && !c.skillIds.includes(choice.id)
            ? {
                ...c,
                skillIds: [...c.skillIds, choice.id],
                automaticSkillIds: [...(c.automaticSkillIds ?? []), choice.id],
              }
            : c,
        ),
      );
  }
  const addCertificate = (markDirty = true) => {
    if (working || certs.length >= 10) return;
    if (markDirty) dirty.current = true;
    const certificateId = crypto.randomUUID();
    setExpandedCertificate(certificateId);
    setHasCertificate(true);
    setCerts(old => [
      ...old,
      {
        id: certificateId,
        revision: 0,
        reuse: false,
        fields: { ...emptyCertification(), expiryDate: '' },
        skillIds: [],
        uploaded: false,
      },
    ]);
  };
  function useEvidenceAsCertificate(skill: SelectedSkill, file: File) {
    if (working || certs.length >= 10) return;
    if (file.size > 5 * 1024 * 1024) {
      setSkillDialogError(
        'Certificates have a 5 MB limit. Choose a smaller certificate file; your evidence stays unchanged.',
      );
      return;
    }
    dirty.current = true;
    const certificateId = crypto.randomUUID();
    setCerts(old => [
      ...old,
      {
        id: certificateId,
        revision: 0,
        reuse: false,
        fields: { ...emptyCertification(), expiryDate: '' },
        skillIds: [skill.choice.id],
        uploaded: false,
        file,
      },
    ]);
    setPendingEvidence(old => ({
      ...old,
      [skill.id]: (old[skill.id] ?? []).filter(v => v !== file),
    }));
    setHasCertificate(true);
    setExpandedCertificate(certificateId);
    setEditingSkill(undefined);
    setPage(0);
    toast.info(
      'Check the certificate details, or use AI autofill. The supporting skill is already linked.',
    );
  }
  function sync(value: Submission, restore = false) {
    version.current = value.revision;
    if (restore) setFileRefresh(v => v + 1);
    if (restore && value.intake) {
      setSkills(value.intake.skills);
      setCerts(restoreIntakeCertificates(value));
      setHasCertificate(value.intake.certifications.length > 0);
      setExpandedCertificate(value.intake.certifications[0]?.id);
      setPage(value.intake.certifications.length ? 0 : 1);
      return;
    }
    setSkills(old =>
      restore
        ? value.skills.map(s => ({
            id: s.id,
            revision: s.revision,
            choice: {
              id: s.skillId,
              name: s.name,
              category: s.category,
              definitionRevision: s.definitionRevision,
              levels: s.unlisted ? commonLevels() : (s.levels ?? []),
              ...(s.unlisted && { unlisted: s.unlisted }),
            },
            reuse: !s.needsReview,
            rank: s.rank,
            experienceMonths: s.experienceMonths,
            description: s.description,
            projects: s.projects ?? '',
            evidence: s.evidence ?? '',
            lastUsedOn: s.lastUsedOn?.slice(0, 10) ?? '',
          }))
        : old.map(s => ({
            ...s,
            revision: value.skills.find(v => v.id === s.id)?.revision ?? s.revision,
          })),
    );
    setCerts(old =>
      restore
        ? value.certifications.map(c => ({
            id: c.id,
            revision: c.revision,
            reuse: !c.needsReview,
            fields: certificationFields(c),
            skillIds: (c.relatedSkills ?? []).map((s: any) => s.skillId),
            uploaded: Boolean(c.hasImage),
            ...(c.renewedFromId ? { renewedFromId: c.renewedFromId } : {}),
          }))
        : old.map(c => ({
            ...c,
            revision: value.certifications.find(v => v.id === c.id)?.revision ?? c.revision,
          })),
    );
    if (restore) {
      setHasCertificate(value.certifications.length > 0);
      setExpandedCertificate(value.certifications[0]?.id);
      setPage(value.certifications.length ? 0 : 1);
    }
  }
  useEffect(() => {
    const abort = new AbortController();
    setAvailabilityLoading(true);
    json<{ aiAvailable: boolean; fileAvailable: boolean }>(
      root + '/availability',
      undefined,
      abort.signal,
    )
      .then(availability => {
        if (!abort.signal.aborted) {
          setAiAvailable(availability.aiAvailable);
          setFileAvailable(availability.fileAvailable === true && knownFileAvailable !== false);
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) setAiAvailable(false);
      })
      .finally(() => {
        if (!abort.signal.aborted) setAvailabilityLoading(false);
      });
    return () => abort.abort();
  }, [availabilityAttempt, knownFileAvailable]);
  useEffect(() => {
    if (!submissionId) return;
    const abort = new AbortController();
    async function restoreSavedDraft() {
      setDraftLoading(true);
      setError('');
      try {
        const saved = await json<Submission>(root + '/' + submissionId, undefined, abort.signal);
        if (abort.signal.aborted) return;
        if (saved.status !== 'DRAFT')
          throw Error(
            'This submission is already locked. Open the approval request to see its progress.',
          );
        sync(saved, true);
        setDraftReady(true);
      } catch (e) {
        if (!abort.signal.aborted) setError((e as Error).message);
      } finally {
        if (!abort.signal.aborted) setDraftLoading(false);
      }
    }
    void restoreSavedDraft();
    return () => abort.abort();
  }, [submissionId, draftAttempt]);
  useEffect(() => {
    const abort = new AbortController();
    async function bootstrap() {
      setOptionsError('');
      try {
        const personal = await json<any>(root + '/options', undefined, abort.signal).catch(
          async error => {
            abort.signal.throwIfAborted();
            setOptionsError(error.message);
            const claims =
              knownClaims ?? (await fetchOwnSkillProfile(authenticatedFetch, abort.signal)).claims;
            return { claims };
          },
        );
        if (!abort.signal.aborted) {
          setOwnClaims(personal.claims ?? []);
          if (personal.certifications)
            setOwnCertificates(
              personal.certifications.filter((c: any) => c.status !== 'SUBMITTED'),
            );
          if (personal.definitions) setDefinitions(personal.definitions);
          if (
            (renewal || initialCredential) &&
            !submissionId &&
            !initialSelectionResolved.current &&
            originalCertificateId.current
          ) {
            const linkedSkills =
              renewal?.skillIds ??
              initialCredential?.relatedSkills
                ?.map(s => s.skillId ?? s.id)
                .filter((v): v is string => Boolean(v)) ??
              [];
            const approved = (personal.claims ?? [])
              .filter(
                (c: any) =>
                  c.status === 'APPROVED' &&
                  linkedSkills.some(id => id.toLowerCase() === c.skillId.toLowerCase()),
              )
              .slice(0, 10);
            if (linkedSkills.length)
              setSkills(
                approved.map((c: any) => ({
                  id: c.id,
                  revision: c.revision,
                  reuse: true,
                  choice: {
                    id: c.skillId,
                    name: c.name ?? c.skillName,
                    category: c.category,
                    definitionRevision: c.definitionRevision,
                    levels: [],
                  },
                  rank: c.rank,
                  experienceMonths: c.experienceMonths,
                  description: c.description,
                  projects: c.projects ?? '',
                  evidence: c.evidence ?? '',
                  lastUsedOn: c.lastUsedOn?.slice(0, 10) ?? '',
                })),
              );
            if (linkedSkills.length)
              setCerts(old =>
                old.map(c =>
                  c.id === originalCertificateId.current
                    ? {
                        ...c,
                        skillIds: [
                          ...new Set([...c.skillIds, ...approved.map((s: any) => s.skillId)]),
                        ],
                      }
                    : c,
                ),
              );
          }
          if (
            initialSkill &&
            !submissionId &&
            !initialSkillDraft &&
            !initialSelectionResolved.current
          ) {
            const choice = await resolveIntakeSkill(initialSkill, path =>
              json(path, undefined, abort.signal),
            );
            if (abort.signal.aborted) return;
            const own =
              choice &&
              (personal.claims ?? []).find(
                (c: any) => c.skillId.toLowerCase() === choice.id.toLowerCase(),
              );
            if (!choice)
              setError(
                'This skill is no longer available in the published catalogue. Choose another skill.',
              );
            else if (own?.status === 'SUBMITTED')
              setError('This skill is already pending approval.');
            else {
              dirty.current = true;
              setSkills([
                {
                  id: own?.id ?? crypto.randomUUID(),
                  revision: own?.revision ?? 0,
                  choice,
                  reuse: own?.status === 'APPROVED',
                  rank: own?.rank ?? 0,
                  experienceMonths: own?.experienceMonths ?? 0,
                  description: own?.description || initialSkill.description || '',
                  projects: own?.projects ?? '',
                  evidence: own?.evidence ?? '',
                  lastUsedOn: own?.lastUsedOn?.slice(0, 10) ?? '',
                },
              ]);
              setEditingSkill(choice.id);
            }
          }
        }
        if (!abort.signal.aborted) {
          initialSelectionResolved.current = true;
          setPersonalReady(true);
        }
      } catch (e) {
        if (!abort.signal.aborted) {
          setOptionsError(
            (e as Error).message || 'Catalogue options could not load. Please try again.',
          );
        }
      } finally {
        if (!abort.signal.aborted) setInitializing(false);
      }
    }
    void bootstrap();
    return () => abort.abort();
  }, [submissionId, bootstrapAttempt]);
  useEffect(() => {
    if (
      page !== 1 ||
      showingDomain ||
      !draftReady ||
      (resolvesInitialSkill && selectionPending) ||
      editingSkill ||
      loadedCataloguePage.current === cataloguePage
    )
      return;
    const abort = new AbortController();
    const timer = setTimeout(
      () => {
        setSearching(true);
        setCatalogueError('');
        json<any>(
          '/api/my-skills/catalogue?search=' +
            encodeURIComponent(query) +
            '&page=' +
            cataloguePage +
            '&pageSize=12&skillType=' +
            skillType,
          undefined,
          abort.signal,
        )
          .then(v => {
            if (!abort.signal.aborted) {
              loadedCataloguePage.current = cataloguePage;
              setCatalogueTotal(v.total);
              setOptions(old =>
                cataloguePage === 1
                  ? v.skills
                  : [
                      ...old,
                      ...v.skills.filter(
                        (item: SkillChoice) => !old.some(existing => existing.id === item.id),
                      ),
                    ],
              );
            }
          })
          .catch(e => {
            if (!abort.signal.aborted) {
              if (cataloguePage === 1) {
                setOptions([]);
                setCatalogueTotal(0);
              }
              setCatalogueError(e.message);
            }
          })
          .finally(() => {
            if (!abort.signal.aborted) setSearching(false);
          });
      },
      cataloguePage === 1 && query.trim() ? 150 : 0,
    );
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [
    page,
    showingDomain,
    draftReady,
    resolvesInitialSkill,
    selectionPending,
    editingSkill,
    query,
    cataloguePage,
    catalogueAttempt,
    skillType,
  ]);
  async function autofill(cert: SelectedCertificate) {
    if (lock.current || working || (!cert.file && !cert.uploaded)) return;
    lock.current = true;
    setBusy(true);
    setAutofillingCertificate(cert.id);
    setError('');
    setPhase('');
    const abort = new AbortController();
    request.current = abort;
    try {
      const file = await certificateForAutofill(cert, id.current, authenticatedFetch, abort.signal);
      const data = await readApiResponse<{
        fields: Partial<SelectedCertificate['fields']>;
        suggestions?: Omit<CertificateSkillSuggestion, 'certificateId'>[];
        catalogueMatch: CredentialMatch;
      }>(
        await uploadPrivateFile(root + '/autofill', {
          method: 'POST',
          headers: {
            'Content-Type': file.type,
            'X-File-Name': encodeURIComponent(file.name),
          },
          body: file,
          signal: abort.signal,
        }),
        'AI could not read this file. Continue manually.',
      );
      if (!mounted.current) return;
      const match = data.catalogueMatch;
      const credential = match.status === 'matched' ? match.credential : undefined;
      const identity = (value: string) =>
        value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
      const renewalMismatch = Boolean(
        cert.renewedFromId &&
        credential &&
        (identity(credential.name) !== identity(cert.fields.certificationName) ||
          identity(credential.provider) !== identity(cert.fields.provider)),
      );
      if (renewalMismatch) {
        setCatalogueAutofill(old => ({ ...old, [cert.id]: { status: 'renewal_mismatch' } }));
        return;
      }
      const fields = mergeCertificateAutofillFields(cert, {
        ...data.fields,
        certificationName: credential?.name,
        provider: credential?.provider,
        category: credential?.category,
      });
      patchCertificate(cert.id, { fields });
      setCatalogueAutofill(old => ({
        ...old,
        [cert.id]: match,
      }));
      const currentDefinitions =
        credential &&
        !definitions.some(
          item =>
            item.id === credential.id &&
            item.name === credential.name &&
            item.provider === credential.provider &&
            item.category === credential.category,
        )
          ? [...definitions.filter(item => item.id !== credential.id), credential]
          : definitions;
      if (currentDefinitions !== definitions) setDefinitions(currentDefinitions);
      const mapped = credential ? credentialSkillDefaults(currentDefinitions, fields) : [];
      const combined = [
        ...new Map(
          [...(data.suggestions ?? []), ...mapped].map(suggestion => [
            suggestion.skill.id,
            suggestion,
          ]),
        ).values(),
      ];
      setSuggestions(old => mergeCertificateSuggestions(old, cert.id, combined));
    } catch (e) {
      if (mounted.current) setError((e as Error).message);
    } finally {
      lock.current = false;
      if (mounted.current) {
        setBusy(false);
        setAutofillingCertificate(undefined);
        setPhase('');
      }
    }
  }
  function checkCertificates() {
    for (const c of certs) {
      if (c.reuse) continue;
      const invalid =
        certificationFieldError(c.fields, new Date().toISOString().slice(0, 10)) ||
        (!c.file && !c.uploaded ? 'Upload a file for each certificate.' : '');
      if (invalid) {
        setExpandedCertificate(c.id);
        setError(invalid);
        return false;
      }
    }
    return true;
  }
  function validate(requireFiles = false) {
    if (!skills.length && !certs.length) return 'Add at least one skill or certification.';
    const invalidSkill = skills.find(skillDetailsError);
    if (invalidSkill) return `${invalidSkill.choice.name}: ${skillDetailsError(invalidSkill)}`;
    if (hasCertificate && !certs.length)
      return 'Add or link a certification, or choose skill without certification.';
    for (const c of certs) {
      const invalid = c.reuse
        ? ''
        : certificationFieldError(c.fields, new Date().toISOString().slice(0, 10));
      if (invalid) return invalid;
      if (requireFiles && !c.reuse && !c.file && !c.uploaded)
        return 'Attach a file to every new certificate before continuing to preview.';
    }
    if (
      skills.every(s => s.reuse) &&
      certs.every(c => c.reuse) &&
      !certs.some(
        c =>
          relatedSkillIds(
            c.skillIds,
            skills.map(s => s.choice.id),
          ).length,
      )
    )
      return 'Add a new claim or link reviewed skills and certificates.';
    return '';
  }
  async function save(submit: boolean) {
    if (lock.current || savingBlocked) return;
    if (domainDirty.current) {
      setDomainTab('active');
      setPage(1);
      setError(
        'Submit your domain experience or discard its draft before saving skills and certificates.',
      );
      return;
    }
    if (!fileAvailable && certs.some(c => c.file && !c.uploaded)) {
      setError('Check certificate upload availability before saving the selected file.');
      setPage(0);
      return;
    }
    const invalid = validate();
    if (invalid) {
      if (!submit) {
        if (Object.values(pendingEvidence).some(files => files.length)) {
          setError(
            'Complete proficiency and certificate details before saving your evidence files.',
          );
          return;
        }
        await saveIncomplete();
        return;
      }
      setError(invalid);
      setPage(1);
      return;
    }
    if (submit && certs.some(c => !c.reuse && !c.file && !c.uploaded)) {
      setError('Attach a file to every new certificate before submitting.');
      setPage(1);
      return;
    }
    lock.current = true;
    setBusy(true);
    setError('');
    setPhase('Saving linked drafts…');
    const abort = new AbortController();
    request.current = abort;
    try {
      const saved = await json<Submission>(
        root,
        submissionPayload(id.current, version.current, skills, certs, ownCertificates),
        abort.signal,
      );
      if (!mounted.current) return;
      sync(saved);
      const skillRevisions = saved.skills.map(s => ({ id: s.id, revision: s.revision }));
      const certRevisions = saved.certifications.map(c => ({ id: c.id, revision: c.revision }));
      for (const skill of skills) {
        const current = skillRevisions.find(v => v.id === skill.id)!;
        for (const file of pendingEvidence[skill.id] ?? []) {
          setPhase(`Uploading evidence for ${skill.choice.name}…`);
          const image = await prepareSkillEvidenceFile(file);
          const uploaded = await readApiResponse<{ revision: number }>(
            await uploadPrivateFile(`/api/my-skills/${skill.id}/evidence`, {
              method: 'POST',
              signal: abort.signal,
              headers: {
                'Content-Type': image.type,
                'X-Claim-Revision': String(current.revision),
                'X-Evidence-File-Name': encodeURIComponent(file.name),
              },
              body: image,
            }),
            'Draft saved, but evidence upload could not be confirmed.',
          );
          current.revision = uploaded.revision;
          if (!mounted.current) return;
          patchSkill(skill.id, { revision: uploaded.revision });
          setPendingEvidence(old => ({
            ...old,
            [skill.id]: (old[skill.id] ?? []).filter(v => v !== file),
          }));
        }
      }
      for (const certificate of certs) {
        if (!certificate.file || certificate.uploaded) continue;
        setPhase(`Uploading ${certificate.file.name}…`);
        const current = certRevisions.find(c => c.id === certificate.id)!;
        const uploaded = await readApiResponse<any>(
          await uploadPrivateFile(`/api/certifications/${certificate.id}/image`, {
            method: 'POST',
            headers: {
              'Content-Type': certificate.file.type,
              'X-Certificate-File-Name': encodeURIComponent(certificate.file.name),
              'X-Certification-Revision': String(current.revision),
            },
            body: certificate.file,
            signal: abort.signal,
          }),
          'Draft saved, but certificate upload could not be confirmed.',
        );
        current.revision = uploaded.revision;
        if (mounted.current)
          patchCertificate(certificate.id, { revision: uploaded.revision, uploaded: true });
      }
      if (submit) {
        setPhase('Submitting one approval request…');
        await json<Submission>(
          root +
            (skills.every(s => s.reuse) && certs.every(c => c.reuse)
              ? '/publish-links'
              : '/submit'),
          {
            id: id.current,
            revision: saved.revision,
            skills: skillRevisions,
            certifications: certRevisions,
          },
          abort.signal,
        );
      }
      if (!mounted.current) return;
      dirty.current = false;
      toast.success(
        submit
          ? skills.every(s => s.reuse) && certs.every(c => c.reuse)
            ? 'Links saved. Previously approved skills and certificates stay unchanged.'
            : skills.length && certs.length
              ? 'Skills and certificates submitted in one approval request.'
              : certs.length
                ? 'Certifications submitted for approval.'
                : 'Skills submitted for approval.'
          : 'Capability drafts saved.',
      );
      window.dispatchEvent(new Event('own-skills-updated'));
      onSaved();
    } catch (e) {
      if (mounted.current) {
        setError(
          (e as Error).message +
            ' Your entries remain here. Check the saved draft before retrying.',
        );
        setRecovery(true);
      }
    } finally {
      lock.current = false;
      if (mounted.current) {
        setBusy(false);
        setPhase('');
      }
    }
  }
  async function saveIncomplete() {
    if (lock.current || savingBlocked) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setPhase('Saving your incomplete draft…');
    const abort = new AbortController();
    request.current = abort;
    try {
      const certificates = certs.map(c => ({
        id: c.id,
        revision: c.revision,
        reuse: c.reuse,
        fields: c.fields,
        skillIds: c.skillIds,
        ...(c.renewedFromId ? { renewedFromId: c.renewedFromId } : {}),
      }));
      const value = await json<Submission>(
        root + '/intake',
        { id: id.current, revision: version.current, skills, certifications: certificates },
        abort.signal,
      );
      version.current = value.revision;
      for (const c of certs) {
        if (!c.file || c.uploaded) continue;
        setPhase(`Saving ${c.file.name} in your private draft…`);
        const uploaded = await readApiResponse<any>(
          await uploadPrivateFile(`${root}/${id.current}/staged/${c.id}`, {
            method: 'POST',
            headers: {
              'Content-Type': c.file.type,
              'X-Certificate-File-Name': encodeURIComponent(c.file.name),
              'X-Submission-Revision': String(version.current),
            },
            body: c.file,
            signal: abort.signal,
          }),
          'Draft details saved; the file upload was not confirmed.',
        );
        version.current = uploaded.revision;
        if (mounted.current) patchCertificate(c.id, { uploaded: true, staged: true });
      }
      if (!mounted.current) return;
      dirty.current = false;
      toast.success(
        'Private draft and selected files saved. Complete the details before submitting.',
      );
      window.dispatchEvent(new Event('own-skills-updated'));
      onSaved();
    } catch (e) {
      if (mounted.current) {
        setError(
          (e as Error).message +
            ' Your entries remain here. Check the saved draft before retrying.',
        );
        setRecovery(true);
      }
    } finally {
      lock.current = false;
      if (mounted.current) {
        setBusy(false);
        setPhase('');
      }
    }
  }
  async function recover() {
    if (lock.current || busy || uploadBusy || !draftReady) return;
    lock.current = true;
    const abort = new AbortController();
    request.current = abort;
    setBusy(true);
    try {
      const saved = await json<Submission>(root + '/' + id.current, undefined, abort.signal);
      if (!mounted.current || abort.signal.aborted) return;
      if (!saved || !['DRAFT', 'SUBMITTED', 'REVIEWED', 'LINKED'].includes(saved.status))
        throw Error('Saved submission status could not be confirmed.');
      if (saved.status !== 'DRAFT') {
        toast.info('Submission was already completed.');
        onSaved();
        return;
      }
      sync(saved, true);
      setPendingEvidence({});
      setRecovery(false);
      setError(
        'Saved draft loaded. Check your details and reselect any file whose upload was not completed.',
      );
    } catch (e) {
      if (!mounted.current || abort.signal.aborted) return;
      if ((e as { status?: number })?.status === 404 && version.current === 0 && !submissionId) {
        setRecovery(false);
        setError('No submission was saved. Check your entries and try saving again.');
      } else {
        setRecovery(true);
        setError(
          (e as Error).message +
            ' Your save is still unconfirmed. Use Check saved submission again before making more changes.',
        );
      }
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const matchingDefinition = (c: SelectedCertificate) =>
    definitions.find(
      d =>
        d.name === c.fields.certificationName &&
        d.provider === c.fields.provider &&
        d.category === c.fields.category,
    );
  const showUnlistedNote = (c: SelectedCertificate) =>
    !c.reuse &&
    !c.renewedFromId &&
    !matchingDefinition(c) &&
    (manualIdentity[c.id] ||
      (Boolean(c.fields.certificationName) && !initializing && !optionsError));
  const unlistedNote = () => (
    <div className="cap-wide cap-unlisted-note" role="status">
      <Info size={18} aria-hidden="true" />
      <span>
        Your manager must request a catalogue entry for this unlisted certificate before approval.
        {skills.length > 0 && ' Your skills and certificate will be reviewed together.'}
      </span>
    </div>
  );
  const certificateFieldsUI = (c: SelectedCertificate) => {
    const selected = matchingDefinition(c);
    const lockedIdentity = c.reuse || Boolean(c.renewedFromId);
    const manual =
      !lockedIdentity && !selected && (manualIdentity[c.id] || Boolean(c.fields.certificationName));
    return (
      <div className="cap-fields">
        {!lockedIdentity && (
          <fieldset className="cap-wide cap-credential-picker" disabled={working}>
            <CredentialDefinitionPicker
              key={selected?.id ?? (manual ? 'manual' : 'empty')}
              definitions={definitions}
              selected={selected}
              loading={initializing}
              onEnterUnlisted={
                !manual
                  ? name => {
                      if (working) return;
                      patchCertificate(c.id, {
                        fields: {
                          ...c.fields,
                          certificationName: name,
                          provider: '',
                          category: '',
                        },
                      });
                      setManualIdentity(old => ({ ...old, [c.id]: true }));
                    }
                  : undefined
              }
              onSelect={definition => {
                if (working) return;
                patchCertificate(c.id, {
                  fields: {
                    ...c.fields,
                    certificationName: definition.name,
                    provider: definition.provider,
                    category: definition.category,
                  },
                });
                setManualIdentity(old => ({ ...old, [c.id]: false }));
              }}
            />
          </fieldset>
        )}
        {page === 0 && manual && showUnlistedNote(c) && unlistedNote()}
        {lockedIdentity && (
          <div className="cap-wide cap-credential-summary">
            <strong>{c.fields.certificationName}</strong>
            <span>
              {c.fields.provider} · {c.fields.category}
            </span>
          </div>
        )}
        {[
          ...(manual
            ? [
                ['certificationName', 'Certification name', 200],
                ['provider', 'Issuer', 120],
                ['category', 'Category', 80],
              ]
            : []),
          ['certificationDate', 'Issue date', 10],
          ['expiryDate', 'Valid till', 10],
        ].map(([key, label, max]) => (
          <label key={String(key)} className={key === 'certificationName' ? 'cap-wide' : undefined}>
            <span>
              {label}
              {['certificationName', 'provider', 'category', 'certificationDate'].includes(
                String(key),
              ) ||
              (key === 'expiryDate' && c.fields.expiryDate !== null) ? (
                <span className="cert-required-mark"> *</span>
              ) : null}
            </span>
            <input
              type={
                String(key).includes('Date') ? 'date' : key === 'credentialUrl' ? 'url' : 'text'
              }
              value={String(c.fields[key as keyof typeof c.fields] ?? '')}
              maxLength={Number(max)}
              disabled={
                working ||
                c.reuse ||
                (Boolean(c.renewedFromId) &&
                  ['certificationName', 'provider'].includes(String(key))) ||
                (key === 'expiryDate' && c.fields.expiryDate === null)
              }
              max={key === 'certificationDate' ? new Date().toISOString().slice(0, 10) : undefined}
              min={key === 'expiryDate' ? c.fields.certificationDate || undefined : undefined}
              onChange={e =>
                patchCertificate(c.id, {
                  fields: {
                    ...c.fields,
                    [key]: key === 'expiryDate' ? e.target.value || '' : e.target.value,
                  },
                })
              }
            />
          </label>
        ))}
        <div className="cap-wide cap-expiry-options">
          <div className="cap-expiry-presets" aria-label="Certificate validity duration">
            {[
              [6, '6 months'],
              [12, '1 year'],
              [18, '18 months'],
              [24, '2 years'],
            ].map(([months, label]) => {
              const expiry = addCredentialMonths(c.fields.certificationDate, Number(months));
              return (
                <button
                  type="button"
                  key={months}
                  className="secondary-button"
                  disabled={working || c.reuse || !expiry}
                  aria-pressed={Boolean(expiry && c.fields.expiryDate === expiry)}
                  onClick={() =>
                    patchCertificate(c.id, { fields: { ...c.fields, expiryDate: expiry } })
                  }
                >
                  {label}
                </button>
              );
            })}
          </div>
          <label className="cap-checkbox">
            <input
              type="checkbox"
              checked={c.fields.expiryDate === null}
              disabled={working || c.reuse}
              onChange={e =>
                patchCertificate(c.id, {
                  fields: { ...c.fields, expiryDate: e.target.checked ? null : '' },
                })
              }
            />
            Lifetime valid
          </label>
        </div>
        {(
          [
            ['credentialId', 'Credential ID', 200],
            ['credentialUrl', 'Verification URL', 1000],
          ] as const
        ).map(([key, label, max]) => (
          <label key={key}>
            {label}
            <input
              type={key === 'credentialUrl' ? 'url' : 'text'}
              value={c.fields[key]}
              maxLength={max}
              disabled={working || c.reuse}
              onChange={e =>
                patchCertificate(c.id, { fields: { ...c.fields, [key]: e.target.value } })
              }
            />
          </label>
        ))}
        <label>
          Notes
          <textarea
            maxLength={2000}
            disabled={working || c.reuse}
            value={c.fields.notes}
            onChange={e =>
              patchCertificate(c.id, {
                fields: { ...c.fields, notes: e.target.value },
              })
            }
          />
        </label>
      </div>
    );
  };
  const close = () => {
    if (busy || uploadBusy || domainBusy) return;
    if (dirty.current || domainDirty.current) setDiscard(true);
    else onClose();
  };
  function openCertificates() {
    if (!certs.length) addCertificate(false);
    else {
      setHasCertificate(true);
      setExpandedCertificate(expandedCertificate ?? certs[0].id);
    }
    setError('');
    setPage(0);
  }
  const title = isRenewal
    ? 'Renew certificate'
    : entry === 'certificate' ||
        Boolean(initialCredential) ||
        (Boolean(submissionId) && draftReady && certs.length > 0 && skills.length === 0)
      ? 'Add certificate'
      : 'Add skill';
  return (
    <>
      <FormDialog
        title={title}
        className="capability-composer"
        busy={busy || uploadBusy || domainBusy}
        onClose={close}
        stepNavigation
        page={page}
        onPageChange={visiblePage => {
          const next = visiblePage;
          if (working) return;
          if (next === 0) {
            openCertificates();
            return;
          }
          if (page === 0 && next > 0 && isRenewal && !hasUploadedCertificate) {
            setError('Upload the renewed certificate before continuing.');
            return;
          }
          if (page === 0 && next > 0 && hasUploadedCertificate && !checkCertificates()) return;
          if (page === 0 && next === 1 && !hasUploadedCertificate && !hasCertificateDetails) {
            setCerts([]);
            setHasCertificate(false);
          }
          if (next === 2) {
            if (savingBlocked) return;
            const invalid = validate(true);
            if (invalid) {
              setError(invalid);
              return;
            }
          }
          setError('');
          setPage(next);
        }}
        message={
          error ? (
            <p role="alert">{error}</p>
          ) : phase ? (
            <p role="status">{phase}</p>
          ) : draftLoading ? (
            <p role="status">Loading your saved draft…</p>
          ) : optionsError && !showingDomain ? (
            <p role="alert">{optionsError}</p>
          ) : page === 0 && isRenewal ? (
            <p className="cap-renewal-info">
              Upload your renewed certificate and enter its new credential ID, issue date and
              expiry. The previous certificate moves to history after approval.
            </p>
          ) : undefined
        }
        pages={[
          {
            label: 'Certificates',
            content: (
              <section className="cap-entry">
                {hasCertificate && (
                  <section className="cap-upload-step">
                    {certs.map((c, index) => (
                      <details
                        key={c.id}
                        className="cap-accordion cap-entry-certificate"
                        open={expandedCertificate === c.id}
                      >
                        <summary
                          onClick={e => {
                            e.preventDefault();
                            if (!working)
                              setExpandedCertificate(
                                expandedCertificate === c.id ? undefined : c.id,
                              );
                          }}
                        >
                          <Award size={18} />
                          <span>
                            <strong>
                              {c.fields.certificationName || `Certificate ${index + 1}`}
                            </strong>
                          </span>
                          <span className="cap-pill">{c.reuse ? 'Approved' : 'Draft'}</span>
                        </summary>
                        <section
                          className="cap-upload-card"
                          aria-busy={autofillingCertificate === c.id}
                        >
                          <div
                            className={`cap-upload-file${autofillingCertificate === c.id ? ' is-reading' : ''}`}
                          >
                            {page === 0 && expandedCertificate === c.id && (
                              <FileCard
                                key={`${c.id}:${fileRefresh}`}
                                certificate={c}
                                busy={working}
                                onBusy={setUploadBusy}
                                onFile={file => patchCertificate(c.id, { file, uploaded: false })}
                                submissionId={id.current}
                                fileAvailable={fileAvailable}
                                onStoredFile={() =>
                                  setCerts(old =>
                                    old.map(item =>
                                      item.id === c.id ? { ...item, uploaded: true } : item,
                                    ),
                                  )
                                }
                              />
                            )}
                            {page === 0 &&
                              expandedCertificate === c.id &&
                              !fileAvailable &&
                              !availabilityLoading && (
                                <button
                                  type="button"
                                  className="secondary-button"
                                  disabled={working}
                                  onClick={() => setAvailabilityAttempt(v => v + 1)}
                                >
                                  Retry upload availability
                                </button>
                              )}
                            {autofillingCertificate === c.id && (
                              <p className="cap-reading-status" role="status">
                                <Sparkles size={16} /> Reading certificate…
                              </p>
                            )}
                            {Boolean(c.fields.certificationName) && (
                              <div className="cap-selected-cert-card">
                                <div className="cap-selected-cert-body">
                                  <span className="cap-selected-cert-eyebrow">
                                    Selected certificate
                                  </span>
                                  <strong>{c.fields.certificationName}</strong>
                                  {(c.fields.provider || c.fields.category) && (
                                    <small>
                                      {[c.fields.provider, c.fields.category]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </small>
                                  )}
                                </div>
                                {!c.reuse && !c.renewedFromId && (
                                  <button
                                    type="button"
                                    className="cap-selected-cert-clear"
                                    aria-label="Clear selected certificate"
                                    title="Clear selected certificate"
                                    disabled={working}
                                    onClick={() => {
                                      patchCertificate(c.id, {
                                        fields: {
                                          ...c.fields,
                                          certificationName: '',
                                          provider: '',
                                          category: '',
                                        },
                                      });
                                      setManualIdentity(old => ({ ...old, [c.id]: false }));
                                    }}
                                  >
                                    <X size={16} aria-hidden="true" />
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                          <div className="cap-upload-guide">
                            <div className="cap-guide-header">
                              <span className="cap-guide-title">Certificate details</span>
                              {!c.reuse && (
                                <button
                                  type="button"
                                  className="admin-primary cap-autofill-btn"
                                  disabled={working || (!c.file && !c.uploaded) || !aiAvailable}
                                  onClick={() => void autofill(c)}
                                  title={
                                    !c.file && !c.uploaded
                                      ? 'Upload a certificate to autofill'
                                      : undefined
                                  }
                                >
                                  <Sparkles size={14} />{' '}
                                  {autofillingCertificate === c.id
                                    ? 'Reading certificate…'
                                    : 'Autofill with AI'}
                                </button>
                              )}
                            </div>
                            {c.reuse && <p>Already approved</p>}
                            {!aiAvailable && !availabilityLoading && !c.reuse && (
                              <p className="cap-help">
                                AI unavailable. You can fill the details yourself.
                              </p>
                            )}
                            {catalogueAutofill[c.id] && (
                              <p className="cap-upload-result" role="status">
                                {catalogueAutofillMessage(catalogueAutofill[c.id])}
                              </p>
                            )}
                            {certificateFieldsUI(c)}
                          </div>
                          <button
                            type="button"
                            className="cap-remove"
                            disabled={working || Boolean(c.renewedFromId)}
                            onClick={() => {
                              dirty.current = true;
                              if (c.id === originalCertificateId.current)
                                originalCertificateId.current = undefined;
                              const remaining = certs.filter(item => item.id !== c.id);
                              setCerts(remaining);
                              if (expandedCertificate === c.id)
                                setExpandedCertificate(remaining[0]?.id);
                            }}
                          >
                            Remove certificate from this draft
                          </button>
                        </section>
                      </details>
                    ))}
                    {ownCertificates.some(c => !certs.some(v => v.id === c.id)) && (
                      <label>
                        Link an existing certification
                        <select
                          value=""
                          disabled={working || certs.length >= 10}
                          onChange={e => {
                            const own = ownCertificates.find(c => c.id === e.target.value);
                            if (!own) return;
                            dirty.current = true;
                            setHasCertificate(true);
                            setExpandedCertificate(own.id);
                            setCerts(old => [...old, existingCertificate(own)]);
                          }}
                        >
                          <option value="">Choose from my credentials…</option>
                          {ownCertificates
                            .filter(c => !certs.some(v => v.id === c.id))
                            .map(c => (
                              <option key={c.id} value={c.id}>
                                {c.certificationName} · {c.provider}
                              </option>
                            ))}
                        </select>
                      </label>
                    )}
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={working || certs.length >= 10}
                      onClick={() => addCertificate()}
                    >
                      <Plus size={16} /> Add another certificate
                    </button>
                  </section>
                )}
                {!hasCertificate && (
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={working}
                    onClick={() => addCertificate()}
                  >
                    <Plus size={16} /> Upload a certificate
                  </button>
                )}
              </section>
            ),
          },
          {
            label: 'Skills',
            content: (
              <div className="cap-composer-body">
                <section className="cap-skill-select">
                  <header>
                    <div>
                      <h3>
                        <span className="cap-section-number">1</span>{' '}
                        {showingDomain ? 'Add domain experience' : 'Choose your skills'}{' '}
                        {!showingDomain && !certs.length && (
                          <span className="cert-required-mark">*</span>
                        )}
                      </h3>
                      <p>
                        {showingDomain
                          ? 'Your reporting manager reviews this experience before it appears in Analytics.'
                          : certs.length
                            ? 'Skills are optional for certificates. Add a related skill if you want to claim proficiency.'
                            : 'Select skills below. Click a selected skill to edit its details and supporting certificates.'}
                      </p>
                    </div>
                    <div className="cap-skill-controls">
                      <div className="cap-step-actions" role="group" aria-label="Skill type">
                        {(['TECHNICAL', 'FUNCTIONAL'] as const).map(type => (
                          <button
                            key={type}
                            type="button"
                            className={
                              !showingDomain && skillType === type
                                ? 'primary-button'
                                : 'secondary-button'
                            }
                            aria-pressed={!showingDomain && skillType === type}
                            disabled={working}
                            onClick={() => {
                              if (showingDomain) setDomainTab('inactive');
                              if (skillType === type) return;
                              setSkillType(type);
                              setCataloguePage(1);
                              loadedCataloguePage.current = 0;
                              setOptions([]);
                              setCatalogueTotal(0);
                              setSearching(true);
                            }}
                          >
                            {type === 'TECHNICAL' ? 'Technical' : 'Functional'}
                          </button>
                        ))}
                        {allowDomainClaim && (
                          <button
                            type="button"
                            className={showingDomain ? 'primary-button' : 'secondary-button'}
                            aria-pressed={showingDomain}
                            disabled={working}
                            onClick={() => setDomainTab('active')}
                          >
                            Domain
                          </button>
                        )}
                      </div>
                    </div>
                  </header>
                  {allowDomainClaim && domainTab && (
                    <div hidden={!showingDomain}>
                      <DomainExperienceClaimForm
                        onBack={() => setDomainTab('inactive')}
                        onBusy={setDomainBusy}
                        submitSlot={domainSubmitSlot}
                        onChange={() => {
                          domainDirty.current = true;
                        }}
                        onSaved={() => {
                          domainDirty.current = false;
                          setDomainTab(undefined);
                          toast.success(
                            'Domain experience submitted to your N+1. View it in your profile.',
                          );
                          if (!submissionId && !dirty.current && !skills.length && !certs.length)
                            onClose();
                        }}
                      />
                    </div>
                  )}
                  {!showingDomain && !skillsReady && initializing && (
                    <p role="status">Checking your existing skill claims…</p>
                  )}
                  <div className="cap-search" hidden={showingDomain}>
                    <Search size={18} />
                    <input
                      aria-label="Search related skills"
                      value={query}
                      maxLength={100}
                      disabled={working}
                      onChange={e => {
                        setQuery(e.target.value);
                        setCataloguePage(1);
                        loadedCataloguePage.current = 0;
                        setOptions([]);
                        setCatalogueTotal(0);
                        setSearching(true);
                      }}
                      placeholder={
                        skillType === 'FUNCTIONAL'
                          ? 'Search skill or vendor…'
                          : 'Search skill name or category…'
                      }
                    />
                    <details className="cap-show-all" hidden={Boolean(query.trim())}>
                      <summary>Show all</summary>{' '}
                      <div className="cap-skill-grid" aria-busy={searching}>
                        {options
                          .filter(option => !skills.some(s => s.choice.id === option.id))
                          .map(option => (
                            <button
                              key={option.id}
                              type="button"
                              disabled={
                                working ||
                                !skillsReady ||
                                skills.some(s => s.choice.id === option.id) ||
                                skills.length >= 10
                              }
                              onClick={() => addSkill(option)}
                            >
                              <Plus size={15} />
                              {option.name}
                              <small>
                                {[option.vendor, option.category].filter(Boolean).join(' · ')}
                              </small>
                            </button>
                          ))}
                        {searching && <span role="status">Searching catalogue…</span>}
                        {options.length < catalogueTotal && (
                          <button
                            type="button"
                            disabled={working || searching}
                            onClick={() => {
                              setSearching(true);
                              setCataloguePage(loadedCataloguePage.current + 1);
                              setCatalogueAttempt(v => v + 1);
                            }}
                          >
                            Show more skills <Plus size={16} />
                          </button>
                        )}
                      </div>
                    </details>
                  </div>
                  {!showingDomain && catalogueError && (
                    <div>
                      <p role="alert">{catalogueError}</p>
                      <button
                        type="button"
                        disabled={working || searching}
                        onClick={() => setCatalogueAttempt(attempt => attempt + 1)}
                      >
                        Retry catalogue
                      </button>
                    </div>
                  )}
                  <div className="cap-suggestion-bar" hidden={showingDomain}>
                    <div className="cap-skill-results" aria-busy={searching}>
                      {[
                        ...new Map(visibleSuggestions.map(v => [v.skill.id, v.skill])).values(),
                        ...options
                          .slice(0, query.trim() ? options.length : 12)
                          .filter(
                            option => !visibleSuggestions.some(v => v.skill.id === option.id),
                          ),
                      ]
                        .filter(
                          option =>
                            !skills.some(s => s.choice.id === option.id) &&
                            (!query.trim() ||
                              `${option.name} ${option.category} ${option.vendor ?? ''}`
                                .toLowerCase()
                                .includes(query.trim().toLowerCase())),
                        )
                        .map(option => {
                          const suggested = activeSuggestions.find(v => v.skill.id === option.id);
                          return (
                            <button
                              key={option.id}
                              type="button"
                              className={suggested ? 'cap-ai-suggested-skill' : undefined}
                              title={suggested?.reason}
                              disabled={
                                working ||
                                !skillsReady ||
                                skills.some(s => s.choice.id === option.id) ||
                                skills.length >= 10
                              }
                              onClick={() => addSkill(option)}
                            >
                              {suggested ? <Sparkles size={15} /> : <Plus size={15} />}
                              {option.name}
                              <small>
                                {suggested
                                  ? suggested.reason.startsWith('Catalogue mapping')
                                    ? 'Catalogue suggested'
                                    : 'AI suggested'
                                  : [option.vendor, option.category].filter(Boolean).join(' · ')}
                              </small>
                            </button>
                          );
                        })}
                      {searching && <span role="status">Searching catalogue…</span>}
                      {query.trim() && options.length < catalogueTotal && (
                        <button
                          type="button"
                          disabled={working || searching}
                          onClick={() => {
                            setSearching(true);
                            setCataloguePage(loadedCataloguePage.current + 1);
                            setCatalogueAttempt(value => value + 1);
                          }}
                        >
                          Show more skills <Plus size={16} />
                        </button>
                      )}
                      {!searching &&
                        !catalogueError &&
                        !options.length &&
                        !visibleSuggestions.length && (
                          <div className="cap-missing-skill">
                            <span>No {skillType.toLowerCase()} skills found.</span>
                            {searchTerm && loadedCataloguePage.current === 1 && (
                              <button
                                type="button"
                                disabled={
                                  working ||
                                  !skillsReady ||
                                  skills.length >= 10 ||
                                  skills.some(
                                    s => s.choice.name.trim().toLowerCase() === searchTerm,
                                  )
                                }
                                onClick={() =>
                                  addSkill({
                                    id: crypto.randomUUID(),
                                    name: query.trim(),
                                    category:
                                      skillType === 'FUNCTIONAL'
                                        ? 'Functional skills'
                                        : 'Technical skills',
                                    definitionRevision: 1,
                                    levels: commonLevels(),
                                    unlisted: { type: skillType, name: query.trim(), vendor: '' },
                                  })
                                }
                              >
                                Enter an unlisted skill
                              </button>
                            )}
                          </div>
                        )}
                    </div>
                  </div>

                  <section className="cap-selected-skills-section" hidden={showingDomain}>
                    <header className="cap-selected-skills-header">
                      <div>
                        <h4>Selected skills ({skills.length}/10)</h4>
                        <p className="cap-selected-skills-sub">
                          Set proficiency level and experience for each claim
                        </p>
                      </div>
                      {skills.some(skillDetailsError) && (
                        <span className="cap-status-badge incomplete">⚠️ Needs details</span>
                      )}
                    </header>
                    {!skills.length ? (
                      <div className="cap-skills-empty">
                        <p>
                          No skills selected yet. Search above or click suggested skills to add.
                        </p>
                      </div>
                    ) : (
                      <div
                        className="cap-selected-skills-list"
                        aria-label="Selected related skills"
                      >
                        {skills.map(s => {
                          const isComplete = !skillDetailsError(s);
                          return (
                            <div
                              key={s.id}
                              className={'cap-skill-card' + (!isComplete ? ' incomplete' : '')}
                            >
                              <div className="cap-skill-card-header">
                                <div className="cap-skill-card-info">
                                  <div className="cap-skill-card-meta">
                                    <div className="cap-skill-title-row">
                                      <button
                                        type="button"
                                        className="cap-skill-name-btn"
                                        disabled={working}
                                        onClick={() => {
                                          setSkillDialogError('');
                                          setEditingSkill(s.choice.id);
                                        }}
                                      >
                                        {s.choice.name}
                                      </button>
                                      {isComplete ? (
                                        <span className="cap-status-badge complete">
                                          <Check size={12} />{' '}
                                          {s.reuse
                                            ? 'Approved'
                                            : `${displayProficiencyName(s.rank, s.choice.levels.find(level => level.rank === s.rank)?.name)} · ${s.experienceMonths} mos`}
                                        </span>
                                      ) : (
                                        <span className="cap-status-badge incomplete">
                                          ⚠️ Needs details
                                        </span>
                                      )}
                                    </div>
                                    <span className="cap-skill-category">
                                      {s.choice.unlisted && 'Unlisted · '}
                                      {s.choice.category}
                                      {s.choice.unlisted?.vendor &&
                                        ` · ${s.choice.unlisted.vendor}`}
                                      {isComplete && s.lastUsedOn
                                        ? ` · Last used: ${s.lastUsedOn}`
                                        : ''}
                                    </span>
                                  </div>
                                </div>

                                <div className="cap-skill-card-actions">
                                  <button
                                    type="button"
                                    className="cap-skill-edit-btn"
                                    disabled={working}
                                    onClick={() => {
                                      setSkillDialogError('');
                                      setEditingSkill(s.choice.id);
                                    }}
                                    aria-label={`Edit ${s.choice.name}`}
                                  >
                                    <Pencil size={14} />
                                    <span>Edit</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="cap-skill-remove-btn"
                                    disabled={working}
                                    aria-label={`Remove ${s.choice.name}`}
                                    onClick={() => {
                                      dirty.current = true;
                                      setSkills(old => old.filter(v => v.id !== s.id));
                                      setPendingEvidence(old => {
                                        const next = { ...old };
                                        delete next[s.id];
                                        return next;
                                      });
                                      replaceCertificates(
                                        certs.flatMap(c => unlinkCertificateSkill(c, s.choice.id)),
                                      );
                                    }}
                                  >
                                    <X size={16} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                  <section className="cap-skill-support" hidden={showingDomain}>
                    <div className="cap-step-actions">
                      <h4>Supporting certificates</h4>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={working}
                        onClick={openCertificates}
                      >
                        <Plus size={16} /> Add certificate
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={working || !skills.length}
                        aria-expanded={Boolean(
                          linkSkill && skills.some(s => s.choice.id === linkSkill),
                        )}
                        onClick={() =>
                          setLinkSkill(
                            skills.some(s => s.choice.id === linkSkill)
                              ? undefined
                              : skills[0]?.choice.id,
                          )
                        }
                      >
                        <Link2 size={16} /> Link existing certificate
                      </button>
                    </div>
                    {linkSkill && skills.some(s => s.choice.id === linkSkill) && (
                      <>
                        {skills.length > 1 && (
                          <label>
                            Link to skill
                            <select
                              value={linkSkill}
                              disabled={working}
                              onChange={e => setLinkSkill(e.target.value)}
                            >
                              {skills.map(s => (
                                <option key={s.choice.id} value={s.choice.id}>
                                  {s.choice.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                        <label>
                          Search existing certificates
                          <input
                            type="search"
                            value={linkSearch}
                            placeholder="Filter approved certificates by name or issuer…"
                            maxLength={200}
                            onChange={event => setLinkSearch(event.target.value)}
                          />
                        </label>
                        {skillCertificates(linkSkill, true)}
                      </>
                    )}
                  </section>
                </section>
              </div>
            ),
          },
          {
            label: 'Review & submit',
            content: (
              <section className="cap-final">
                <h3>
                  {skills.length
                    ? 'Preview your linked capabilities'
                    : 'Preview your certifications'}
                </h3>
                <p>
                  {skills.length} distinct skills · {certs.length} distinct certifications.
                  Certificate support does not automatically verify proficiency.
                </p>
                <div className="cap-final-grid">
                  <section>
                    <header className="cap-step-actions">
                      <h4>Skills</h4>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={working}
                        onClick={() => {
                          setError('');
                          setPage(1);
                        }}
                      >
                        Edit skills
                      </button>
                    </header>
                    {skills.map(s => (
                      <div className="cap-final-item" key={s.id}>
                        <strong>{s.choice.name}</strong>
                        <span>
                          {s.reuse
                            ? 'Existing approved skill'
                            : `${displayProficiencyName(s.rank, s.choice.levels.find(level => level.rank === s.rank)?.name)} · ${s.experienceMonths} months`}
                        </span>
                        <p>{s.description}</p>
                        {s.choice.unlisted && (
                          <p className="cap-unlisted-note">
                            Your manager must request a catalogue entry for this unlisted skill
                            before approval.
                            {certs.length > 0 && ' All decisions will be saved together.'}
                          </p>
                        )}
                        {certs.some(c => c.skillIds.includes(s.choice.id)) && (
                          <ul aria-label={`Certificates linked to ${s.choice.name}`}>
                            {certs
                              .filter(c => c.skillIds.includes(s.choice.id))
                              .map(c => (
                                <li key={c.id}>{c.fields.certificationName}</li>
                              ))}
                          </ul>
                        )}
                      </div>
                    ))}
                  </section>
                  <section>
                    <header className="cap-step-actions">
                      <h4>Certificates</h4>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={working}
                        onClick={openCertificates}
                      >
                        {certs.length ? 'Edit certificates' : 'Add certificate'}
                      </button>
                    </header>
                    {certs.map(c => (
                      <div className="cap-final-item" key={c.id}>
                        <strong>{c.fields.certificationName}</strong>
                        {page === 2 && showUnlistedNote(c) && unlistedNote()}
                        {c.renewedFromId && (
                          <span className="cap-pill">
                            Renewal · replaces previous version after approval
                          </span>
                        )}
                        <span>
                          {c.fields.provider} ·{' '}
                          {c.fields.expiryDate
                            ? `Valid till ${c.fields.expiryDate}`
                            : 'Lifetime valid'}
                        </span>
                        <p>
                          Issued {c.fields.certificationDate}
                          {c.fields.credentialId
                            ? ` · Credential ID: ${c.fields.credentialId}`
                            : ''}
                        </p>
                        {c.file && <p>Attached: {c.file.name}</p>}
                        {initialCredential &&
                          c.id === originalCertificateId.current &&
                          c.skillIds.some(id => !skills.some(skill => skill.choice.id === id)) && (
                            <p className="cap-help">
                              Previously linked skills outside this request retain their existing
                              associations and review status.
                            </p>
                          )}
                      </div>
                    ))}
                    {!certs.length && (
                      <p>
                        No supporting certificates. Your skill claims can be reviewed independently.
                      </p>
                    )}
                  </section>
                </div>
                <p className="cap-callout">
                  Your current manager and eligible Business Analytics assignees can review this
                  request. The first saved decision is final. Each pending skill and certificate
                  gets its own decision.
                </p>
              </section>
            ),
          },
        ]}
        footer={
          showingDomain ? (
            <>
              <button
                type="button"
                className="secondary-button"
                disabled={domainBusy}
                onClick={() => {
                  domainDirty.current = false;
                  setDomainTab(undefined);
                  setError('');
                }}
              >
                Discard domain draft
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={domainBusy}
                onClick={close}
              >
                Cancel
              </button>
              <span className="cap-domain-submit" ref={setDomainSubmitSlot} />
            </>
          ) : (
            <>
              <button
                type="button"
                className="secondary-button"
                disabled={working || page === 0}
                onClick={() => (page === 1 ? openCertificates() : setPage(1))}
              >
                <ArrowLeft size={16} />
                Back
              </button>
              <span className="cap-footer-note">
                {phase || 'Your progress can be saved as a draft'}
              </span>
              <button
                type="button"
                className="secondary-button"
                disabled={busy || uploadBusy}
                onClick={close}
              >
                Cancel
              </button>
              {!draftReady && !draftLoading && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setDraftAttempt(v => v + 1)}
                >
                  Retry saved draft
                </button>
              )}
              {optionsError && !initializing && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    setInitializing(true);
                    setBootstrapAttempt(v => v + 1);
                  }}
                >
                  Retry options
                </button>
              )}
              {page < 2 ? (
                <>
                  {!submitOnly && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={savingBlocked || (!skills.length && !certs.length)}
                      onClick={() => void save(false)}
                    >
                      {draftOnly ? 'Save as draft' : 'Save draft'}
                    </button>
                  )}
                  {page === 0 && !draftOnly && !skills.length && certs.length > 0 && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={savingBlocked || !hasUploadedCertificate}
                      onClick={() => {
                        const invalid = validate(true);
                        if (invalid) {
                          setError(invalid);
                          return;
                        }
                        setError('');
                        setPage(2);
                      }}
                    >
                      Preview without skills
                    </button>
                  )}
                  {(!draftOnly || page === 0) && (
                    <button
                      type="button"
                      className="admin-primary"
                      disabled={
                        working ||
                        (page === 1 && selectionPending) ||
                        (page === 0 && isRenewal && !hasUploadedCertificate)
                      }
                      onClick={() => {
                        if (page === 0 && hasUploadedCertificate && !checkCertificates()) return;
                        const invalid = page === 1 ? validate(true) : '';
                        if (invalid) {
                          setError(invalid);
                          const incomplete = skills.find(s => !s.reuse && skillDetailsError(s));
                          if (incomplete) {
                            setSkillDialogError(skillDetailsError(incomplete));
                            setEditingSkill(incomplete.choice.id);
                          }
                          return;
                        }
                        if (
                          page === 0 &&
                          !hasUploadedCertificate &&
                          !hasCertificateDetails &&
                          !isRenewal
                        ) {
                          setCerts([]);
                          setHasCertificate(false);
                        }
                        setError('');
                        setPage(p => p + 1);
                      }}
                    >
                      {page === 1
                        ? 'Preview'
                        : hasUploadedCertificate || hasCertificateDetails || isRenewal
                          ? 'Continue'
                          : 'Continue without certificate'}
                      <ArrowRight size={16} />
                    </button>
                  )}
                </>
              ) : (
                <>
                  {!submitOnly && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={savingBlocked}
                      onClick={() => void save(false)}
                    >
                      {draftOnly ? 'Save as draft' : 'Save drafts'}
                    </button>
                  )}
                  {!draftOnly && (
                    <button
                      type="button"
                      className="admin-primary"
                      disabled={savingBlocked}
                      onClick={() => void save(true)}
                    >
                      <Send size={16} />{' '}
                      {skills.every(s => s.reuse) && certs.every(c => c.reuse)
                        ? 'Save links'
                        : 'Submit for approval'}
                    </button>
                  )}
                </>
              )}
              {recovery && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy || uploadBusy}
                  onClick={() => void recover()}
                >
                  Check saved submission
                </button>
              )}
            </>
          )
        }
      ></FormDialog>
      {editingSkill &&
        skills
          .filter(s => s.choice.id === editingSkill)
          .map(s => (
            <FormDialog
              key={s.id}
              title={s.choice.name}
              subtitle="Your proficiency and experience"
              className="cap-skill-dialog"
              busy={working}
              onClose={() => setEditingSkill(undefined)}
              message={skillDialogError ? <p role="alert">{skillDialogError}</p> : undefined}
              footer={
                <button
                  type="button"
                  className="admin-primary"
                  disabled={working}
                  onClick={() => {
                    const detailsError = s.reuse ? '' : skillDetailsError(s);
                    if (detailsError) {
                      setSkillDialogError(detailsError);
                      return;
                    }
                    setEditingSkill(undefined);
                  }}
                >
                  Done <Check size={16} />
                </button>
              }
            >
              {s.reuse ? (
                <>
                  <p className="cap-help">
                    This approved skill is linked without changing its proficiency or starting
                    another skill approval.
                  </p>
                  {skillCertificates(s.choice.id)}
                </>
              ) : (
                <div className="cap-skill-fields">
                  {s.choice.unlisted && (
                    <>
                      <p className="cap-unlisted-note" role="status">
                        Your manager must request a catalogue entry for this unlisted skill before
                        approval.
                      </p>
                      {s.choice.unlisted.type === 'FUNCTIONAL' && (
                        <label>
                          Vendor
                          <input
                            maxLength={100}
                            placeholder="e.g. Oracle or SAP"
                            value={s.choice.unlisted.vendor}
                            onChange={e =>
                              patchSkill(s.id, {
                                choice: {
                                  ...s.choice,
                                  unlisted: { ...s.choice.unlisted!, vendor: e.target.value },
                                },
                              })
                            }
                          />
                        </label>
                      )}
                    </>
                  )}
                  <section className="cap-proficiency cap-wide">
                    <h3>
                      Proficiency level <span className="cert-required-mark">*</span>
                    </h3>
                    <p>Select the level that best describes your current proficiency.</p>
                    <fieldset className="cap-proficiency-choices" disabled={working}>
                      <legend className="sr-only">Proficiency level</legend>
                      {s.choice.levels.map(level => (
                        <label
                          key={level.rank}
                          className={
                            'cap-proficiency-card' + (s.rank === level.rank ? ' selected' : '')
                          }
                        >
                          <input
                            type="radio"
                            name={`proficiency-${s.id}`}
                            value={level.rank}
                            checked={s.rank === level.rank}
                            required
                            onChange={() => patchSkill(s.id, { rank: level.rank })}
                          />
                          <strong>{displayProficiencyName(level.rank, level.name)}</strong>
                        </label>
                      ))}
                    </fieldset>
                    {s.choice.levels
                      .filter(level => level.rank === s.rank)
                      .map(level => (
                        <div
                          className="cap-proficiency-criterion"
                          key={level.rank}
                          aria-live="polite"
                        >
                          <Info size={20} aria-hidden="true" />
                          <div>
                            <strong>{displayProficiencyName(level.rank, level.name)}</strong>
                            <p>{level.description}</p>
                          </div>
                        </div>
                      ))}
                  </section>
                  <label>
                    <span>
                      Experience in months <span className="cert-required-mark">*</span>
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={600}
                      value={s.experienceMonths}
                      disabled={working}
                      onChange={e => patchSkill(s.id, { experienceMonths: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    Last used
                    <input
                      type="date"
                      max={new Date().toISOString().slice(0, 10)}
                      value={s.lastUsedOn}
                      disabled={working}
                      onChange={e => patchSkill(s.id, { lastUsedOn: e.target.value })}
                    />
                  </label>
                  <label className="cap-wide">
                    <span>Describe your experience</span>
                    <textarea
                      maxLength={2000}
                      value={s.description}
                      disabled={working}
                      onChange={e => patchSkill(s.id, { description: e.target.value })}
                    />
                  </label>
                  {skillCertificates(s.choice.id)}
                  <details className="cap-extra-field cap-wide">
                    <summary>
                      <Plus size={15} /> Projects
                    </summary>
                    <label>
                      Projects
                      <textarea
                        maxLength={2000}
                        value={s.projects}
                        disabled={working}
                        onChange={e => patchSkill(s.id, { projects: e.target.value })}
                      />
                    </label>
                  </details>
                  <details className="cap-extra-field cap-wide">
                    <summary>
                      <Plus size={15} /> Supporting references
                    </summary>
                    <label>
                      Supporting references
                      <textarea
                        maxLength={2000}
                        value={s.evidence}
                        disabled={working}
                        onChange={e => patchSkill(s.id, { evidence: e.target.value })}
                      />
                    </label>
                    {s.revision > 0 ? (
                      <ClaimEvidence
                        claim={{ id: s.id, revision: s.revision, evidence: s.evidence } as Claim}
                        onRevision={revision => patchSkill(s.id, { revision })}
                        onBusy={setUploadBusy}
                        onUseAsCertificate={file => useEvidenceAsCertificate(s, file)}
                      />
                    ) : (
                      <>
                        <label className="cap-evidence-upload">
                          <Plus size={15} /> Add evidence file
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp,application/pdf"
                            disabled={working || (pendingEvidence[s.id]?.length ?? 0) >= 6}
                            onChange={e => {
                              const file = e.target.files?.[0];
                              e.target.value = '';
                              if (!file) return;
                              if (
                                ![
                                  'image/jpeg',
                                  'image/png',
                                  'image/webp',
                                  'application/pdf',
                                ].includes(file.type) ||
                                file.size > 10 * 1024 * 1024
                              ) {
                                setSkillDialogError('Choose PDF, JPEG, PNG or WebP, up to 10 MB.');
                                return;
                              }
                              dirty.current = true;
                              setPendingEvidence(old => ({
                                ...old,
                                [s.id]: [...(old[s.id] ?? []), file].slice(0, 6),
                              }));
                            }}
                          />
                        </label>
                        <small>
                          PDF, JPEG, PNG or WebP - up to 10 MB - images compressed when saved
                        </small>
                      </>
                    )}
                    {(pendingEvidence[s.id] ?? []).map((file, index) => (
                      <div className="cap-pending-evidence" key={index}>
                        <span>{file.name}</span>
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={working}
                          onClick={() => useEvidenceAsCertificate(s, file)}
                        >
                          Use as certificate
                        </button>
                        <button
                          type="button"
                          className="admin-text-button"
                          disabled={working}
                          aria-label={`Remove ${file.name}`}
                          onClick={() =>
                            setPendingEvidence(old => ({
                              ...old,
                              [s.id]: old[s.id].filter((_, i) => i !== index),
                            }))
                          }
                        >
                          <X size={15} />
                        </button>
                      </div>
                    ))}
                  </details>
                </div>
              )}
            </FormDialog>
          ))}
      {discard && (
        <FormDialog
          title="Discard unsaved changes?"
          className="cap-discard-dialog"
          onClose={() => setDiscard(false)}
          footer={
            <>
              <button
                type="button"
                className="secondary-button"
                autoFocus
                onClick={() => setDiscard(false)}
              >
                Keep editing
              </button>
              <button type="button" className="admin-primary" onClick={onClose}>
                Discard
              </button>
            </>
          }
        >
          <p>Your unsaved changes will be lost.</p>
        </FormDialog>
      )}
    </>
  );
}
