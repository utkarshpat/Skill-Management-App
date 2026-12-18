export interface PortfolioQuery {
  page: number;
  size: number;
  search: string;
  category: string;
  status: string;
  chip: string;
  rank: string;
  validity: string;
  group?: string;
  id?: string;
}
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
export interface ServerPortfolioPage {
  total: number;
  page: number;
  pageSize: number;
  summary: PortfolioSummary;
  query: PortfolioQuery;
  error?: string;
  onQuery: (query: PortfolioQuery) => void;
}
export const initialPortfolioQuery: PortfolioQuery = {
  page: 1,
  size: 10,
  search: '',
  category: '',
  status: '',
  chip: '',
  rank: '',
  validity: '',
};
export function portfolioStatus(value: string | null) {
  return value &&
    ['APPROVED', 'SUBMITTED', 'DRAFT', 'CHANGES_REQUESTED', 'REJECTED'].includes(value)
    ? value
    : '';
}
export function portfolioQueryString(query: PortfolioQuery) {
  const params = new URLSearchParams({ page: String(query.page), portfolio: '1' });
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  return params.toString();
}

export function validatePortfolioPage(
  value: { total: number; page: number; pageSize: number; portfolioSummary?: PortfolioSummary },
  records: readonly { id: string }[],
  query: PortfolioQuery,
) {
  const summary = value.portfolioSummary;
  if (!summary) return;
  const validCount = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (
    !validCount(value.total) ||
    value.pageSize !== query.size ||
    value.page !== Math.min(query.page, Math.max(1, Math.ceil(value.total / query.size))) ||
    !Array.isArray(records) ||
    records.length !==
      Math.min(query.size, Math.max(0, value.total - (value.page - 1) * query.size)) ||
    new Set(records.map(record => record.id)).size !== records.length ||
    ![
      summary.total,
      summary.approved,
      summary.pending,
      summary.drafts,
      summary.attention,
      summary.expired,
      summary.soon,
      summary.unlinked,
      summary.history,
    ].every(validCount) ||
    !Array.isArray(summary.categories) ||
    !Array.isArray(summary.levels)
  )
    throw new Error('Portfolio data changed or is incomplete. Please retry.');
}
