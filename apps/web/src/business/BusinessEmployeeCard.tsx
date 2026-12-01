import { useEffect, useState } from 'react';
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
  const [error, setError] = useState('');
  const { dataset, page } = query;

  useEffect(() => {
    const abort = new AbortController();
    const params = new URLSearchParams({ dataset, page: String(page) });
    if (scopeId) params.set('scopeId', scopeId);
    if (hierarchyId) params.set('hierarchyId', hierarchyId);
    authenticatedFetch(`/api/business/people/${encodeURIComponent(employeeCode)}/card?${params}`, {
      signal: abort.signal,
    })
      .then(response => readApiResponse<CardData>(response, 'Employee card is unavailable.'))
      .then(next => {
        if (!abort.signal.aborted) setData(next);
      })
      .catch(error => {
        if (!abort.signal.aborted) setError(error.message);
      });
    return () => abort.abort();
  }, [dataset, page, employeeCode, scopeId, hierarchyId]);

  function show(nextDataset: Dataset, nextPage: number) {
    setError('');
    setData(undefined);
    setQuery({ dataset: nextDataset, page: nextPage });
  }

  return (
    <FormDialog
      className="bo-employee-card"
      title={data?.profile.name ?? name}
      subtitle={employeeCode}
      onClose={onClose}
      readOnly
    >
      {data && (
        <dl className="bo-person-details">
          <div>
            <dt>Job title</dt>
            <dd>{data.profile.jobTitle ?? 'Unavailable'}</dd>
          </div>
          <div>
            <dt>Organization placement</dt>
            <dd>{data.profile.placement ?? 'Unavailable'}</dd>
          </div>
          <div>
            <dt>Reporting manager</dt>
            <dd>{data.profile.reportingManager ?? 'Unavailable in this scope'}</dd>
          </div>
        </dl>
      )}
      <div className="bo-person-tabs" role="group" aria-label="Employee records">
        <button
          type="button"
          className="secondary-button"
          aria-pressed={dataset === 'skills'}
          onClick={() => dataset !== 'skills' && show('skills', 1)}
        >
          Skills
        </button>
        <button
          type="button"
          className="secondary-button"
          aria-pressed={dataset === 'certifications'}
          onClick={() => dataset !== 'certifications' && show('certifications', 1)}
        >
          Certifications
        </button>
      </div>
      {error ? (
        <p role="alert" className="bo-error">
          {error}
        </p>
      ) : !data ? (
        <p role="status">Loading employee records…</p>
      ) : data.rows.length ? (
        <>
          <div className="bo-table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">{dataset === 'skills' ? 'Skill' : 'Certification'}</th>
                  <th scope="col">{dataset === 'skills' ? 'Claimed level' : 'Validity'}</th>
                  <th scope="col">Review status</th>
                  <th scope="col">Submitted on</th>
                  <th scope="col">Decision recorded on</th>
                  {dataset === 'certifications' && <th scope="col">Issued / expires</th>}
                </tr>
              </thead>
              <tbody>
                {data.rows.map(record => (
                  <tr key={record.id}>
                    <td>
                      <strong>{record.name}</strong>
                      <br />
                      <small>{[record.issuer, record.category].filter(Boolean).join(' · ')}</small>
                    </td>
                    <td>
                      {dataset === 'skills'
                        ? record.chartRank
                          ? displayProficiencyName(record.chartRank)
                          : record.recordedRank
                            ? `Legacy rank ${record.recordedRank}`
                            : '—'
                        : (record.validity?.replaceAll('_', ' ') ?? '—')}
                    </td>
                    <td>
                      <span className={`cap-status-pill ${record.status.toLowerCase()}`}>
                        {record.status.replaceAll('_', ' ')}
                      </span>
                    </td>
                    <td>
                      <BusinessRecordDate value={record.submittedAt} />
                    </td>
                    <td>
                      <BusinessRecordDate value={record.reviewedAt} />
                    </td>
                    {dataset === 'certifications' && (
                      <td>
                        <BusinessRecordDate value={record.issued} /> /{' '}
                        <BusinessRecordDate value={record.expiry} />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
        <p>No visible {dataset === 'skills' ? 'skill claims' : 'certifications'} in this scope.</p>
      )}
    </FormDialog>
  );
}
