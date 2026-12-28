import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { authenticatedFetch } from '../auth';
import { readApiResponse } from '../api-response';
import { toast } from '../toast';
import { BusinessWorkflows, type ReviewDraft } from './BusinessWorkflows';
import type { BusinessContext } from './business-model';
import './business.css';

export const ReviewActor = createContext<string | undefined>(undefined);

export function ReviewAmendment({
  draft,
  reviewerId,
  primary = false,
  onRequested,
}: {
  draft: ReviewDraft;
  reviewerId?: string;
  primary?: boolean;
  onRequested?: () => void;
}) {
  const [context, setContext] = useState<BusinessContext>();
  const actorId = useContext(ReviewActor);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => () => request.current?.abort(), []);

  async function open() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setLoading(true);
    try {
      const current = await readApiResponse<BusinessContext>(
        await authenticatedFetch('/api/business/context', { signal: controller.signal }),
        'Catalogue amendment access could not be checked.',
      );
      if (
        !current.canAmend ||
        (reviewerId && current.actorId?.toLowerCase() !== reviewerId.toLowerCase())
      )
        throw Error('Catalogue requests require the assigned manager’s amendment access.');
      if (!controller.signal.aborted) setContext(current);
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  if (actorId && reviewerId && actorId.toLowerCase() !== reviewerId.toLowerCase()) return null;
  return (
    <>
      <button
        type="button"
        className={primary ? 'admin-primary' : 'secondary-button'}
        disabled={loading}
        onClick={open}
      >
        {loading ? 'Checking access…' : 'Request catalogue amendment'}
      </button>
      {error && <p role="alert">{error}</p>}
      {context && (
        <BusinessWorkflows
          context={context}
          view="amendments"
          reviewDraft={draft}
          onReviewClose={saved => {
            setContext(undefined);
            if (saved) {
              onRequested?.();
              toast.success(
                'Catalogue request submitted. Your approval decision is still pending.',
              );
            }
          }}
        />
      )}
    </>
  );
}
