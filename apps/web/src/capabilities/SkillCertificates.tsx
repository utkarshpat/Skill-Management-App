import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { Award, Eye, Plus } from 'lucide-react';
import { createPortal } from 'react-dom';
import { UnifiedPortfolioView } from '../UnifiedPortfolioView';
import { ExcelBulkActions } from '../ExcelBulkActions';
import { CapabilitySubmissions } from './CapabilitySubmissions';
import { authenticatedFetch } from '../auth';
import { readApiResponse } from '../api-response';
import { FormDialog } from '../FormDialog';
import {
  AskSkillGenie,
  certificateContext,
  certificateQuestion,
  readOwnCertificate,
} from '../AskSkillGenie';
import { CertificationImage } from '../certifications/CertificationImage';
import { loadCertificationPortfolio } from '../certifications/certification-portfolio';
import {
  certificationFields,
  certificationRenewalFields,
  certificationRenewalId,
  certificationStatusLabels,
  credentialValidity,
} from '../certifications/certification-model';
import type { CertificationPage, CertificationRecord } from '../certifications/types';
import { CapabilityComposer, preloadCapabilityComposer } from './DeferredCapabilityDialogs';
import '../certifications/certifications.css';
import '../skills-profile.css';
import { uniqueCertificates } from './SupportingCertificates';
import { notificationUpdateMatches } from '../notification-model';
import { RelatedCapabilities } from './RelatedCapabilities';

type CertificateContext = {
  data?: CertificationPage;
  loading: boolean;
  error: string;
  today: string;
  open: (id: string) => void;
  edit: (record: CertificationRecord) => void;
  renew: (record: CertificationRecord) => void;
  retry: () => void;
};
const OwnCertificates = createContext<CertificateContext | undefined>(undefined);
export const useOwnCertificates = () => useContext(OwnCertificates);

export function SkillCertificates({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const [data, setData] = useState<CertificationPage>();
  const [loading, setLoading] = useState(enabled),
    [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0),
    [viewing, setViewing] = useState<CertificationRecord>();
  const [focusFeedback, setFocusFeedback] = useState(false);
  useEffect(() => {
    if (!viewing) setFocusFeedback(false);
  }, [viewing]);
  const [opening, setOpening] = useState(false),
    [detailError, setDetailError] = useState('');
  const [editing, setEditing] = useState<CertificationRecord>(),
    [renewing, setRenewing] = useState(false);
  const [today, setToday] = useState(() => new Date().toISOString().slice(0, 10));
  const detailRequest = useRef<AbortController | undefined>(undefined);
  const consumed = useRef('');
  useEffect(() => {
    const tick = () => setToday(new Date().toISOString().slice(0, 10));
    const timer = window.setInterval(tick, 60_000);
    window.addEventListener('focus', tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, []);
  useEffect(() => {
    const refresh = () => setAttempt(v => v + 1);
    const refreshRemote = (event: Event) => {
      if (notificationUpdateMatches(event, ['Skills & approvals', 'Profile & access'])) refresh();
    };
    window.addEventListener('own-skills-updated', refresh);
    window.addEventListener('notifications-remote-updated', refreshRemote);
    return () => {
      detailRequest.current?.abort();
      window.removeEventListener('own-skills-updated', refresh);
      window.removeEventListener('notifications-remote-updated', refreshRemote);
    };
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    setLoading(enabled);
    setError('');
    if (!enabled) {
      detailRequest.current?.abort();
      setOpening(false);
      setViewing(undefined);
      setEditing(undefined);
      setDetailError('');
      setData(undefined);
      return () => abort.abort();
    }
    loadCertificationPortfolio(
      async page =>
        readApiResponse<CertificationPage>(
          await authenticatedFetch(`/api/certifications?view=mine&page=${page}&search=`, {
            signal: abort.signal,
          }),
          'Your certificates could not be loaded. Please try again.',
        ),
      abort.signal,
    )
      .then(result => {
        if (!abort.signal.aborted) setData(result);
      })
      .catch(e => {
        if (!abort.signal.aborted) {
          setData(undefined);
          if (e.status === 401 || e.status === 403) {
            detailRequest.current?.abort();
            setOpening(false);
            setViewing(undefined);
            setEditing(undefined);
            setDetailError('');
          }
          setError(e.message);
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [enabled, attempt]);
  async function open(id: string, renewal = false, editMode = false) {
    detailRequest.current?.abort();
    const abort = new AbortController();
    detailRequest.current = abort;
    setViewing(undefined);
    setDetailError('');
    setOpening(true);
    try {
      const result = await readApiResponse<{ record: CertificationRecord }>(
        await authenticatedFetch(`/api/certifications/${encodeURIComponent(id)}`, {
          signal: abort.signal,
        }),
        'This certificate could not open. Please try again.',
      );
      if (abort.signal.aborted) return;
      if (renewal && (!data?.canManage || !data.canUploadImage)) {
        setViewing(result.record);
        return;
      }
      if (renewal && result.record.activeRenewalId) {
        setDetailError('A renewal is already in progress. Open it to continue.');
        const renewalResult = await readApiResponse<{ record: CertificationRecord }>(
          await authenticatedFetch(`/api/certifications/${result.record.activeRenewalId}`, {
            signal: abort.signal,
          }),
          'The existing renewal could not open.',
        );
        if (abort.signal.aborted) return;
        setDetailError('');
        if (renewalResult.record.canEdit) {
          setRenewing(false);
          setEditing(renewalResult.record);
        } else setViewing(renewalResult.record);
        return;
      }
      if (
        renewal &&
        data?.canManage &&
        data.canUploadImage &&
        result.record.status === 'APPROVED' &&
        result.record.expiryDate &&
        !result.record.supersededById
      ) {
        setRenewing(true);
        setEditing(result.record);
      } else if (editMode && data?.canManage && result.record.canEdit) {
        setRenewing(false);
        setEditing(result.record);
      } else setViewing(result.record);
    } catch (e) {
      if (!abort.signal.aborted) setDetailError((e as Error).message);
    } finally {
      if (!abort.signal.aborted) setOpening(false);
    }
  }
  useEffect(() => {
    const renewalId = certificationRenewalId(params.get('renew'));
    const editId = certificationRenewalId(params.get('editRecord'));
    const target =
      renewalId ??
      editId ??
      certificationRenewalId(params.get('record') ?? params.get('certification'));
    const navigation = location.key + ':' + target;
    if (!enabled || !data || loading || !target || consumed.current === navigation) return;
    consumed.current = navigation;
    void open(target, Boolean(renewalId), Boolean(!renewalId && editId));
    if (location.pathname === '/certifications') {
      const next = new URLSearchParams(params);
      for (const key of ['renew', 'editRecord', 'record', 'certification']) next.delete(key);
      setParams(next, { replace: true });
    }
  }, [params, enabled, data, loading, location.key]);
  const close = () => {
    detailRequest.current?.abort();
    setOpening(false);
    setViewing(undefined);
    setDetailError('');
  };
  return (
    <OwnCertificates.Provider
      value={
        enabled
          ? {
              data,
              loading,
              error,
              today,
              open: id => void open(id),
              edit: record => {
                setRenewing(false);
                setEditing(record);
              },
              renew: record => void open(record.id, true),
              retry: () => setAttempt(v => v + 1),
            }
          : undefined
      }
    >
      {children}
      {(opening || viewing || detailError) && (
        <FormDialog
          title={viewing?.certificationName || 'Certificate'}
          subtitle={viewing?.provider}
          initialFocus={focusFeedback ? '[data-genie-section="feedback"]' : undefined}
          onClose={close}
          footer={
            <>
              {viewing && (
                <AskSkillGenie
                  load={async signal => {
                    const latest = await readOwnCertificate(viewing.id, signal);
                    return {
                      prompt: certificateQuestion(latest),
                      record: certificateContext(
                        latest,
                        (record, action) => {
                          if (action === 'renew') void open(record.id, true);
                          else {
                            setFocusFeedback(action === 'feedback');
                            setViewing(record);
                          }
                        },
                        Boolean(data?.canManage && data.canUploadImage),
                      ),
                    };
                  }}
                  onOpen={close}
                />
              )}
              <button type="button" className="secondary-button" onClick={close}>
                Close
              </button>
              {viewing?.canEdit && data?.canManage && (
                <button
                  type="button"
                  className="admin-primary"
                  onClick={() => {
                    setRenewing(false);
                    setEditing(viewing);
                    setViewing(undefined);
                  }}
                >
                  Edit
                </button>
              )}
              {viewing?.status === 'APPROVED' &&
                !viewing.supersededById &&
                viewing.expiryDate &&
                data?.canManage &&
                data.canUploadImage && (
                  <button
                    type="button"
                    className="admin-primary"
                    onClick={() => {
                      void open(viewing.id, true);
                    }}
                  >
                    {viewing.activeRenewalId ? 'Continue renewal' : 'Renew certificate'}
                  </button>
                )}
            </>
          }
        >
          {opening ? (
            <p role="status" className="cap-callout">
              Opening certificate…
            </p>
          ) : detailError ? (
            <p role="alert" className="cap-callout">
              {detailError}
            </p>
          ) : (
            viewing && (
              <section className="cap-certificate-detail">
                <div className="cap-certificate-facts">
                  {viewing.supersededById && (
                    <p className="cap-callout">
                      Renewed certificate approved. This version is kept in history.{' '}
                      <button
                        className="skills-text-link"
                        onClick={() => void open(viewing.supersededById!)}
                      >
                        View latest certificate
                      </button>
                    </p>
                  )}
                  {viewing.renewedFromId && (
                    <button
                      className="skills-text-link"
                      onClick={() => void open(viewing.renewedFromId!)}
                    >
                      View previous certificate
                    </button>
                  )}
                  <p>{certificationStatusLabels[viewing.status]}</p>
                  <p
                    className={
                      credentialValidity(viewing.expiryDate, today) === 'Expired'
                        ? 'cert-expired'
                        : ''
                    }
                  >
                    {credentialValidity(viewing.expiryDate, today)}
                    {viewing.expiryDate && ` · ${viewing.expiryDate}`}
                  </p>
                  <p>
                    Issued {viewing.certificationDate} · {viewing.category}
                  </p>
                  {viewing.credentialId && <p>Credential ID: {viewing.credentialId}</p>}
                  {viewing.credentialUrl && (
                    <a href={viewing.credentialUrl} target="_blank" rel="noopener noreferrer">
                      Verify with issuer
                    </a>
                  )}
                  {viewing.notes && <p>{viewing.notes}</p>}
                  {viewing.feedback && (
                    <section className="cert-feedback">
                      <h3>Manager feedback</h3>
                      <p tabIndex={-1} data-genie-section="feedback">
                        {viewing.feedback}
                      </p>
                    </section>
                  )}
                  <RelatedCapabilities kind="CERTIFICATION" id={viewing.id} />
                </div>
                {data?.canUploadImage && <CertificationImage id={viewing.id} />}
              </section>
            )
          )}
        </FormDialog>
      )}
      {editing && (
        <CapabilityComposer
          knownFileAvailable={data?.canUploadImage}
          submissionId={!renewing ? editing.activeSubmissionId : undefined}
          initialCredential={
            !renewing && !editing.activeSubmissionId
              ? { ...editing, fields: certificationFields(editing) }
              : undefined
          }
          renewal={
            renewing
              ? {
                  id: editing.id,
                  fields: certificationRenewalFields(editing, today),
                  skillIds: editing.relatedSkills?.map(s => s.id),
                }
              : undefined
          }
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            setAttempt(v => v + 1);
          }}
        />
      )}
    </OwnCertificates.Provider>
  );
}

export function CertificatePortfolio({
  actionsContainer,
  canImportCertificates = false,
}: {
  actionsContainer?: HTMLElement | null;
  canImportCertificates?: boolean;
}) {
  const context = useOwnCertificates();
  const [adding, setAdding] = useState(false);
  const [params] = useSearchParams();
  if (!context) return null;
  const { data, loading, error, today, open, edit, renew, retry } = context;
  const actions = data && (
    <>
      {canImportCertificates && (
        <ExcelBulkActions kind="certifications" showImport onImported={retry} />
      )}
      {data.canManage && (
        <button
          className="admin-primary"
          disabled={loading}
          onPointerEnter={preloadCapabilityComposer}
          onFocus={preloadCapabilityComposer}
          onClick={() => setAdding(true)}
        >
          <Plus size={17} /> Add certificate
        </button>
      )}
    </>
  );
  return (
    <>
      <CapabilitySubmissions onUpdated={retry} />
      {actionsContainer
        ? createPortal(actions, actionsContainer)
        : actions && <div className="my-skills-actions">{actions}</div>}
      {error ? (
        <section className="profile-panel" role="alert">
          <p>{error}</p>
          <button className="secondary-button" onClick={retry}>
            Retry
          </button>
        </section>
      ) : !data ? (
        <section className="profile-panel" role="status">
          Loading your certifications…
        </section>
      ) : (
        <UnifiedPortfolioView
          claims={emptyClaims}
          certificates={data.records}
          certificatesToday={today}
          canClaim={false}
          canManageCertificates={data.canManage}
          canRenewCertificates={Boolean(data.canManage && data.canUploadImage)}
          loading={loading}
          initialType="cert"
          initialStatus={params.get('status') ?? ''}
          extraInsights={<CertificateRenewalSummary />}
          onView={ignoreSkill}
          onEdit={ignoreSkill}
          onSubmit={ignoreSkill}
          onCertificate={open}
          onEditCertificate={edit}
          onRenewCertificate={renew}
        />
      )}
      {adding && (
        <CapabilityComposer
          entry="certificate"
          knownFileAvailable={data?.canUploadImage}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            retry();
          }}
        />
      )}
    </>
  );
}
const emptyClaims: import('../MySkills').Claim[] = [];
const ignoreSkill = () => {};

export function CertificateRenewalSummary() {
  const context = useOwnCertificates();
  if (!context) return null;
  const { data, loading, error, today, open, retry } = context;
  if (error)
    return (
      <section className="skills-insight-card">
        <h3>Certificates</h3>
        <p role="alert">{error}</p>
        <button type="button" className="skills-text-link" onClick={retry}>
          Try again
        </button>
      </section>
    );
  if (!data)
    return (
      <section className="skills-insight-card">
        <h3>Certificates</h3>
        <p role="status">Getting your certificates ready…</p>
      </section>
    );
  const history = uniqueCertificates(data.records).filter(c => c.supersededById);
  const records = uniqueCertificates(data.records).filter(c => !c.supersededById);
  const attention = records.filter(
    c =>
      c.status === 'APPROVED' &&
      ['Expired', 'Expires soon'].includes(credentialValidity(c.expiryDate, today)),
  );
  const unlinked = records.filter(c => !c.relatedSkills?.length);
  return (
    <section className="skills-insight-card cap-renewal-summary" aria-busy={loading}>
      <h3>
        <Award size={18} /> Certificate renewals
      </h3>
      <div className="cap-renewal-counts">
        <span>
          <strong>{records.length}</strong>
          {records.length === 1 ? 'Certificate' : 'Certificates'}
        </span>
        <span>
          <strong>
            {attention.filter(c => credentialValidity(c.expiryDate, today) === 'Expired').length}
          </strong>
          Expired
        </span>
        <span>
          <strong>
            {
              attention.filter(c => credentialValidity(c.expiryDate, today) === 'Expires soon')
                .length
            }
          </strong>
          Expiring soon
        </span>
      </div>
      {!attention.length && <p>No renewals due in the next 90 days.</p>}
      {!!history.length && (
        <details>
          <summary>Renewal history ({history.length})</summary>
          <div className="cap-renewal-list">
            {history.map(c => (
              <button type="button" key={c.id} onClick={() => open(c.id)}>
                <span>
                  {c.certificationName}
                  <small>Previous certificate · {c.credentialId || c.certificationDate}</small>
                </span>
                <Eye size={16} />
              </button>
            ))}
          </div>
        </details>
      )}
      {!!attention.length && (
        <details>
          <summary>{attention.length} need attention</summary>
          <div className="cap-renewal-list">
            {attention.map(c => (
              <button type="button" key={c.id} onClick={() => open(c.id)} disabled={loading}>
                <span>
                  {c.certificationName}
                  <small>
                    {credentialValidity(c.expiryDate, today)} · {c.expiryDate}
                  </small>
                </span>
                <Eye size={16} />
              </button>
            ))}
          </div>
        </details>
      )}
      {!!unlinked.length && (
        <details>
          <summary>{unlinked.length} without linked skills</summary>
          <div className="cap-renewal-list">
            {unlinked.map(c => (
              <button type="button" key={c.id} disabled={loading} onClick={() => open(c.id)}>
                <span>
                  {c.certificationName}
                  <small>{certificationStatusLabels[c.status]}</small>
                </span>
                <Eye size={16} />
              </button>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
