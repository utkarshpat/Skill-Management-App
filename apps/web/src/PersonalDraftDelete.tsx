import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { readApiResponse } from './api-response';
import { toast } from './toast';
import type { Submission } from './capabilities/capability-model';

type Draft = {
  id: string;
  revision: number;
  status: string;
  activeSubmissionId?: string;
};

export function PersonalDraftDelete({
  record,
  name,
  kind,
  disabled,
}: {
  record: Draft;
  name: string;
  kind: 'skill' | 'certificate';
  disabled: boolean;
}) {
  const [target, setTarget] = useState<{
    id: string;
    revision: number;
    recordRevision: number;
    Dialog: typeof import('./FormDialog').FormDialog;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (record.status !== 'DRAFT') return null;
  const submission = record.activeSubmissionId;
  const path =
    '/api/' +
    (kind === 'skill' ? 'my-skills' : 'certifications') +
    '/' +
    encodeURIComponent(record.id) +
    '/draft';

  async function preview() {
    setError('');
    setBusy(true);
    try {
      const { FormDialog: Dialog } = await import('./FormDialog');
      if (!submission) {
        setTarget({ Dialog, ...record, recordRevision: record.revision });
        return;
      }
      const { authenticatedFetch } = await import('./auth');
      const current = await readApiResponse<Submission>(
        await authenticatedFetch('/api/capability-submissions/' + encodeURIComponent(submission)),
        'Draft unavailable.',
      );
      const rows = kind === 'skill' ? current.skills : current.certifications;
      if (current.intake || current.skills.length + current.certifications.length !== 1)
        throw new Error('Edit the submission to separate this draft from other items first.');
      if (
        current.status !== 'DRAFT' ||
        current.id.toLowerCase() !== submission.toLowerCase() ||
        !rows.some(
          row =>
            row.id.toLowerCase() === record.id.toLowerCase() && row.revision === record.revision,
        )
      )
        throw new Error('Draft changed. Refresh before retrying.');
      setTarget({
        Dialog,
        id: current.id,
        revision: current.revision,
        recordRevision: record.revision,
      });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!target || busy) return;
    if (target.recordRevision !== record.revision || target.id !== (submission ?? record.id)) {
      setError('Draft changed. Close this dialog and review the latest version.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const { authenticatedFetch } = await import('./auth');
      const result = await readApiResponse<{ deleted?: boolean }>(
        await authenticatedFetch(path, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            revision: target.recordRevision,
            ...(submission ? { submissionId: target.id, submissionRevision: target.revision } : {}),
          }),
        }),
        'Refresh to check whether the draft was removed.',
      );
      if (!result.deleted) throw new Error('Refresh to check whether the draft was removed.');
      setTarget(undefined);
      toast.success('Draft deleted.');
      window.dispatchEvent(new Event('own-skills-updated'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        title="Delete draft"
        aria-label={`Delete ${name} draft`}
        disabled={disabled || busy}
        onClick={() => void preview()}
      >
        <Trash2 size={15} aria-hidden="true" />
      </button>
      {target && (
        <target.Dialog
          title={`Delete ${kind} draft?`}
          busy={busy}
          onClose={() => setTarget(undefined)}
          message={error ? <p role="alert">{error}</p> : undefined}
          footer={
            <>
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={() => setTarget(undefined)}
              >
                Keep draft
              </button>
              <button
                type="button"
                className="admin-primary"
                disabled={busy || disabled}
                onClick={() => void remove()}
              >
                Delete draft
              </button>
            </>
          }
        >
          <p>
            <strong>{name}</strong>
          </p>
          <p>
            This permanently deletes the draft and removes its attachments from your profile. You
            cannot undo this action.
          </p>
        </target.Dialog>
      )}
    </>
  );
}
