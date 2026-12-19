import { Sparkles } from 'lucide-react';
import { useState } from 'react';

export function AskCatalogueGenie({
  kind,
  search,
}: {
  kind: 'skill' | 'certificate';
  search: string;
}) {
  const [failedSearch, setFailedSearch] = useState<string>();
  if (!search.trim()) return null;
  return (
    <>
      <button
        type="button"
        className="secondary-button"
        onClick={() => {
          const name = search.trim().replace(/\s+/g, ' ').slice(0, 100);
          const prompt = `Check the published ${kind} catalogue for this name and guide me if it is missing: ${name}`;
          const accepted = !window.dispatchEvent(
            new CustomEvent('assistant-context-request', { cancelable: true, detail: { prompt } }),
          );
          setFailedSearch(accepted ? undefined : search);
        }}
      >
        <Sparkles size={16} aria-hidden="true" /> Find matches with Skill Genie
      </button>
      {failedSearch === search && (
        <p role="alert">Skill Genie is unavailable or busy. Try again in a moment.</p>
      )}
    </>
  );
}
