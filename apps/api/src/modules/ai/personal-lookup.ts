import type { SkillClaim } from '../skills/index.js';
import type { ToolRegistry } from './tool-registry.js';

const statuses: Record<SkillClaim['status'], string> = {
  DRAFT: 'Draft',
  SUBMITTED: 'Pending approval',
  CHANGES_REQUESTED: 'Changes requested',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
};

type LookupRequest = {
  tool: 'my_skill_status' | 'my_domain_experience';
  name: string;
  wholeName?: string;
};

const validName = (name: string) => /^[\p{L}\p{N}][\p{L}\p{N} .+#&()/'’,-]{0,99}$/u.test(name);

function skillNames(text: string, plural: boolean) {
  const tokens = [...text.matchAll(/"[^"\n]*"|“[^”\n]*”|,\s*(?:and\s+)?|\s+and\s+/gi)];
  const commas = tokens.filter(token => token[0].startsWith(','));
  const conjunctions = tokens.filter(token => /^\s+and\s+$/i.test(token[0]));
  if (plural && !commas.length && conjunctions.length > 1) return;
  const separators = plural ? (commas.length ? commas : conjunctions) : [];
  const names: string[] = [];
  let start = 0;
  for (const separator of separators) {
    names.push(text.slice(start, separator.index));
    start = separator.index + separator[0].length;
  }
  names.push(text.slice(start));
  return {
    names,
    wholeName: separators.length === 1 && !commas.length && validName(text) ? text : undefined,
  };
}

function lookupRequests(message: string) {
  const questions = message
    .trim()
    .split(/(?:\?\s*|\.\s+)(?:also,?\s+)?/i)
    .filter(Boolean);
  const requests: LookupRequest[] = [];
  for (const question of questions) {
    const domain = /^do i have (?:any )?approved (.+?) domain experience[.!]?$/i.exec(question);
    const skills =
      /^what (?:is|are) the (?:current )?(?:approval )?status(?:es)? of my (.+?) skill claims?[.!]?$/i.exec(
        question,
      ) ??
      /^(?:please )?(?:show|check) my (.+?) skill claim and its (?:current )?(?:approval )?status[.!]?$/i.exec(
        question,
      );
    if (!domain && !skills) return [];
    const tool = domain ? 'my_domain_experience' : 'my_skill_status';
    const selection = domain
      ? { names: [domain[1]], wholeName: undefined }
      : skillNames(skills![1], /\bskill claims\b/i.test(question));
    if (!selection) return [];
    const { names, wholeName } = selection;
    if (wholeName) requests.push({ tool, name: wholeName, wholeName });
    for (const value of names) {
      const name = value.trim().replace(/^["“]|["”]$/g, '');
      if (!validName(name)) return [];
      requests.push({ tool, name, wholeName });
    }
  }
  return requests.length <= 4 ? requests : [];
}

const markdownText = (value: string) => value.replace(/[\\`*_{}\[\]()<>#+.!|]/g, '\\$&');

export async function personalLookup(
  registry: ToolRegistry,
  actor: string,
  message: string,
  available: readonly { function: { name: string } }[],
  signal: AbortSignal,
) {
  const requests = lookupRequests(message);
  if (
    !requests.length ||
    requests.some(({ tool }) => !available.some(item => item.function.name === tool))
  )
    return;

  const results = await Promise.all(
    requests.map(async request => {
      const { tool, name, wholeName } = request;
      const { data, source } = await registry.execute(actor, tool, { search: name }, signal);
      const key = name.toLowerCase();
      if (tool === 'my_skill_status') {
        const { skills, hasMore } = data as {
          skills: { name: string; level: string; status: SkillClaim['status'] }[];
          hasMore: boolean;
        };
        const matches = skills.filter(skill => skill.name.toLowerCase() === key);
        const lines = matches.map(
          skill =>
            `${markdownText(skill.name)} · ${statuses[skill.status]} · Claimed level: ${markdownText(skill.level)}`,
        );
        if (hasMore) lines.push(`Open My skills to see all results for ${markdownText(name)}.`);
        if (!lines.length) lines.push(`No exact skill claim found for ${markdownText(name)}.`);
        return { lines, source, name, wholeName, matched: matches.length > 0 };
      }

      const { domains, hasMore } = data as {
        domains: { domain: string; rank: number; startOn: string; endOn?: string }[];
        hasMore: boolean;
      };
      const matching = domains.filter(entry => entry.domain.toLowerCase() === key);
      const lines = matching.map(
        entry =>
          `${markdownText(entry.domain)} · Approved · ${entry.startOn} to ${entry.endOn ?? 'present'}`,
      );
      if (hasMore)
        lines.push(`Open your profile to see all approved results for ${markdownText(name)}.`);
      if (!lines.length)
        lines.push(`No approved domain experience found for ${markdownText(name)}.`);
      return { lines, source, name, wholeName, matched: matching.length > 0 };
    }),
  );

  const matchedWholeNames = new Set(
    results
      .filter(result => result.name === result.wholeName && result.matched)
      .map(result => result.name),
  );
  const matchedSplitNames = new Set(
    results
      .filter(result => result.wholeName && result.name !== result.wholeName && result.matched)
      .map(result => result.wholeName),
  );
  const selected = results.filter(
    ({ name, wholeName }) =>
      !wholeName ||
      (name === wholeName) ===
        (matchedWholeNames.has(wholeName) || !matchedSplitNames.has(wholeName)),
  );
  return {
    reply: selected
      .flatMap(result => result.lines)
      .map(line => `- ${line}`)
      .join('\n'),
    sources: [...new Map(selected.map(({ source }) => [source.label, source])).values()],
    mode: 'read-only' as const,
    artifact: undefined,
  };
}
