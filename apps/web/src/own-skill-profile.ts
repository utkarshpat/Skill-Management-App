import type { Claim } from './MySkills';
import { readApiResponse } from './api-response';
import {
  portfolioQueryString,
  validatePortfolioPage,
  type PortfolioQuery,
  type PortfolioSummary,
} from './portfolio-page';

export interface OwnSkillProfile {
  claims: Claim[];
  total: number;
  page: number;
  pageSize: number;
  canClaim: boolean;
  portfolioSummary?: PortfolioSummary;
}
type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export async function fetchOwnSkillPage(
  fetcher: Fetcher,
  signal: AbortSignal,
  query: PortfolioQuery,
) {
  const value = await readApiResponse<OwnSkillProfile>(
    await fetcher('/api/my-skills?' + portfolioQueryString(query), { signal }),
    'Could not refresh your skill profile. Please retry.',
  );
  validatePortfolioPage(value, value.claims, query);
  if (!value.portfolioSummary && value.total > value.claims.length)
    return fetchOwnSkillProfile(fetcher, signal);
  return value;
}

export function notifySkillSubmitted() {
  window.dispatchEvent(new Event('notifications-updated'));
}
export class LatestProfileRequest {
  private controller?: AbortController;
  start() {
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    return controller;
  }
  current(controller: AbortController) {
    return this.controller === controller && !controller.signal.aborted;
  }
  abort() {
    this.controller?.abort();
  }
}
export async function fetchOwnSkillProfile(
  fetcher: Fetcher,
  signal: AbortSignal,
): Promise<OwnSkillProfile> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readOwnSkillProfile(fetcher, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (attempt >= 1 || !(error instanceof SkillProfileChanged)) throw error;
    }
  }
}
class SkillProfileChanged extends Error {
  constructor() {
    super('Your skill profile changed while loading. Please refresh and retry.');
  }
}
async function readOwnSkillProfile(
  fetcher: Fetcher,
  signal: AbortSignal,
): Promise<OwnSkillProfile> {
  const read = async (page: number) => {
    const value = await readApiResponse<OwnSkillProfile>(
      await fetcher('/api/my-skills?page=' + page, { signal }),
      'Could not refresh your skill profile. Please retry.',
    );
    if (
      !Array.isArray(value.claims) ||
      typeof value.canClaim !== 'boolean' ||
      value.page !== page ||
      !Number.isSafeInteger(value.total) ||
      value.total < 0 ||
      !Number.isSafeInteger(value.pageSize) ||
      value.pageSize < 1 ||
      Math.ceil(value.total / value.pageSize) > 100000
    )
      throw new Error('Your skill profile returned invalid pagination. Please retry.');
    return value;
  };
  const value = await read(1);
  const claims: Claim[] = [];
  const ids = new Set<string>();
  const append = (page: OwnSkillProfile) => {
    if (
      page.total !== value.total ||
      page.pageSize !== value.pageSize ||
      page.canClaim !== value.canClaim ||
      page.claims.length !==
        Math.min(value.pageSize, value.total - (page.page - 1) * value.pageSize)
    )
      throw new SkillProfileChanged();
    for (const claim of page.claims) {
      if (ids.has(claim.id)) throw new SkillProfileChanged();
      ids.add(claim.id);
      claims.push(claim);
    }
  };
  append(value);
  for (let next = 2; next <= Math.ceil(value.total / value.pageSize); next += 4) {
    signal.throwIfAborted();
    const pages = await Promise.all(
      Array.from(
        { length: Math.min(4, Math.ceil(value.total / value.pageSize) - next + 1) },
        (_, index) => read(next + index),
      ),
    );
    for (const page of pages) append(page);
  }
  signal.throwIfAborted();
  return { ...value, claims };
}
