// Every script takes its time from Redis `TIME`, never from a worker clock,
// so booking, admission, pausing and recovery agree however far the workers
// drift. The keys of an inbox share one cluster hash tag
// (`inbox-send:{id}:...`), so a script touches one slot. Every key is written
// with a TTL. All scripts that read the cap load it through the same Lua
// fragment (`loadCurrentState`), so cap, pause and recovery have one source.

/**
 * Shared Lua: loads the cap state and applies the read-time recovery.
 * Recovery starts once `quietMs` passed since the last bad signal, then adds
 * `step` per `interval` (the fresh-header row when a header arrived inside the
 * quiet window, else the slow row). `rampAt` marks the last applied step, so a
 * step is never counted twice. The cap never exceeds `initialCap`.
 */
const LOAD_STATE_LUA = `
local function loadState(capKey, nowMs, initialCap, quietMs, freshInterval, freshStep, staleInterval, staleStep)
  local fields = redis.call('HMGET', capKey, 'cap', 'pausedUntil', 'lastCutAt', 'lastBadAt', 'lastHeaderAt', 'rampAt')
  local state = {
    cap = math.min(tonumber(fields[1]) or initialCap, initialCap),
    pausedUntil = tonumber(fields[2]) or 0,
    lastCutAt = tonumber(fields[3]) or 0,
    lastBadAt = tonumber(fields[4]) or 0,
    lastHeaderAt = tonumber(fields[5]) or 0,
    rampAt = tonumber(fields[6]) or 0,
    raised = false,
  }
  if state.cap >= initialCap then return state end
  local base = state.lastBadAt + quietMs
  if nowMs < base then return state end
  local interval = staleInterval
  local step = staleStep
  if state.lastHeaderAt >= nowMs - quietMs then
    interval = freshInterval
    step = freshStep
  end
  local steps
  local newRampAt
  if state.rampAt < base then
    steps = math.floor((nowMs - base) / interval) + 1
    newRampAt = base + (steps - 1) * interval
  else
    steps = math.floor((nowMs - state.rampAt) / interval)
    newRampAt = state.rampAt + steps * interval
  end
  if steps > 0 then
    state.cap = math.min(initialCap, state.cap + steps * step)
    state.rampAt = newRampAt
    state.raised = true
  end
  return state
end

local function refreshTtl(capKey, nowMs, pausedUntil, stateTtlMs)
  redis.call('PEXPIRE', capKey, math.max(stateTtlMs, pausedUntil - nowMs + 1000))
end

local function loadCurrentState(capKey, nowMs, initialCap, quietMs, freshInterval, freshStep, staleInterval, staleStep, stateTtlMs)
  local state = loadState(capKey, nowMs, initialCap, quietMs, freshInterval, freshStep, staleInterval, staleStep)
  if state.raised then
    redis.call('HSET', capKey, 'cap', state.cap, 'rampAt', state.rampAt)
    refreshTtl(capKey, nowMs, state.pausedUntil, stateTtlMs)
  end
  return state
end
`

const NOW_LUA = `
local t = redis.call('TIME')
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
`

/**
 * Keeps the in-flight ledger alive for idleMs past its furthest deadline (or
 * past now, when every deadline is due): its members must outlive an outage
 * and the gaps between the broadcasts that check them. An emptied ZSET is
 * already gone, so nothing lingers.
 */
const LEDGER_TTL_LUA = `
local function refreshLedgerTtl(key, nowMs, idleMs)
  local latest = redis.call('ZREVRANGE', key, 0, 0, 'WITHSCORES')
  if latest[2] then
    redis.call('PEXPIRE', key, math.max(tonumber(latest[2]), nowMs) - nowMs + idleMs)
  end
end
`

/**
 * KEYS: seconds, demand, cap.
 * ARGV: sourceId, demandPerMinute (0 removes the source), ratePerMinute,
 *       windowMs, horizonMs, demandTtlMs, maxSources, initialCap, quietMs,
 *       freshInterval, freshStep, staleInterval, staleStep, stateTtlMs,
 *       totalCount (all recipients of the tick, 0 removes the demand), offset
 *       (how many of them earlier calls of this tick already placed), then one
 *       weight per recipient of THIS call.
 * A tick is booked in calls of a few hundred recipients so one call never holds
 * Redis for long: every call derives the grant and the spacing from totalCount
 * and numbers its recipients from offset, so the chunks continue each other's
 * spacing instead of piling into the same early seconds.
 * Returns { paused, delayMs... } with one delay per booked recipient of this
 * call, a prefix of its recipients in order. Paused or no room: no delays.
 */
export const BOOK_SENDS_SCRIPT = `${LOAD_STATE_LUA}
${NOW_LUA}
local sourceId = ARGV[1]
local demandPerMinute = tonumber(ARGV[2])
local ratePerMinute = tonumber(ARGV[3])
local windowMs = tonumber(ARGV[4])
local horizonMs = tonumber(ARGV[5])
local demandTtlMs = tonumber(ARGV[6])
local maxSources = tonumber(ARGV[7])
local initialCap = tonumber(ARGV[8])

local state = loadCurrentState(KEYS[3], nowMs, initialCap, tonumber(ARGV[9]), tonumber(ARGV[10]), tonumber(ARGV[11]), tonumber(ARGV[12]), tonumber(ARGV[13]), tonumber(ARGV[14]))
local recipientCount = tonumber(ARGV[15])
local offset = tonumber(ARGV[16])
local chunkCount = #ARGV - 16
local isPaused = state.pausedUntil > nowMs
if recipientCount == 0 then
  redis.call('HDEL', KEYS[2], sourceId)
  return { isPaused and 1 or 0 }
end
if isPaused then return { 1 } end

local totalDemand = 0
local otherSources = 0
local demandEntries = redis.call('HGETALL', KEYS[2])
for i = 1, #demandEntries, 2 do
  local demand, expiresAt = string.match(demandEntries[i + 1], '^(%d+):(%d+)$')
  if (not expiresAt) or tonumber(expiresAt) <= nowMs then
    redis.call('HDEL', KEYS[2], demandEntries[i])
  elseif demandEntries[i] ~= sourceId then
    totalDemand = totalDemand + tonumber(demand)
    otherSources = otherSources + 1
  end
end
if otherSources >= maxSources then return { 0 } end
totalDemand = totalDemand + demandPerMinute
redis.call('HSET', KEYS[2], sourceId, demandPerMinute .. ':' .. (nowMs + demandTtlMs))
redis.call('PEXPIRE', KEYS[2], demandTtlMs)

local cap = state.cap
local share = math.min(1, cap * 60 / totalDemand)
local granted = math.min(recipientCount, math.max(1, math.floor(recipientCount * share + 1e-9)))
local paceCount = math.max(granted, math.floor(ratePerMinute * share + 1e-9), 1)
local spacingMs = windowMs / paceCount

local currentSecond = math.floor(nowMs / 1000)
-- The part of the current second that has already passed cannot be booked: a
-- slot there would be sent at once, so the first booking starts next second.
local firstSecond = currentSecond + 1
local lastSecond = math.floor((nowMs + horizonMs) / 1000)
local used = {}
local staleSeconds = {}
local secondEntries = redis.call('HGETALL', KEYS[1])
for i = 1, #secondEntries, 2 do
  local second = tonumber(secondEntries[i])
  if second < currentSecond then
    staleSeconds[#staleSeconds + 1] = secondEntries[i]
  else
    used[second] = tonumber(secondEntries[i + 1])
  end
end

-- Hot loop: up to 1000 recipients, so no per-recipient allocation, string work
-- or global lookups; the delay is arithmetic only.
local floor, min, max = math.floor, math.min, math.max
local result = { 0 }
local booked = 0
local added = {}
for index = offset + 1, min(granted, offset + chunkCount) do
  local weight = min(max(tonumber(ARGV[16 + index - offset]), 1), cap)
  local second = floor((nowMs + floor((index - 1) * spacingMs)) / 1000)
  if second < firstSecond then second = firstSecond end
  local before = used[second] or 0
  while before + weight > cap do
    second = second + 1
    if second > lastSecond then break end
    before = used[second] or 0
  end
  if second > lastSecond then break end
  booked = booked + 1
  result[booked + 1] = max(0, second * 1000 + floor(before * 1000 / cap) - nowMs)
  used[second] = before + weight
  added[second] = (added[second] or 0) + weight
end

if #staleSeconds > 0 then redis.call('HDEL', KEYS[1], unpack(staleSeconds)) end
for second, weight in pairs(added) do
  redis.call('HINCRBY', KEYS[1], second, weight)
end
if next(added) ~= nil then redis.call('PEXPIRE', KEYS[1], horizonMs * 2) end
return result
`

/**
 * KEYS: cap.
 * ARGV: initialCap, isBad (1/0), hasHeader (1/0), capFactor, pauseMs, minCap,
 *       cutCooldownMs, quietMs, freshInterval, freshStep, staleInterval,
 *       staleStep, stateTtlMs.
 * A bad signal moves `lastBadAt` to the latest time, only ever lengthens the
 * pause, and cuts the cap at most once per cooldown. A good signal only
 * records that headers still arrive: it never resets `lastBadAt`.
 */
export const RECORD_FEEDBACK_SCRIPT = `${LOAD_STATE_LUA}
${NOW_LUA}
local initialCap = tonumber(ARGV[1])
local isBad = ARGV[2] == '1'
local hasHeader = ARGV[3] == '1'
local capFactor = tonumber(ARGV[4])
local pauseMs = tonumber(ARGV[5])
local minCap = tonumber(ARGV[6])
local cutCooldownMs = tonumber(ARGV[7])
local stateTtlMs = tonumber(ARGV[13])

local state = loadState(KEYS[1], nowMs, initialCap, tonumber(ARGV[8]), tonumber(ARGV[9]), tonumber(ARGV[10]), tonumber(ARGV[11]), tonumber(ARGV[12]))
if (not isBad) and (not state.raised) and state.cap >= initialCap then return state.cap end
local write = { 'rampAt', state.rampAt }
if state.raised then write[#write + 1] = 'cap'; write[#write + 1] = state.cap end

if isBad then
  state.lastBadAt = math.max(state.lastBadAt, nowMs)
  write[#write + 1] = 'lastBadAt'; write[#write + 1] = state.lastBadAt
  if pauseMs > 0 then
    state.pausedUntil = math.max(state.pausedUntil, nowMs + pauseMs)
    write[#write + 1] = 'pausedUntil'; write[#write + 1] = state.pausedUntil
  end
  if nowMs - state.lastCutAt >= cutCooldownMs then
    state.cap = math.max(minCap, math.floor(state.cap * capFactor + 1e-9))
    write[#write + 1] = 'cap'; write[#write + 1] = state.cap
    write[#write + 1] = 'lastCutAt'; write[#write + 1] = nowMs
  end
end
if hasHeader then
  write[#write + 1] = 'lastHeaderAt'; write[#write + 1] = nowMs
end

redis.call('HSET', KEYS[1], unpack(write))
refreshTtl(KEYS[1], nowMs, state.pausedUntil, stateTtlMs)
return state.cap
`

/**
 * Send-time gate for one broadcast job: admits it now, or defers it with a
 * wakeup time. Two calendars share the one cap state with BOOK_SENDS_SCRIPT
 * (cap, pause and recovery come from the same `loadCurrentState`):
 *  - reservations: gives a denied job a wakeup slot, never more than the
 *    horizon ahead. A held slot only schedules the wakeup, it admits nothing.
 *  - admission (GCRA): every job that starts advances it. A job is admitted
 *    only when this says it may go now (within the burst) at the CURRENT cap,
 *    so a late wake keeps its place but never bypasses the cap.
 *
 * KEYS: cap, reservations, admission.
 * ARGV: initialCap, quietMs, freshInterval, freshStep, staleInterval,
 *       staleStep, stateTtlMs, weight, burst, heldSlotAt (0 for none),
 *       earlyToleranceMs, horizonMs, calendarTtlMs
 *       (how long a calendar outlives its tail).
 * Returns { reason, retryInMs, slotAt }. `reason` is admitted, early (woke
 * before the held slot: same slot), reserved (a new slot), busy (on time but
 * the admission is not free: wake again), paused (slot cleared) or
 * horizonFull (no slot kept). `retryInMs` is a duration measured by Redis
 * TIME; `slotAt` is an absolute Redis time, 0 when no slot is kept.
 */
export const ADMIT_SEND_SCRIPT = `${LOAD_STATE_LUA}
${NOW_LUA}
local initialCap = tonumber(ARGV[1])
local state = loadCurrentState(KEYS[1], nowMs, initialCap, tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4]), tonumber(ARGV[5]), tonumber(ARGV[6]), tonumber(ARGV[7]))
local weight = tonumber(ARGV[8])
local burst = math.max(tonumber(ARGV[9]), weight)
local heldSlotAt = tonumber(ARGV[10])
local earlyToleranceMs = tonumber(ARGV[11])
local horizonMs = tonumber(ARGV[12])
local calendarTtlMs = tonumber(ARGV[13])
local intervalMs = 1000 / state.cap
-- A slot further ahead than a reservation can ever be is not ours: treat it as none.
local hasHeldSlot = heldSlotAt > 0 and heldSlotAt - nowMs <= horizonMs + burst * intervalMs

if state.pausedUntil > nowMs then
  return { 'paused', state.pausedUntil - nowMs, 0 }
end
if hasHeldSlot and nowMs < heldSlotAt - earlyToleranceMs then
  return { 'early', heldSlotAt - nowMs, heldSlotAt }
end

-- Returns a verdict when the job must wait for a calendar slot, nil when the calendar has room now.
local function reserveSlot()
  local tat = math.max(tonumber(redis.call('GET', KEYS[2])) or nowMs, nowMs)
  local newTat = tat + weight * intervalMs
  local waitMs = newTat - nowMs - burst * intervalMs
  if waitMs > horizonMs then return { 'horizonFull', horizonMs, 0 } end
  redis.call('SET', KEYS[2], tostring(newTat), 'PX', math.ceil(newTat - nowMs) + calendarTtlMs)
  if waitMs > 0.001 then
    local retryInMs = math.ceil(waitMs)
    return { 'reserved', retryInMs, nowMs + retryInMs }
  end
  return nil
end

if not hasHeldSlot then
  local verdict = reserveSlot()
  if verdict then return verdict end
end

local admissionTat = math.max(tonumber(redis.call('GET', KEYS[3])) or nowMs, nowMs)
local newAdmissionTat = admissionTat + weight * intervalMs
local aheadMs = newAdmissionTat - nowMs
if aheadMs <= burst * intervalMs + 0.001 then
  redis.call('SET', KEYS[3], tostring(newAdmissionTat), 'PX', math.ceil(newAdmissionTat - nowMs) + calendarTtlMs)
  return { 'admitted', 0, 0 }
end

if hasHeldSlot then
  -- On time or late, but the admission is not free (a cap cut, a pause just ended): take a fresh slot under the current policy.
  local verdict = reserveSlot()
  if verdict then return verdict end
end
local retryInMs = math.ceil(aheadMs - burst * intervalMs)
return { 'busy', retryInMs, nowMs + retryInMs }
`

/**
 * KEYS: cap, in-flight ledger, demand (the booking script's per-source hash).
 * ARGV: initialCap, quietMs, freshInterval, freshStep, staleInterval,
 *       staleStep, stateTtlMs, windowMs, meanWeight, graceMs, claimCount, then
 *       claimCount start delays (ms from now), claimCount job ids and the
 *       asking source's id, then expiredLimit and the ledger idle TTL (ms).
 * Sizes the window from the CURRENT cap (cap x windowMs / 1000 / meanWeight
 * jobs) and grants min(claimCount, room) claims, a prefix, with ZADD NX so a
 * repeated claim of an id is harmless (it takes no further room). Claims past
 * their deadline are NOT pruned: they keep counting until the planner renews
 * or releases them, so a job still queued during an outage keeps its place.
 * A claim's deadline is its start time plus graceMs. Returns { granted, room,
 * activeSources, paused, expired } where room is what is left after the grant (only ids actually added take room),
 * activeSources is how many sources registered demand on the inbox (HLEN, so
 * it may include an entry that expired but was not yet pruned) counting the
 * asking source even before it has registered, paused is 1 while the inbox
 * is paused and expired lists up to expiredLimit claim ids past their
 * deadline, oldest first; claimCount 0 only reads.
 */
export const CLAIM_IN_FLIGHT_SCRIPT = `${LOAD_STATE_LUA}
${NOW_LUA}
${LEDGER_TTL_LUA}
local state = loadCurrentState(KEYS[1], nowMs, tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4]), tonumber(ARGV[5]), tonumber(ARGV[6]), tonumber(ARGV[7]))
local window = math.max(1, math.floor(state.cap * tonumber(ARGV[8]) / 1000 / tonumber(ARGV[9])))
local graceMs = tonumber(ARGV[10])
local claimCount = tonumber(ARGV[11])

local room = math.max(0, window - redis.call('ZCARD', KEYS[2]))
local granted = math.min(claimCount, room)
local added = 0
if granted > 0 then
  -- One ZADD for the call, not per id: a call per claim dominated the script's time.
  -- The caller sends at most INBOX_SEND_SCRIPT_CHUNK claims per call.
  local entries = { 'NX' }
  for position = 1, granted do
    entries[#entries + 1] = nowMs + tonumber(ARGV[11 + position]) + graceMs
    entries[#entries + 1] = ARGV[11 + claimCount + position]
  end
  added = redis.call('ZADD', KEYS[2], unpack(entries))
end
refreshLedgerTtl(KEYS[2], nowMs, tonumber(ARGV[14 + 2 * claimCount]))
local expiredLimit = tonumber(ARGV[13 + 2 * claimCount])
local expired = {}
if expiredLimit > 0 then
  expired = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', nowMs, 'LIMIT', 0, expiredLimit)
end
return { granted, room - added, redis.call('HLEN', KEYS[3]) + (redis.call('HEXISTS', KEYS[3], ARGV[12 + 2 * claimCount]) == 1 and 0 or 1), state.pausedUntil > nowMs and 1 or 0, expired }
`

/**
 * KEYS: in-flight ledger. ARGV: idleMs, then the job ids.
 * Removes the ids (a no-op for an absent one) and refreshes the ledger's TTL.
 */
export const RELEASE_IN_FLIGHT_SCRIPT = `${NOW_LUA}
${LEDGER_TTL_LUA}
redis.call('ZREM', KEYS[1], unpack(ARGV, 2))
refreshLedgerTtl(KEYS[1], nowMs, tonumber(ARGV[1]))
return 1
`

/**
 * KEYS: in-flight ledger. ARGV: graceMs, idleMs, then the job ids.
 * Moves the deadline of the ids that are still in the ledger to now + graceMs
 * (ZADD XX: an id that was released is never brought back) and refreshes the
 * ledger's TTL.
 */
export const RENEW_IN_FLIGHT_SCRIPT = `${NOW_LUA}
${LEDGER_TTL_LUA}
local deadline = nowMs + tonumber(ARGV[1])
for index = 3, #ARGV do
  redis.call('ZADD', KEYS[1], 'XX', deadline, ARGV[index])
end
refreshLedgerTtl(KEYS[1], nowMs, tonumber(ARGV[2]))
return 1
`
