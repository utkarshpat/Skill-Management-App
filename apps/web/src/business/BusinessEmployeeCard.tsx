import { useEffect, useState } from 'react';
import { Award, BriefcaseBusiness, Building2, Layers3, UserRound } from 'lucide-react';
import { readApiResponse } from '../api-response';
import { authenticatedFetch } from '../auth';
import { FormDialog } from '../FormDialog';
import { displayProficiencyName } from '../proficiency';
import { BusinessRecordDate } from './BusinessRecordDate';

type Dataset = 'skills' | 'certifications';
interface CardData {
  profile: {
    name: string;
    employeeCode: string;
    jobTitle?: string;
    placement?: string;
    reportingManager?: string;
  };
  rows: {
    id: string;
    name: string;
    category?: string;
    issuer?: string;
    chartRank?: number;
    recordedRank?: number;
    status: string;
    submittedAt?: string;
    reviewedAt?: string;
    validity?: string;
    issued?: string;
    expiry?: string;
  }[];
  total: number;
  pageSize: number;
}

export function BusinessEmployeeCard({
  employeeCode,
  name,
  scopeId,
  hierarchyId,
  initialDataset,
  onClose,
}: {
  employeeCode: string;
  name: string;
  scopeId: string | null;
  hierarchyId: string | null;
  initialDataset: Dataset;
  onClose: () => void;
}) {
  const [query, setQuery] = useState({ dataset: initialDataset, page: 1 });
  const [data, setData] = useState<CardData>();
  const [profile, setProfile] = useState<CardData['profile']>();
  const [error, setError] = useState('');
  const { dataset, page } = query;

  useEffect(() => {
    const abort = new AbortController();
    const { dataset, page } = query;
    const params = new URLSearchParams({ dataset, page: String(page) });
    if (scopeId) params.set('scopeId', scopeId);
    if (hierarchyId) params.set('hierarchyId', hierarchyId);
    authenticatedFetch(`/api/business/people/${encodeURIComponent(employeeCode)}/card?${params}`, {
      signal: abort.signal,
    })
      .then(response => readApiResponse<CardData>(response, 'Employee card is unavailable.'))
      .then(next => {
        if (!abort.signal.aborted) {
          setProfile(next.profile);
          setData(next);
        }
      })
      .catch(error => {
        if (!abort.signal.aborted) {
          setProfile(undefined);
          setError(error.message);
        }
      });
    return () => abort.abort();
  }, [query, employeeCode, scopeId, hierarchyId]);

  function show(nextDataset: Dataset, nextPage: number) {
    setError('');
    setData(undefined);
    setQuery({ dataset: nextDataset, page: nextPage });
  }

  return (
    <FormDialog
      className="bo-employee-card"
      title={profile?.name ?? name}
      subtitle={<span className="bo-person-code">{employeeCode}</span>}
      onClose={onClose}
      readOnly
    >
      {profile && (
        <dl className="bo-person-details">
          <div>
            <dt>
              <BriefcaseBusiness size={15} aria-hidden="true" /> Job title
            </dt>
            <dd>{profile.jobTitle ?? 'Unavailable'}</dd>
          </div>
          <div>
            <dt>
              <Building2 size={15} aria-hidden="true" /> Organization placement
            </dt>
            <dd>{profile.placement ?? 'Unavailable'}</dd>
          </div>
          <div>
            <dt>
              <UserRound size={15} aria-hidden="true" /> Reporting manager
            </dt>
            <dd>{profile.reportingManager ?? 'Unavailable in this scope'}</dd>
          </div>
        </dl>
      )}
      <div className="bo-person-tabs" role="group" aria-label="Employee records">
        <button
          type="button"
          aria-pressed={dataset === 'skills'}
          onClick={() => dataset !== 'skills' && show('skills', 1)}
        >
          <Layers3 size={16} aria-hidden="true" /> Skills
        </button>
        <button
          type="button"
          aria-pressed={dataset === 'certifications'}
          onClick={() => dataset !== 'certifications' && show('certifications', 1)}
        >
          <Award size={16} aria-hidden="true" /> Certifications
        </button>
      </div>
      {error ? (
        <div role="alert" className="bo-error">
          {error}{' '}
          <button type="button" className="secondary-button" onClick={() => show(dataset, page)}>
            Retry
          </button>
        </div>
      ) : !data ? (
        <p role="status" className="bo-person-state">
          Loading employee records…
        </p>
      ) : data.rows.length ? (
        <>
          <ul
            className="bo-person-records"
            aria-label={dataset === 'skills' ? 'Skill claims' : 'Certifications'}
          >
            {data.rows.map(record => (
              <li className="bo-person-record" key={record.id}>
                <div className="bo-person-record-heading">
                  <div>
                    <h3>{record.name}</h3>
                    {(record.issuer || record.category) && (
                      <p>{[record.issuer, record.category].filter(Boolean).join(' · ')}</p>
                    )}
                  </div>
                  <span className={`cap-status-pill ${record.status.toLowerCase()}`}>
                    {record.status.replaceAll('_', ' ')}
                  </span>
                </div>
                <dl className="bo-person-record-facts">
                  <div>
                    <dt>{dataset === 'skills' ? 'Claimed level' : 'Validity'}</dt>
                    <dd>
                      {dataset === 'skills'
                        ? record.chartRank
                          ? displayProficiencyName(record.chartRank)
                          : record.recordedRank
                            ? `Legacy rank ${record.recordedRank}`
                            : '—'
                        : (record.validity?.replaceAll('_', ' ') ?? '—')}
                    </dd>
                  </div>
                  <div>
                    <dt>Submitted on</dt>
                    <dd>
                      <BusinessRecordDate value={record.submittedAt} />
                    </dd>
                  </div>
                  <div>
                    <dt>Decision recorded on</dt>
                    <dd>
                      <BusinessRecordDate value={record.reviewedAt} />
                    </dd>
                  </div>
                  {dataset === 'certifications' && (
                    <>
                      <div>
                        <dt>Issued on</dt>
                        <dd>
                          <BusinessRecordDate value={record.issued} />
                        </dd>
                      </div>
                      <div>
                        <dt>Expires on</dt>
                        <dd>
                          <BusinessRecordDate value={record.expiry} />
                        </dd>
                      </div>
                    </>
                  )}
                </dl>
              </li>
            ))}
          </ul>
          {data.total > data.pageSize && (
            <div className="bo-pagination">
              <span>
                Page {page} of {Math.ceil(data.total / data.pageSize)}
              </span>
              <button
                type="button"
                className="secondary-button"
                disabled={page === 1}
                onClick={() => show(dataset, page - 1)}
              >
                Previous
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={page * data.pageSize >= data.total}
                onClick={() => show(dataset, page + 1)}
              >
                Next
              </button>
            </div>
          )}
        </>
      ) : (
        <p className="bo-person-state">
          No visible {dataset === 'skills' ? 'skill claims' : 'certifications'} in this scope.
        </p>
      )}
    </FormDialog>
  );
}
