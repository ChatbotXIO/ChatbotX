import { platformAiConcurrencyLimit } from "@chatbotx.io/database/partials"
import { cacheConnections } from "@chatbotx.io/redis"
import { logger } from "../logger"
import { aiPlatformCreditService, positiveCredits } from "./credit-service"
import { AiPlatformError } from "./types"

export const SLOT_TTL_MS = 60_000
const MAX_WAIT_MS = 5000

// Both sets share a cluster hash tag. Renew cannot resurrect a lost lease.
// A fresh holder (not the replayable callId) prevents stale releases.
const slotScript = `
if ARGV[1] == 'release' then
  redis.call('ZREM', KEYS[2], ARGV[2])
  return redis.call('ZREM', KEYS[1], ARGV[2])
end
local t = redis.call('TIME')
local now = tonumber(t[1])*1000 + math.floor(tonumber(t[2])/1000)
for _,key in ipairs(KEYS) do redis.call('ZREMRANGEBYSCORE',key,'-inf',now) end
local background = ARGV[4] == '1'
if ARGV[1] == 'renew' then
  if not redis.call('ZSCORE',KEYS[1],ARGV[2]) then return 0 end
elseif redis.call('ZCARD',KEYS[1]) >= tonumber(ARGV[3])
  or (background and redis.call('ZCARD',KEYS[2]) >= 2) then return 0 end
for i,key in ipairs(KEYS) do
  if i == 1 or background then
    redis.call('ZADD',key,now + tonumber(ARGV[5]),ARGV[2])
    redis.call('PEXPIRE',key,ARGV[5])
  end
end
return 1
`

export function ownerSlotLimit(remaining: string) {
  if (!positiveCredits(remaining)) {
    throw new AiPlatformError("creditsExhausted")
  }
  return platformAiConcurrencyLimit(remaining)
}

function waitForSlot(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

export async function acquireOwnerSlot(
  ownerId: string,
  background: boolean,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const deadline = Date.now() + MAX_WAIT_MS
  const timeout = new AbortController()
  const timer = setTimeout(
    () => timeout.abort(new AiPlatformError("platformBusy")),
    MAX_WAIT_MS,
  )
  const waiting = AbortSignal.any([signal, timeout.signal])
  const cancelled = Promise.withResolvers<never>()
  const onAbort = () => cancelled.reject(waiting.reason)
  waiting.addEventListener("abort", onAbort, { once: true })
  try {
    return await Promise.race([
      tryAcquire(ownerId, background, waiting, deadline),
      cancelled.promise,
    ])
  } finally {
    clearTimeout(timer)
    waiting.removeEventListener("abort", onAbort)
  }
}

async function tryAcquire(
  ownerId: string,
  background: boolean,
  signal: AbortSignal,
  deadline: number,
) {
  const credits = await aiPlatformCreditService.getCredits(ownerId)
  signal.throwIfAborted()
  const maxConcurrent = ownerSlotLimit(credits?.remaining ?? "0")
  const holder = crypto.randomUUID()
  const key = `platform-ai:{${ownerId}}`
  const client = await cacheConnections.useExisting()
  const update = async (action: "acquire" | "renew" | "release") =>
    (await client.eval(
      slotScript,
      2,
      key,
      `${key}:background`,
      action,
      holder,
      maxConcurrent,
      background ? "1" : "0",
      SLOT_TTL_MS,
    )) === 1
  const release = async () => {
    try {
      await update("release")
    } catch {
      logger.warn({ ownerId }, "AI Platform slot release failed")
    }
  }
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    if (await update("acquire")) {
      // Redis commands cannot be cancelled once queued. A late reply may
      // only release its own holder, never admit a request after the deadline.
      if (signal.aborted || Date.now() >= deadline) {
        await release()
        signal.throwIfAborted()
        throw new AiPlatformError("platformBusy")
      }
      return { release, renew: () => update("renew"), maxConcurrent }
    }
    await waitForSlot(
      Math.min(deadline - Date.now(), 100 + Math.random() * 150),
      signal,
    )
  }
  throw new AiPlatformError("platformBusy")
}
