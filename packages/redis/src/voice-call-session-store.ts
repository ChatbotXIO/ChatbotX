import type Redis from "ioredis"

export type VoiceProvider = "twilio" | "audiocodes"

export type VoiceQueueItem =
  | {
      kind: "say"
      text: string
      digitMap: Record<string, string>
      /**
       * The last part of a Get User Data question's prompt: after it is
       * spoken, the answer (keys until `#`, or speech) is awaited for 5 s.
       */
      keypadAnswer?: boolean
      /**
       * Spoken while a Get User Data question is pending or about to be asked
       * (its instruction text, retry message, earlier prompt parts): speech is
       * heard and keys are not cut to one digit, with a 1 s gap after it.
       */
      pendingAnswer?: boolean
      /**
       * Text that comes before a Get User Data question in the same flow
       * node (instruction text). Held in the session instead of being spoken,
       * so it is spoken together with the question in one Gather; played on
       * its own only if the question does not follow within the hold cap.
       */
      held?: boolean
      /**
       * Part of the question's prompt (its instruction text or the question
       * itself): recorded when spoken, so silence can re-prompt with it.
       */
      promptPart?: boolean
      /** Already recorded as played (requeued after a split); not recorded again. */
      noted?: boolean
    }
  | {
      kind: "hangup"
      /**
       * E.164 number the call is transferred to instead of being hung up.
       * Still the call's last item: the bot leaves the call either way.
       */
      transferTo?: string
    }

export type VoiceCallSession = {
  provider: VoiceProvider
  callId: string
  workspaceId: string
  inboxId: string
  contactSourceId: string
  conversationId: string | null
  playing: boolean
  queue: VoiceQueueItem[]
  digitMap: Record<string, string>
  startedAt: number
  lastOutgoingAt: number
  lastInterruptAt: number
  pendingSince: number | null
  /**
   * A hang up has been handed to the provider (popped by takeNext, played by
   * deliver, or returned by a webhook). Every later webhook for the call
   * answers with a hang up and routes no input; deliver reports "missing".
   */
  hangingUp: boolean
  /**
   * The number the call is being transferred to, when the hang up handed to
   * the provider is a transfer; null for a plain hang up. A lost frame is
   * re-sent as the same transfer, not as a hang up.
   */
  transferTo: string | null
  /**
   * Keys of a keypad answer typed across several speak documents while a
   * question is pending, not yet ended by `#`. Submitted with the rest of the
   * answer; cleared on any answer and by clearInputExpectation.
   */
  keyBuffer: string
  /**
   * Set by deliver when it stores a part spoken while a question is pending
   * or about to be asked (`pendingAnswer` / `keypadAnswer`). Until the Get
   * User Data step writes its challenge, the webhook treats it like a pending
   * challenge, so input in that early window is buffered or held, not lost.
   * Cleared by clearInputExpectation.
   */
  expectingAnswer: boolean
  /**
   * A complete answer (inbound payload JSON) given in that early window,
   * before the challenge existed. Submitted by the first webhook that sees
   * the challenge, or when the call ends; taken atomically, so once only.
   */
  heldAnswer: string | null
  /** Pre-question items waiting for their question (see `held` items). */
  held: VoiceQueueItem[]
  /** When the first held item arrived (the hold cap counts from it). */
  heldSince: number | null
  /** The question's prompt texts as last spoken, for a re-prompt on silence. */
  prompt: string[] | null
  /** Prompt texts spoken so far, until the question's last part. */
  promptBuild: string[]
  /** Re-prompts spoken for the current prompt (at most VOICE_MAX_REPROMPTS). */
  reprompts: number
  /**
   * Id of the playback (AudioCodes message activity) now on the line; a
   * `playFinished` for any other id is stale. Null when nothing is playing or
   * the provider does not use playback ids (Twilio).
   */
  playbackId: string | null
  /** AudioCodes: the DTMF collect session params are currently on. */
  dtmfCollect: boolean
}

/**
 * How long pre-question text waits for its question before it is spoken on
 * its own (see {@link VoiceQueueItem} `held`).
 */
export const VOICE_HOLD_CAP_MS = 2000

/** Call state and the active-call index expire together after an hour idle. */
const VOICE_CALL_TTL_SECONDS = 3600

const callKey = (callId: string) => `voice:call:${callId}`
const activeKey = (inboxId: string, contactSourceId: string) =>
  `voice:active:${inboxId}:${contactSourceId}`

/*
 * Every write script also refreshes the active-index TTL, but only while the
 * index still points at this callId. The index key is rebuilt in-script from
 * the stored session, so the store assumes non-cluster Redis.
 */
/*
 * Every script is a single atomic Redis call: the read-modify-write of the
 * call JSON cannot interleave with another writer. "now" is always an ARGV
 * from the caller (never Redis TIME) so tests are deterministic.
 * Caveat: cjson encodes an empty Lua table as {} — empty arrays are
 * normalised back to [] on the TypeScript side (see normalizeSession).
 */

// KEYS[1]=call key, KEYS[2]=active index; ARGV[1]=session json, [2]=ttl, [3]=callId.
// Invariant: NX on the call key (duplicate webhook -> 0, nothing touched);
// on success the index is always repointed to this callId.
const CREATE_LUA = `
if redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2]), 'NX') == false then
  return 0
end
redis.call('SET', KEYS[2], ARGV[3], 'EX', tonumber(ARGV[2]))
return 1
`

/*
 * Menu rule (shared by DELIVER_LUA and TAKE_NEXT_LUA): a spoken item replaces
 * the session digitMap only when its own map is non-empty. A question, plain
 * text or hangup leaves the current menu in place (Send Text + quick replies
 * followed by a Get User Data question keeps "press 1 to skip"). The menu is
 * cleared when the caller answers (CLEAR_INPUT_EXPECTATION_LUA).
 */
const HAS_MENU_LUA = `
local function hasMenu(item)
  return item.kind == 'say' and type(item.digitMap) == 'table' and next(item.digitMap) ~= nil
end
local function asList(t)
  if type(t) == 'table' then return t end
  return {}
end
-- Records an item as put on the line: menu, hang up, and the question's
-- prompt texts (instruction + question) kept for a re-prompt on silence.
local function notePlayed(s, item)
  if hasMenu(item) then s.digitMap = item.digitMap end
  if item.kind == 'hangup' then
    s.hangingUp = true
    s.transferTo = item.transferTo
  end
  if item.kind ~= 'say' or item.noted then return end
  if item.promptPart then
    local build = asList(s.promptBuild)
    build[#build + 1] = item.text
    s.promptBuild = build
    if item.keypadAnswer then
      s.prompt = build
      s.promptBuild = {}
      s.reprompts = 0
    end
  else
    s.promptBuild = {}
  end
end
`

// KEYS[1]=call key; ARGV[1]=item json, [2]=conversationId or "", [3]=now, [4]=ttl,
// [5]=playbackId or "" (stamped on "play").
// Invariant: exactly one caller flips playing false->true ("play"); every
// other concurrent caller appends ("queued"). Missing call -> "missing".
// A `held` item (pre-question text) is only stored ("held", heldSince).
// Any other item takes the held items with it, in front of it: played
// together, or queued together, so they are spoken once, never lost.
// Returns {result, playedItemJson...} or {'held', heldSince}.
const DELIVER_LUA = `${HAS_MENU_LUA}
local raw = redis.call('GET', KEYS[1])
if not raw then return {'missing'} end
local s = cjson.decode(raw)
local item = cjson.decode(ARGV[1])
local now = tonumber(ARGV[3])
if ARGV[2] ~= '' then s.conversationId = ARGV[2] end
if s.hangingUp then return {'missing'} end
if item.pendingAnswer or item.keypadAnswer then s.expectingAnswer = true end
local held = asList(s.held)
local out
if item.held then
  if #held == 0 then s.heldSince = now end
  held[#held + 1] = item
  s.held = held
  out = {'held', tostring(s.heldSince)}
else
  s.held = {}
  s.heldSince = cjson.null
  held[#held + 1] = item
  if s.playing then
    for i = 1, #held do s.queue[#s.queue + 1] = held[i] end
    out = {'queued'}
  else
    s.playing = true
    s.lastOutgoingAt = now
    if ARGV[5] and ARGV[5] ~= '' then s.playbackId = ARGV[5] end
    out = {'play'}
    for i = 1, #held do
      notePlayed(s, held[i])
      out[#out + 1] = cjson.encode(held[i])
    end
  end
end
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[4]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[4])) end
return out
`

// KEYS[1]=call key; ARGV[1]=ttl, [2]=now, [3]=hold cap ms, [4]='1' to force,
// [5]=finishedPlaybackId or "" (no guard), [6]=new playbackId or "".
// A finishedPlaybackId that is not the session's playbackId returns {3} (stale)
// and changes nothing.
// With an empty queue, held items are taken as the batch once the hold cap
// has passed (or when forced); otherwise playing=false, done.
// Invariant: every returned batch stamps lastOutgoingAt=now; empty queue -> playing=false, done; otherwise pops items up to and
// including the first hangup (never past it), playing stays true and digitMap
// follows the last popped say that carries a menu (see HAS_MENU_LUA).
// A call already hanging up returns {2, transferTo or ''} and changes nothing.
// Returns {done, itemJson...}, {2, transferTo}, or false if missing.
const TAKE_NEXT_LUA = `${HAS_MENU_LUA}
local raw = redis.call('GET', KEYS[1])
if not raw then return false end
local s = cjson.decode(raw)
if s.hangingUp then
  return {2, type(s.transferTo) == 'string' and s.transferTo or ''}
end
if ARGV[5] and ARGV[5] ~= '' and s.playbackId ~= ARGV[5] then return {3} end
local out = {}
local held = asList(s.held)
if #s.queue == 0 and #held > 0 and (ARGV[4] == '1' or tonumber(ARGV[2]) - tonumber(s.heldSince or 0) >= tonumber(ARGV[3])) then
  s.queue = held
  s.held = {}
  s.heldSince = cjson.null
end
if #s.queue == 0 then
  s.playing = false
  s.playbackId = cjson.null
  redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[1]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[1])) end
  return {1}
end
local rest = {}
local taking = true
for i = 1, #s.queue do
  local item = s.queue[i]
  if taking then
    out[#out + 1] = cjson.encode(item)
    notePlayed(s, item)
    if item.kind == 'hangup' then taking = false end
  else
    rest[#rest + 1] = item
  end
end
s.queue = rest
s.playing = true
s.lastOutgoingAt = tonumber(ARGV[2])
if ARGV[6] and ARGV[6] ~= '' then s.playbackId = ARGV[6] end
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[1]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[1])) end
table.insert(out, 1, 0)
return out
`

// KEYS[1]=call key; ARGV[1]=conversationId, [2]=ttl. Binds the call to its
// conversation once the worker has stored the call start. No-op when gone.
const ATTACH_CONVERSATION_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local s = cjson.decode(raw)
s.conversationId = ARGV[1]
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[2]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[2])) end
return 1
`

// KEYS[1]=call key; ARGV[1]=timestamp, [2]=ttl. No-op when the call is gone.
const MARK_INTERRUPTED_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local s = cjson.decode(raw)
s.lastInterruptAt = tonumber(ARGV[1])
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[2]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[2])) end
return 1
`

// KEYS[1]=call key; ARGV[1]=since or "" (clears), [2]=ttl. No-op when gone.
const SET_PENDING_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local s = cjson.decode(raw)
if ARGV[1] == '' then s.pendingSince = cjson.null else s.pendingSince = tonumber(ARGV[1]) end
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[2]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[2])) end
return 1
`

// KEYS[1]=call key; ARGV[1]=ttl. The caller answered: nothing is pending any
// more (no menu, no pending window, no key buffer, no re-prompt texts, so a
// later question is never re-prompted with this one's words). No-op when gone.
const CLEAR_INPUT_EXPECTATION_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local s = cjson.decode(raw)
s.pendingSince = cjson.null
s.digitMap = {}
s.keyBuffer = ''
s.expectingAnswer = false
s.reprompts = 0
s.prompt = cjson.null
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[1]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[1])) end
return 1
`

// KEYS[1]=call key; ARGV[1]=digits, [2]=ttl. Appends to the key buffer and
// returns it; false when the call is gone or hanging up.
const APPEND_KEYS_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return false end
local s = cjson.decode(raw)
if s.hangingUp then return false end
local buf = s.keyBuffer
if type(buf) ~= 'string' then buf = '' end
s.keyBuffer = buf .. ARGV[1]
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[2]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[2])) end
return s.keyBuffer
`

// KEYS[1]=call key; ARGV[1]=ttl. Returns the key buffer and empties it in the
// same step, so two webhooks never submit the same keys. "" when gone.
const TAKE_KEYS_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return '' end
local s = cjson.decode(raw)
local buf = s.keyBuffer
if type(buf) ~= 'string' or buf == '' then return '' end
s.keyBuffer = ''
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[1]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[1])) end
return buf
`

// KEYS[1]=call key; ARGV[1]=payload json, [2]=ttl. Holds an early answer;
// 0 when one is already held (or the call is gone): the caller submits the
// new one directly instead.
const HOLD_ANSWER_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local s = cjson.decode(raw)
if type(s.heldAnswer) == 'string' then return 0 end
s.heldAnswer = ARGV[1]
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[2]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[2])) end
return 1
`

// KEYS[1]=call key; ARGV[1]=ttl. Returns the held answer and removes it in
// the same step; false when there is none.
const TAKE_HELD_ANSWER_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return false end
local s = cjson.decode(raw)
local held = s.heldAnswer
if type(held) ~= 'string' then return false end
s.heldAnswer = cjson.null
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[1]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[1])) end
return held
`

// KEYS[1]=call key; ARGV[1]=heldSince the timer was armed for, [2]=now,
// [3]=ttl. The hold cap passed: the held items of that hold are played
// ("play", itemJson...) or queued behind playback ("queued"). {'none'} when
// they were already taken (merged with the question, or flushed).
const FLUSH_HELD_LUA = `${HAS_MENU_LUA}
local raw = redis.call('GET', KEYS[1])
if not raw then return {'none'} end
local s = cjson.decode(raw)
local held = asList(s.held)
if s.hangingUp or #held == 0 or tostring(s.heldSince) ~= ARGV[1] then return {'none'} end
s.held = {}
s.heldSince = cjson.null
local out
if s.playing then
  for i = 1, #held do s.queue[#s.queue + 1] = held[i] end
  out = {'queued'}
else
  s.playing = true
  s.lastOutgoingAt = tonumber(ARGV[2])
  out = {'play'}
  for i = 1, #held do
    notePlayed(s, held[i])
    out[#out + 1] = cjson.encode(held[i])
  end
end
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[3]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[3])) end
return out
`

// KEYS[1]=call key; ARGV[1]=items json array, [2]=ttl. Puts items that did
// not fit one live update (or whose push failed) back at the front of the
// queue (already recorded as played, so marked noted). A requeued hangup
// clears hangingUp so the resume can take it. No-op when gone.
const REQUEUE_FRONT_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local s = cjson.decode(raw)
local items = cjson.decode(ARGV[1])
local q = {}
for i = 1, #items do
  items[i].noted = true
  -- A requeued hangup never reached the line: notePlayed's hangingUp must
  -- not stop the resume that takes it (and the goodbye before it).
  if items[i].kind == 'hangup' then
    s.hangingUp = false
    s.transferTo = nil
  end
  q[#q + 1] = items[i]
end
local old = s.queue
if type(old) ~= 'table' then old = {} end
for i = 1, #old do q[#q + 1] = old[i] end
s.queue = q
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[2]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[2])) end
return 1
`

// KEYS[1]=call key; ARGV[1]=max re-prompts, [2]=now, [3]=ttl, [4]=playbackId or
// "" (stamped on 'speak'). Silence on a
// pending question: drops the partial key buffer (the caller starts over)
// and counts one re-prompt. {'exhausted'} when max were spoken already;
// {'speak', text...} with the prompt (playing set); {'listen'} when no
// prompt was recorded. {'none'} when the call is gone or hanging up.
const REPROMPT_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return {'none'} end
local s = cjson.decode(raw)
if s.hangingUp then return {'none'} end
local count = tonumber(s.reprompts) or 0
if count >= tonumber(ARGV[1]) then return {'exhausted'} end
s.reprompts = count + 1
s.keyBuffer = ''
local prompt = s.prompt
local out
if type(prompt) == 'table' and #prompt > 0 then
  s.playing = true
  s.lastOutgoingAt = tonumber(ARGV[2])
  if ARGV[4] and ARGV[4] ~= '' then s.playbackId = ARGV[4] end
  out = {'speak'}
  for i = 1, #prompt do out[#out + 1] = prompt[i] end
else
  out = {'listen'}
end
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[3]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[3])) end
return out
`

// KEYS[1]=call key; ARGV[1]='1' on / '0' off, [2]=ttl. 1 only when the flag
// changed on a live call that is not hanging up; 0 otherwise.
const SET_DTMF_COLLECT_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local s = cjson.decode(raw)
if s.hangingUp then return 0 end
local want = ARGV[1] == '1'
local changed = (s.dtmfCollect == true) ~= want
if changed then
  s.dtmfCollect = want
  redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[2]))
else
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
end
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[2])) end
if changed then return 1 end
return 0
`

// KEYS[1]=call key; ARGV[1]=ttl. A webhook answered with a hang up. No-op when gone.
const MARK_HANGING_UP_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local s = cjson.decode(raw)
s.hangingUp = true
redis.call('SET', KEYS[1], cjson.encode(s), 'EX', tonumber(ARGV[1]))
local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
if redis.call('GET', idx) == s.callId then redis.call('EXPIRE', idx, tonumber(ARGV[1])) end
return 1
`

// KEYS[1]=call key; the index key is derived from the stored session so
// end(callId) needs only the callId.
// Invariant: the index is deleted only if it still points to THIS callId
// (compare-and-delete in the same script), so a newer call's index survives.
const END_LUA = `
local raw = redis.call('GET', KEYS[1])
if raw then
  local s = cjson.decode(raw)
  local idx = 'voice:active:' .. s.inboxId .. ':' .. s.contactSourceId
  if redis.call('GET', idx) == s.callId then
    redis.call('DEL', idx)
  end
  redis.call('DEL', KEYS[1])
end
return 1
`

type VoiceCallClient = Redis & {
  voiceCallCreate: (
    callKey: string,
    activeKey: string,
    sessionJson: string,
    ttl: string,
    callId: string,
  ) => Promise<number>
  voiceCallDeliver: (
    callKey: string,
    itemJson: string,
    conversationId: string,
    now: string,
    ttl: string,
    playbackId: string,
  ) => Promise<string[]>
  voiceCallTakeNext: (
    callKey: string,
    ttl: string,
    now: string,
    holdCapMs: string,
    force: string,
    finishedPlaybackId: string,
    playbackId: string,
  ) => Promise<false | null | string[] | number[]>
  voiceCallFlushHeld: (
    callKey: string,
    heldSince: string,
    now: string,
    ttl: string,
  ) => Promise<string[]>
  voiceCallRequeueFront: (
    callKey: string,
    itemsJson: string,
    ttl: string,
  ) => Promise<number>
  voiceCallReprompt: (
    callKey: string,
    max: string,
    now: string,
    ttl: string,
    playbackId: string,
  ) => Promise<string[]>
  voiceCallAttachConversation: (
    callKey: string,
    conversationId: string,
    ttl: string,
  ) => Promise<number>
  voiceCallMarkInterrupted: (
    callKey: string,
    at: string,
    ttl: string,
  ) => Promise<number>
  voiceCallSetPending: (
    callKey: string,
    since: string,
    ttl: string,
  ) => Promise<number>
  voiceCallClearInputExpectation: (
    callKey: string,
    ttl: string,
  ) => Promise<number>
  voiceCallSetDtmfCollect: (
    callKey: string,
    on: string,
    ttl: string,
  ) => Promise<number>
  voiceCallMarkHangingUp: (callKey: string, ttl: string) => Promise<number>
  voiceCallAppendKeys: (
    callKey: string,
    digits: string,
    ttl: string,
  ) => Promise<string | null>
  voiceCallTakeKeys: (callKey: string, ttl: string) => Promise<string>
  voiceCallHoldAnswer: (
    callKey: string,
    payload: string,
    ttl: string,
  ) => Promise<number>
  voiceCallTakeHeldAnswer: (
    callKey: string,
    ttl: string,
  ) => Promise<string | null>
  voiceCallEnd: (callKey: string) => Promise<number>
}

const clientsWithVoiceCallScripts = new WeakSet<Redis>()

function withVoiceCallScripts(client: Redis): VoiceCallClient {
  if (!clientsWithVoiceCallScripts.has(client)) {
    client.defineCommand("voiceCallCreate", {
      numberOfKeys: 2,
      lua: CREATE_LUA,
    })
    client.defineCommand("voiceCallDeliver", {
      numberOfKeys: 1,
      lua: DELIVER_LUA,
    })
    client.defineCommand("voiceCallTakeNext", {
      numberOfKeys: 1,
      lua: TAKE_NEXT_LUA,
    })
    client.defineCommand("voiceCallFlushHeld", {
      numberOfKeys: 1,
      lua: FLUSH_HELD_LUA,
    })
    client.defineCommand("voiceCallRequeueFront", {
      numberOfKeys: 1,
      lua: REQUEUE_FRONT_LUA,
    })
    client.defineCommand("voiceCallReprompt", {
      numberOfKeys: 1,
      lua: REPROMPT_LUA,
    })
    client.defineCommand("voiceCallAttachConversation", {
      numberOfKeys: 1,
      lua: ATTACH_CONVERSATION_LUA,
    })
    client.defineCommand("voiceCallMarkInterrupted", {
      numberOfKeys: 1,
      lua: MARK_INTERRUPTED_LUA,
    })
    client.defineCommand("voiceCallSetPending", {
      numberOfKeys: 1,
      lua: SET_PENDING_LUA,
    })
    client.defineCommand("voiceCallClearInputExpectation", {
      numberOfKeys: 1,
      lua: CLEAR_INPUT_EXPECTATION_LUA,
    })
    client.defineCommand("voiceCallAppendKeys", {
      numberOfKeys: 1,
      lua: APPEND_KEYS_LUA,
    })
    client.defineCommand("voiceCallTakeKeys", {
      numberOfKeys: 1,
      lua: TAKE_KEYS_LUA,
    })
    client.defineCommand("voiceCallHoldAnswer", {
      numberOfKeys: 1,
      lua: HOLD_ANSWER_LUA,
    })
    client.defineCommand("voiceCallTakeHeldAnswer", {
      numberOfKeys: 1,
      lua: TAKE_HELD_ANSWER_LUA,
    })
    client.defineCommand("voiceCallSetDtmfCollect", {
      numberOfKeys: 1,
      lua: SET_DTMF_COLLECT_LUA,
    })
    client.defineCommand("voiceCallMarkHangingUp", {
      numberOfKeys: 1,
      lua: MARK_HANGING_UP_LUA,
    })
    client.defineCommand("voiceCallEnd", { numberOfKeys: 1, lua: END_LUA })
    clientsWithVoiceCallScripts.add(client)
  }
  return client as VoiceCallClient
}

/** Lua's cjson writes an empty array as {}; restore the declared shapes. */
function normalizeSession(raw: VoiceCallSession): VoiceCallSession {
  const queue = Array.isArray(raw.queue) ? raw.queue : []
  const digitMap =
    raw.digitMap && !Array.isArray(raw.digitMap) ? raw.digitMap : {}
  return {
    ...raw,
    queue,
    digitMap,
    hangingUp: raw.hangingUp === true,
    transferTo: typeof raw.transferTo === "string" ? raw.transferTo : null,
    keyBuffer: typeof raw.keyBuffer === "string" ? raw.keyBuffer : "",
    expectingAnswer: raw.expectingAnswer === true,
    heldAnswer: typeof raw.heldAnswer === "string" ? raw.heldAnswer : null,
    held: Array.isArray(raw.held) ? raw.held : [],
    heldSince: typeof raw.heldSince === "number" ? raw.heldSince : null,
    prompt: Array.isArray(raw.prompt) ? raw.prompt : null,
    promptBuild: Array.isArray(raw.promptBuild) ? raw.promptBuild : [],
    reprompts: typeof raw.reprompts === "number" ? raw.reprompts : 0,
    playbackId: typeof raw.playbackId === "string" ? raw.playbackId : null,
    dtmfCollect: raw.dtmfCollect === true,
  }
}

const parseItems = (encoded: unknown[]): VoiceQueueItem[] =>
  encoded.map((json) => JSON.parse(String(json)) as VoiceQueueItem)

export type VoiceDeliverResult =
  | { outcome: "play"; played: VoiceQueueItem[] }
  | { outcome: "queued" | "missing" }
  | { outcome: "held"; heldSince: number }

/**
 * Per-call voice session: one JSON record per call plus an index from
 * (inbox, contact) to the live callId. Each method is one atomic Lua script.
 */
export const voiceCallSessionStoreFactory = (
  getRedisClient: () => Promise<Redis>,
) => {
  const ttl = String(VOICE_CALL_TTL_SECONDS)
  return {
    async create(
      s: Pick<
        VoiceCallSession,
        "provider" | "callId" | "workspaceId" | "inboxId" | "contactSourceId"
      >,
    ): Promise<"created" | "exists"> {
      const client = withVoiceCallScripts(await getRedisClient())
      const now = Date.now()
      const session: VoiceCallSession = {
        provider: s.provider,
        callId: s.callId,
        workspaceId: s.workspaceId,
        inboxId: s.inboxId,
        contactSourceId: s.contactSourceId,
        conversationId: null,
        playing: false,
        queue: [],
        digitMap: {},
        startedAt: now,
        lastOutgoingAt: 0,
        lastInterruptAt: 0,
        pendingSince: null,
        hangingUp: false,
        transferTo: null,
        keyBuffer: "",
        expectingAnswer: false,
        heldAnswer: null,
        held: [],
        heldSince: null,
        prompt: null,
        promptBuild: [],
        reprompts: 0,
        playbackId: null,
        dtmfCollect: false,
      }
      const result = await client.voiceCallCreate(
        callKey(s.callId),
        activeKey(s.inboxId, s.contactSourceId),
        JSON.stringify(session),
        ttl,
        s.callId,
      )
      return result === 1 ? "created" : "exists"
    },

    async get(callId: string): Promise<VoiceCallSession | null> {
      const client = await getRedisClient()
      const raw = await client.get(callKey(callId))
      if (raw === null) {
        return null
      }
      try {
        return normalizeSession(JSON.parse(raw) as VoiceCallSession)
      } catch {
        return null
      }
    },

    async findActiveCallId(
      inboxId: string,
      contactSourceId: string,
    ): Promise<string | null> {
      const client = await getRedisClient()
      return await client.get(activeKey(inboxId, contactSourceId))
    },

    /**
     * Stores one outgoing item. "play": the call was idle and `played` must
     * go on the line now (held pre-question items first, then this item);
     * "queued": behind playback; "held": a pre-question item kept for its
     * question (see {@link VoiceQueueItem}); "missing": no live call.
     */
    async deliverItem(
      callId: string,
      item: VoiceQueueItem,
      conversationId: string | null,
      now: number = Date.now(),
      opts: { playbackId?: string } = {},
    ): Promise<VoiceDeliverResult> {
      const client = withVoiceCallScripts(await getRedisClient())
      const result = await client.voiceCallDeliver(
        callKey(callId),
        JSON.stringify(item),
        conversationId ?? "",
        String(now),
        ttl,
        opts.playbackId ?? "",
      )
      const [outcome, ...rest] = Array.isArray(result) ? result : []
      if (outcome === "play") {
        return { outcome, played: parseItems(rest) }
      }
      if (outcome === "held") {
        return { outcome, heldSince: Number(rest[0]) }
      }
      return { outcome: outcome === "queued" ? "queued" : "missing" }
    },

    /** {@link deliverItem}, reporting only the outcome. */
    async deliver(
      callId: string,
      item: VoiceQueueItem,
      conversationId: string | null,
    ): Promise<"play" | "queued" | "missing" | "held"> {
      return (await this.deliverItem(callId, item, conversationId)).outcome
    },

    /**
     * The hold cap of the hold that began at `heldSince` has passed: its
     * held items are taken atomically, so a timer racing a delivery or a
     * webhook never speaks them twice. "none" when already taken.
     */
    async flushHeld(
      callId: string,
      heldSince: number,
      now: number = Date.now(),
    ): Promise<
      | { outcome: "play"; played: VoiceQueueItem[] }
      | {
          outcome: "queued" | "none"
        }
    > {
      const client = withVoiceCallScripts(await getRedisClient())
      const [outcome, ...rest] = await client.voiceCallFlushHeld(
        callKey(callId),
        String(heldSince),
        String(now),
        ttl,
      )
      if (outcome === "play") {
        return { outcome, played: parseItems(rest) }
      }
      return { outcome: outcome === "queued" ? "queued" : "none" }
    },

    /**
     * Puts items that did not fit one live update, or whose push failed, back
     * at the queue front. A requeued hangup clears `hangingUp`: it never
     * reached the line, so the next resume must take it.
     */
    async requeueFront(callId: string, items: VoiceQueueItem[]): Promise<void> {
      if (items.length === 0) {
        return
      }
      const client = withVoiceCallScripts(await getRedisClient())
      await client.voiceCallRequeueFront(
        callKey(callId),
        JSON.stringify(items),
        ttl,
      )
    },

    /**
     * Silence on a pending question: drops the partial key buffer and counts
     * a re-prompt. "speak" with the recorded prompt texts, "listen" when no
     * prompt was recorded, "exhausted" after `max` re-prompts.
     */
    async reprompt(
      callId: string,
      max: number,
      now: number = Date.now(),
      opts: { playbackId?: string } = {},
    ): Promise<
      | { outcome: "speak"; texts: string[] }
      | { outcome: "listen" | "exhausted" | "none" }
    > {
      const client = withVoiceCallScripts(await getRedisClient())
      const [outcome, ...texts] = await client.voiceCallReprompt(
        callKey(callId),
        String(max),
        String(now),
        ttl,
        opts.playbackId ?? "",
      )
      if (outcome === "speak") {
        return { outcome, texts: texts.map(String) }
      }
      return {
        outcome:
          outcome === "listen" || outcome === "exhausted" ? outcome : "none",
      }
    },

    async takeNext(
      callId: string,
      now: number = Date.now(),
      opts: {
        holdCapMs?: number
        forceHeld?: boolean
        /** AudioCodes: the playback that just finished; a mismatch is stale. */
        finishedPlaybackId?: string
        playbackId?: string
      } = {},
    ): Promise<{
      items: VoiceQueueItem[]
      done: boolean
      /** The call is already hanging up: answer with a hang up. */
      hangingUp: boolean
      /** With `hangingUp`: the number the hang up transfers to, if any. */
      transferTo?: string | null
      /** `finishedPlaybackId` was not the current playback: nothing changed. */
      stale?: boolean
    } | null> {
      const client = withVoiceCallScripts(await getRedisClient())
      const result = await client.voiceCallTakeNext(
        callKey(callId),
        ttl,
        String(now),
        String(opts.holdCapMs ?? VOICE_HOLD_CAP_MS),
        opts.forceHeld ? "1" : "0",
        opts.finishedPlaybackId ?? "",
        opts.playbackId ?? "",
      )
      if (!Array.isArray(result)) {
        return null
      }
      const [flag, ...encoded] = result
      if (Number(flag) === 2) {
        const [transferTo] = encoded
        return {
          items: [],
          done: false,
          hangingUp: true,
          transferTo:
            typeof transferTo === "string" && transferTo !== ""
              ? transferTo
              : null,
        }
      }
      if (Number(flag) === 3) {
        return { items: [], done: false, hangingUp: false, stale: true }
      }
      return {
        items: parseItems(encoded),
        done: Number(flag) === 1,
        hangingUp: false,
      }
    },

    /**
     * Binds the call to the conversation its start was stored in, so the
     * webhook can read that conversation's pending question. `true` when the
     * call was still live.
     */
    async attachConversation(
      callId: string,
      conversationId: string,
    ): Promise<boolean> {
      const client = withVoiceCallScripts(await getRedisClient())
      const result = await client.voiceCallAttachConversation(
        callKey(callId),
        conversationId,
        ttl,
      )
      return result === 1
    },

    async markInterrupted(callId: string, at: number): Promise<void> {
      const client = withVoiceCallScripts(await getRedisClient())
      await client.voiceCallMarkInterrupted(callKey(callId), String(at), ttl)
    },

    async setPending(callId: string, since: number | null): Promise<void> {
      const client = withVoiceCallScripts(await getRedisClient())
      await client.voiceCallSetPending(
        callKey(callId),
        since === null ? "" : String(since),
        ttl,
      )
    },

    /** The caller answered: clears the quick-reply menu and the pending window. */
    async clearInputExpectation(callId: string): Promise<void> {
      const client = withVoiceCallScripts(await getRedisClient())
      await client.voiceCallClearInputExpectation(callKey(callId), ttl)
    },

    /**
     * Adds keys of an unfinished keypad answer to the buffer; returns the
     * whole buffer, or null when the call is gone or hanging up.
     */
    async appendKeys(callId: string, digits: string): Promise<string | null> {
      const client = withVoiceCallScripts(await getRedisClient())
      const result = await client.voiceCallAppendKeys(
        callKey(callId),
        digits,
        ttl,
      )
      return typeof result === "string" ? result : null
    },

    /** Returns the buffered keys and empties the buffer atomically. */
    async takeKeys(callId: string): Promise<string> {
      const client = withVoiceCallScripts(await getRedisClient())
      const result = await client.voiceCallTakeKeys(callKey(callId), ttl)
      return typeof result === "string" ? result : ""
    },

    /**
     * Holds an early answer (payload JSON) until the challenge exists. False
     * when one is already held or the call is gone: submit it directly.
     */
    async holdAnswer(callId: string, payload: string): Promise<boolean> {
      const client = withVoiceCallScripts(await getRedisClient())
      return (
        (await client.voiceCallHoldAnswer(callKey(callId), payload, ttl)) === 1
      )
    },

    /** Returns the held answer and removes it atomically (null when none). */
    async takeHeldAnswer(callId: string): Promise<string | null> {
      const client = withVoiceCallScripts(await getRedisClient())
      const result = await client.voiceCallTakeHeldAnswer(callKey(callId), ttl)
      return typeof result === "string" ? result : null
    },

    /**
     * Turns the AudioCodes DTMF-collect flag on or off. True only when the
     * flag changed on a live call that is not hanging up.
     */
    async setDtmfCollect(callId: string, on: boolean): Promise<boolean> {
      const client = withVoiceCallScripts(await getRedisClient())
      return (
        (await client.voiceCallSetDtmfCollect(
          callKey(callId),
          on ? "1" : "0",
          ttl,
        )) === 1
      )
    },

    /** A webhook answered with a hang up: later webhooks hang up too. */
    async markHangingUp(callId: string): Promise<void> {
      const client = withVoiceCallScripts(await getRedisClient())
      await client.voiceCallMarkHangingUp(callKey(callId), ttl)
    },

    async end(callId: string): Promise<void> {
      const client = withVoiceCallScripts(await getRedisClient())
      await client.voiceCallEnd(callKey(callId))
    },
  }
}

export type VoiceCallSessionStore = ReturnType<
  typeof voiceCallSessionStoreFactory
>
