import { randomUUID } from 'node:crypto';
import sql from 'mssql';
import { withRuntimeDatabase } from '../../shared/database.js';
import { AccessError } from '../../shared/errors.js';
import { currentRequestId } from '../../shared/request-timing.js';
import { errorType, logEvent } from '../../shared/logger.js';
import type { Provider } from './assistant.js';
import type { TokenUsage } from './usage.js';
export interface AiBudget {
  acquire(actor: string): Promise<() => Promise<void>>;
  reserveTokens?(actor: string, estimate: number): Promise<(actual: number) => Promise<void>>;
}
const defaults = { actor: 350_000, account: 5_000_000 };
let tokenizer: Promise<import('js-tiktoken/lite').Tiktoken> | undefined;
const exhausted = () =>
  new AccessError(429, 'Daily AI token budget reached. Try a shorter request or come back later.');

export async function completeWithinBudget(
  budget: AiBudget,
  actor: string,
  provider: Provider,
  messages: Parameters<Provider['complete']>[0],
  tools: Parameters<Provider['complete']>[1],
  signal: AbortSignal,
  options?: Parameters<Provider['complete']>[3] & { onDispatch?: () => void },
) {
  signal.throwIfAborted();
  const { onDispatch, ...generation } = options ?? { maxOutputTokens: 1800 };
  // Deployment aliases can hide the exact tokenizer. Reserve tokenized text plus
  // framing headroom, and settle against reported usage when available.
  const prompt = JSON.stringify({
    messages: messages.map(({ attachments, providerParts, ...message }) => message),
    tools,
    schema: options?.responseSchema,
  });
  tokenizer ??= Promise.all([import('js-tiktoken/lite'), import('js-tiktoken/ranks/o200k_base')])
    .then(([{ Tiktoken }, { default: encoding }]) => new Tiktoken(encoding))
    .catch(error => {
      tokenizer = undefined;
      throw error;
    });
  const encoder = await tokenizer;
  signal.throwIfAborted();
  const estimate =
    Math.ceil(encoder.encode(prompt, [], []).length * 1.2) +
    8 * messages.length +
    messages.reduce((total, message) => total + 32_000 * (message.attachments?.length ?? 0), 0) +
    (options?.maxOutputTokens ?? 1800);
  const quotaStart = performance.now();
  const settle = await budget.reserveTokens?.(actor, estimate);
  const quotaMs = performance.now() - quotaStart;
  const providerStart = performance.now();
  let actual: number | undefined;
  let observed = false;
  const observe = (usage: TokenUsage) => {
    const tokens =
      usage.totalTokens ??
      (usage.inputTokens !== null && usage.outputTokens !== null
        ? usage.inputTokens + usage.outputTokens
        : null);
    if (tokens !== null && Number.isSafeInteger(tokens) && tokens >= 0) actual = tokens;
  };
  try {
    if (signal.aborted) {
      actual = 0;
      signal.throwIfAborted();
    }
    try {
      onDispatch?.();
    } catch (error) {
      actual = 0;
      throw error;
    }
    const result = await provider.complete(messages, tools, signal, {
      ...generation,
      onUsage: usage => {
        observed = true;
        observe(usage);
        generation.onUsage?.(usage);
      },
    });
    if (result.usage) {
      observe(result.usage);
      if (!observed) generation.onUsage?.(result.usage);
    }
    return result;
  } finally {
    const providerMs = performance.now() - providerStart;
    const settlementStart = performance.now();
    await settle?.(actual ?? estimate);
    logEvent('info', 'ai.model_round', {
      requestId: currentRequestId(),
      quotaMs: Math.round(quotaMs),
      providerMs: Math.round(providerMs),
      settlementMs: Math.round(performance.now() - settlementStart),
      estimatedTokens: estimate,
      actualTokens: actual ?? null,
      aborted: signal.aborted,
    });
  }
}
// Local/test fallback only. Hosted runtime injects SqlAiBudget.
export class MemoryAiBudget implements AiBudget {
  private actors = new Map<
    string,
    { minute: number; count: number; lease?: string; expires: number }
  >();
  private day = -1;
  private count = 0;
  private tokenDay = -1;
  private tokens = { total: 0, actors: new Map<string, number>() };
  constructor(
    private now = Date.now,
    private tokenLimits = defaults,
  ) {}
  async reserveTokens(actor: string, estimate: number) {
    const day = Math.floor(this.now() / 86400000);
    if (day !== this.tokenDay) {
      this.tokenDay = day;
      this.tokens = { total: 0, actors: new Map() };
    }
    const ledger = this.tokens;
    const used = ledger.actors.get(actor) ?? 0;
    if (
      used + estimate > this.tokenLimits.actor ||
      ledger.total + estimate > this.tokenLimits.account
    )
      throw exhausted();
    ledger.total += estimate;
    ledger.actors.set(actor, used + estimate);
    let settled = false;
    return async (actual: number) => {
      if (settled) return;
      settled = true;
      const difference = actual - estimate;
      ledger.total += difference;
      ledger.actors.set(actor, (ledger.actors.get(actor) ?? 0) + difference);
    };
  }
  async acquire(actor: string) {
    const now = this.now(),
      minute = Math.floor(now / 60000),
      day = Math.floor(now / 86400000);
    if (day !== this.day) {
      this.day = day;
      this.count = 0;
    }
    for (const [id, entry] of this.actors)
      if (entry.expires <= now && entry.minute !== minute) this.actors.delete(id);
    const prior = this.actors.get(actor);
    if (prior?.lease && prior.expires > now)
      throw new AccessError(429, 'A reply is already being generated.');
    const count = prior?.minute === minute ? prior.count : 0;
    if (count >= 10 || this.count >= 500)
      throw new AccessError(429, 'AI request limit reached. Please try again later.');
    const lease = randomUUID();
    this.count++;
    this.actors.set(actor, { minute, count: count + 1, lease, expires: now + 120000 });
    return async () => {
      const entry = this.actors.get(actor);
      if (entry?.lease === lease) entry.lease = undefined;
    };
  }
}
export class SqlAiBudget implements AiBudget {
  private accountLimit: number | null;
  private templateLimits: string | undefined;
  constructor(
    private accountId: string,
    env: NodeJS.ProcessEnv = process.env,
  ) {
    const limit = (key: string, configured: unknown, max = 2_000_000_000) => {
      const value =
        typeof configured === 'string' && /^\d+$/.test(configured)
          ? Number(configured)
          : configured;
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max)
        throw Error(`Invalid ${key}: expected a positive whole token limit.`);
      return value;
    };
    const accountLimit = env.AI_ACCOUNT_DAILY_TOKEN_LIMIT?.trim();
    this.accountLimit = accountLimit
      ? limit('AI_ACCOUNT_DAILY_TOKEN_LIMIT', accountLimit, Number.MAX_SAFE_INTEGER)
      : null;
    const key = 'AI_TEMPLATE_DAILY_TOKEN_LIMITS';
    const templateConfig = env[key]?.trim();
    if (!templateConfig) {
      logEvent('warn', 'ai.budget.configuration_missing');
      return;
    }
    let configured: unknown;
    try {
      configured = JSON.parse(templateConfig);
    } catch {
      throw Error(`Invalid ${key}: expected a JSON object.`);
    }
    if (!configured || typeof configured !== 'object' || Array.isArray(configured))
      throw Error(`Invalid ${key}: expected a JSON object.`);
    const limits = new Map<string, number>();
    for (const [template, value] of Object.entries(configured)) {
      const normalized = template.toUpperCase();
      if (
        !/^(EMPLOYEE|BUSINESS_OPERATIONS|SYSTEM_ADMIN|[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})$/.test(
          normalized,
        ) ||
        limits.has(normalized)
      )
        throw Error(
          `Invalid ${key}: expected unique built-in template codes or custom template IDs.`,
        );
      limits.set(normalized, limit(key, value));
    }
    if (!limits.has('EMPLOYEE')) throw Error(`Invalid ${key}: EMPLOYEE limit is required.`);
    this.templateLimits = JSON.stringify(Object.fromEntries(limits));
  }
  get configured() {
    return this.templateLimits !== undefined;
  }
  async reserveTokens(actor: string, estimate: number) {
    const id = randomUUID();
    if (!this.templateLimits)
      throw new AccessError(503, 'AI template token limits are not configured.');
    const run = (operation: string, tokens: number) =>
      withRuntimeDatabase(pool =>
        pool
          .request()
          .input('account_id', sql.UniqueIdentifier, this.accountId)
          .input('actor_id', sql.UniqueIdentifier, actor)
          .input('reservation_id', sql.UniqueIdentifier, id)
          .input('operation', sql.VarChar(8), operation)
          .input('tokens', sql.BigInt, tokens)
          .input('account_limit', sql.BigInt, this.accountLimit)
          .input('template_limits', sql.NVarChar(sql.MAX), this.templateLimits)
          .execute('dbo.AiTokenBudget'),
      );
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await run('reserve', estimate);
        break;
      } catch (error) {
        const { number, message } = (error ?? {}) as { number?: number; message?: string };
        if (number === 51029) {
          if (message !== 'AI token budget busy.') throw exhausted();
          if (attempt === 0) continue;
        }
        if (number === 51003) throw new AccessError(403, 'Assistant access is not assigned.');
        throw new AccessError(503, 'AI capacity could not be checked. Please retry shortly.');
      }
    }
    return async (actual: number) => {
      try {
        await run('settle', actual);
      } catch (error) {
        // The estimate is already charged. A failed settlement cannot admit a new call for free.
        logEvent('warn', 'ai.budget.settlement_failed', {
          requestId: currentRequestId(),
          errorType: errorType(error),
        });
      }
    };
  }
  async acquire(actor: string) {
    const lease = randomUUID();
    const run = (operation: string) =>
      withRuntimeDatabase(pool =>
        pool
          .request()
          .input('account_id', sql.UniqueIdentifier, this.accountId)
          .input('actor_id', sql.UniqueIdentifier, actor)
          .input('lease_id', sql.UniqueIdentifier, lease)
          .input('operation', sql.VarChar(8), operation)
          .execute('dbo.AiRequestBudget'),
      );
    try {
      await run('acquire');
    } catch (error) {
      const number = (error as { number?: number }).number;
      if (number === 51029)
        throw new AccessError(
          429,
          'AI is busy or your request limit was reached. Please try again shortly.',
        );
      if (number === 51003) throw new AccessError(403, 'Assistant access is not assigned.');
      throw new AccessError(503, 'AI capacity could not be checked. Please retry shortly.');
    }
    return async () => {
      try {
        await run('release');
      } catch (error) {
        logEvent('warn', 'ai.budget.release_failed', {
          requestId: currentRequestId(),
          errorType: errorType(error),
        });
      }
    };
  }
}
