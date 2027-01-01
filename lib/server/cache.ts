import 'server-only';

import { fixedWindowCount, fixedWindowReset } from '@/lib/server/fixed-window-result.mjs';
import { idempotencyClaimDeleteScript, idempotencyClaimSetScript } from '@/lib/server/idempotency-redis.mjs';
import { getCircuitBreaker } from '@/lib/http/circuit-breaker.mjs';
import { recordCacheRead } from '@/lib/observability/telemetry.mjs';
import { createCircuitProtectedFetch } from '@/lib/server/circuit-protected-fetch.mjs';

const redisCircuit = getCircuitBreaker('upstash-redis', { failureThreshold: 5, cooldownMs: 10_000 });

const redisFetch = createCircuitProtectedFetch(redisCircuit);

type CacheEntry = { value: unknown; expiresAt: number };
type CounterEntry = { count: number; expiresAt: number };

const memCache = globalThis.__jtMemCache ?? new Map<string, CacheEntry>();
const memCounters = globalThis.__jtMemCounters ?? new Map<string, CounterEntry>();

declare global {
  var __jtMemCache: Map<string, CacheEntry> | undefined;
  var __jtMemCounters: Map<string, CounterEntry> | undefined;
}

if (!globalThis.__jtMemCache) globalThis.__jtMemCache = memCache;
if (!globalThis.__jtMemCounters) globalThis.__jtMemCounters = memCounters;

function redisConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

export function getCacheDriver(): 'redis' | 'memory' {
  return redisConfig() ? 'redis' : 'memory';
}

export async function getCacheHealth(): Promise<'connected' | 'unavailable' | 'memory'> {
  if (!redisConfig()) return 'memory';
  const response = await redisCommand<string>(['PING']);
  return response === 'PONG' ? 'connected' : 'unavailable';
}

type RedisCommand = (string | number)[];

/** Sends to the Upstash REST address and returns its answer. Throws when it cannot be reached or refuses. */
async function redisRequest<T>(body: RedisCommand | RedisCommand[], { path = '', timeoutMs = 1500, send = redisFetch } = {}): Promise<T> {
  const cfg = redisConfig();
  if (!cfg) throw new Error('Shared Redis is not configured');
  const response = await send(`${cfg.url}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });
  return (await response.json()) as T;
}

/** One command. Throws on failure, so the caller never mistakes an outage for an empty answer. */
async function redisStrict<T>(command: RedisCommand): Promise<T | null> {
  return (await redisRequest<{ result?: T | null }>(command)).result ?? null;
}

async function redisCommand<T = unknown>(command: RedisCommand): Promise<T | null> {
  if (!redisConfig()) return null;
  try { return await redisStrict<T>(command); } catch { return null; }
}

async function redisPipeline<T = unknown[]>(commands: RedisCommand[]): Promise<T | null> {
  if (!redisConfig()) return null;
  try { return await redisRequest<T>(commands, { path: '/pipeline' }); } catch { return null; }
}

const metricsFetch = createCircuitProtectedFetch(getCircuitBreaker('upstash-redis-metrics', { failureThreshold: 3, cooldownMs: 60_000 }));

/** Several commands for the site's own figures. Their failures stop only further figures, never the rate limits. */
export async function metricsRedis(commands: RedisCommand[]): Promise<unknown[]> {
  const answers = await redisRequest<{ result?: unknown }[]>(commands, { path: '/pipeline', timeoutMs: 2000, send: metricsFetch });
  return answers.map(answer => answer.result);
}

function pruneMemoryCache(now = Date.now()) {
  if (memCache.size <= 2_000) return;
  for (const [key, entry] of memCache.entries()) {
    if (entry.expiresAt <= now) memCache.delete(key);
  }
}

/** Reads a JSON value from Redis (when configured) with in-memory fallback. */
export async function cacheGetJson<T>(key: string): Promise<T | null> {
  const value = await readCache<T>(key);
  recordCacheRead(value !== null);
  return value;
}

async function readCache<T>(key: string): Promise<T | null> {
  const now = Date.now();
  if (redisConfig()) {
    const raw = await redisCommand<string | null>(['GET', key]);
    if (typeof raw === 'string') {
      try { return JSON.parse(raw) as T; } catch { return null; }
    }
  }
  const hit = memCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= now) {
    memCache.delete(key);
    return null;
  }
  return hit.value as T;
}

/** Stores a JSON value in Redis (TTL seconds) and local memory fallback. */
export async function cacheSetJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  const safeTtl = Math.max(1, Math.floor(ttlSeconds));
  const now = Date.now();
  pruneMemoryCache(now);
  memCache.set(key, { value, expiresAt: now + safeTtl * 1000 });
  if (redisConfig()) await redisCommand(['SET', key, JSON.stringify(value), 'EX', safeTtl]);
}

/** Reads a JSON value only from the configured shared Redis store. */
export async function cacheGetJsonStrict<T>(key: string): Promise<T | null> {
  const result = await redisStrict<string>(['GET', key]);
  if (result === null) return null;
  try { return JSON.parse(result) as T; } catch { throw new Error('Invalid distributed cache value'); }
}

/**
 * Atomically claims a cache key. Redis uses SET NX across instances; the memory
 * implementation is synchronous within one isolate and is only a single-instance fallback.
 */
export async function cacheSetJsonIfAbsent(key: string, value: unknown, ttlSeconds: number): Promise<boolean> {
  const safeTtl = Math.max(1, Math.floor(ttlSeconds));
  if (redisConfig()) return (await redisStrict(['SET', key, JSON.stringify(value), 'EX', safeTtl, 'NX'])) === 'OK';
  const now = Date.now();
  const existing = memCache.get(key);
  if (existing && existing.expiresAt > now) return false;
  pruneMemoryCache(now);
  memCache.set(key, { value, expiresAt: now + safeTtl * 1000 });
  return true;
}

/** Deletes a key from Redis and local memory fallback. */
export async function cacheDelete(key: string): Promise<void> {
  memCache.delete(key);
  if (redisConfig()) await redisCommand(['DEL', key]);
}

/** Increments a distributed fixed-window counter; returns the count and how long the window still runs. */
export async function hitWindow(key: string, windowMs: number): Promise<{ count: number; resetMs: number }> {
  const safeMs = Math.max(1000, Math.floor(windowMs));
  if (redisConfig()) {
    const results = await redisPipeline<Array<{ result?: number }>>([
      ['INCR', key],
      ['PEXPIRE', key, safeMs, 'NX'],
      ['PTTL', key],
    ]);
    const count = fixedWindowCount(results);
    if (count !== null) return { count, resetMs: fixedWindowReset(results, safeMs) };
    throw new Error('Distributed rate limiter unavailable');
  }

  const now = Date.now();
  if (process.env.VERCEL_ENV === 'production') throw new Error('Shared rate limiter required');
  if (memCounters.size > 5_000) {
    for (const [key, value] of memCounters.entries()) if (value.expiresAt <= now) memCounters.delete(key);
  }
  const current = memCounters.get(key);
  if (!current || current.expiresAt <= now) {
    memCounters.set(key, { count: 1, expiresAt: now + safeMs });
    return { count: 1, resetMs: safeMs };
  }
  current.count += 1;
  return { count: current.count, resetMs: current.expiresAt - now };
}

/** Atomically replace a pending claim only while its owner token still matches. */
export async function cacheSetJsonIfTokenStrict(key: string, token: string, value: unknown, ttlSeconds: number): Promise<boolean> {
  return (await redisStrict(['EVAL', idempotencyClaimSetScript, '1', key, token, JSON.stringify(value), String(Math.max(1, Math.floor(ttlSeconds)))])) === 'OK';
}

/** Atomically delete a pending claim only while its owner token still matches. */
export async function cacheDeleteIfTokenStrict(key: string, token: string): Promise<boolean> {
  return (await redisStrict(['EVAL', idempotencyClaimDeleteScript, '1', key, token])) === 1;
}
