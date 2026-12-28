import { useEffect, useRef, useState } from 'react';
import { FormDialog } from '../FormDialog';
import { authenticatedFetch } from '../auth';
import { requestRead, type RequestOptions } from '../request-model';
import { toast } from '../toast';

export function NewSkillRequest({
  name,
  skillType,
  onClose,
  onSent,
}: {
  name: string;
  skillType: 'TECHNICAL' | 'FUNCTIONAL';
  onClose: () => void;
  onSent: () => void;
}) {
  const [manager, setManager] = useState<RequestOptions['recipients'][number]>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState(
    `Please request a catalogue entry for the ${skillType.toLowerCase()} skill “${name}” so I can submit a claim.`,
  );
  const [id] = useState(() => crypto.randomUUID());
  const sending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    authenticatedFetch('/api/workflows/options?category=SKILL', { signal: controller.signal })
      .then(requestRead<RequestOptions>)
      .then(options => {
        if (controller.signal.aborted) return;
        const allowed =
          options.canRequest &&
          options.categories.some(topic => topic.code === 'SKILL' && topic.kind === 'REQUEST');
        const recipient = options.recipients.find(
          item => item.reportingManager && item.kind === 'REQUEST',
        );
        if (allowed && recipient) setManager(recipient);
        else setError('Your manager is unavailable for skill requests in this workspace.');
      })
      .catch(e => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  async function submit() {
    if (!manager || sending.current || !message.trim()) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      await requestRead(
        await authenticatedFetch('/api/workflows', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id,
            action: 'CREATE',
            category: 'SKILL',
            kind: 'REQUEST',
            priority: 'NORMAL',
            recipientId: manager.id,
            title: 'New skill: ' + name,
            description: message.trim(),
          }),
        }),
      );
      window.dispatchEvent(new Event('requests-updated'));
      window.dispatchEvent(new Event('notifications-updated'));
      toast.success('Skill request sent to your manager.');
      onSent();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      sending.current = false;
    }
  }

  return (
    <FormDialog
      title="Request a new skill"
      className="cap-new-skill-request"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          {manager && (
            <button
              type="button"
              className="admin-primary"
              disabled={busy || !message.trim()}
              onClick={() => void submit()}
            >
              {busy ? 'Sending…' : 'Send to my manager'}
            </button>
          )}
        </>
      }
    >
      <strong>{name}</strong>
      {manager && <p>To {manager.name} · Your manager</p>}
      <p>You can claim this skill once it is published in the catalogue.</p>
      {loading && <p role="status">Checking request access…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !manager && <p>Copy the message below and send it to your manager directly.</p>}
      <label>
        Message for your manager
        <textarea
          rows={4}
          maxLength={2000}
          value={message}
          onChange={e => setMessage(e.target.value)}
        />
      </label>
    </FormDialog>
  );
}
