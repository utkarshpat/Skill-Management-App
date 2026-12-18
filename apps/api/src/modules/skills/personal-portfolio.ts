import { AccessError } from '../../shared/errors.js';
import { claimCategory, claimPage, claimResultSize, claimSearch } from './claims.js';

export interface PortfolioSummary {
  total: number;
  approved: number;
  pending: number;
  drafts: number;
  attention: number;
  expired: number;
  soon: number;
  unlinked: number;
  history: number;
  categories: { name: string; count: number }[];
  levels: { rank: number }[];
}
export function readPortfolioSummary(json: string): PortfolioSummary {
  const summary = JSON.parse(json) as PortfolioSummary;
  // SQL Server omits empty nested FOR JSON PATH results.
  return { ...summary, categories: summary.categories ?? [], levels: summary.levels ?? [] };
}
export interface PersonalPortfolioQuery {
  page: number;
  size: number;
  search: string;
  category: string;
  status: string;
  chip: string;
  rank?: number;
  validity: string;
  group: string;
  id?: string;
}
export function personalPortfolioQuery(input: Record<string, unknown>): PersonalPortfolioQuery {
  const choose = (value: unknown, choices: string[]) => {
    if (value === undefined) return '';
    if (typeof value !== 'string' || !choices.includes(value))
      throw new AccessError(400, 'Invalid portfolio filter.');
    return value;
  };
  if (
    Object.keys(input).some(
      key =>
        ![
          'view',
          'portfolio',
          'page',
          'size',
          'search',
          'category',
          'status',
          'chip',
          'rank',
          'validity',
          'group',
          'id',
        ].includes(key),
    )
  )
    throw new AccessError(400, 'Invalid portfolio filter.');
  const rank = input.rank === undefined || input.rank === '' ? undefined : Number(input.rank);
  if (
    rank !== undefined &&
    (typeof input.rank !== 'string' || !Number.isInteger(rank) || rank < 1 || rank > 8)
  )
    throw new AccessError(400, 'Invalid proficiency filter.');
  const id = input.id;
  if (
    id !== undefined &&
    (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
  )
    throw new AccessError(400, 'Invalid claim ID.');
  return {
    page: claimPage(input.page),
    size: claimResultSize(input.size),
    search: claimSearch(input.search),
    category: claimCategory(input.category),
    status: choose(input.status, [
      '',
      'APPROVED',
      'SUBMITTED',
      'DRAFT',
      'CHANGES_REQUESTED',
      'REJECTED',
    ]),
    chip: choose(input.chip, ['', 'action', 'attention', 'approved']),
    rank,
    validity: choose(input.validity, ['', 'Current', 'Expired', 'Expires soon', 'No expiry']),
    group: choose(input.group, ['', 'history', 'renewals', 'unlinked']),
    ...(typeof id === 'string' ? { id: id.toLowerCase() } : {}),
  };
}
