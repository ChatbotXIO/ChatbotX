const HEADER = '<?xml version="1.0" encoding="UTF-8"?>'

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

const SENTENCE_BREAK = /(?<=[.!?])\s+/
const WHITESPACE = /\s+/

const escapedLength = (t: string) => esc(t).length

/** Greedily joins `pieces` with `sep` into chunks whose escaped length fits. */
function pack(pieces: string[], sep: string, max: number): string[] {
  const chunks: string[] = []
  let current = ""
  for (const piece of pieces) {
    const candidate = current ? `${current}${sep}${piece}` : piece
    if (!current || escapedLength(candidate) <= max) {
      current = candidate
    } else {
      chunks.push(current)
      current = piece
    }
  }
  if (current) {
    chunks.push(current)
  }
  return chunks
}

function splitChars(word: string, max: number): string[] {
  const chunks: string[] = []
  let current = ""
  for (const ch of word) {
    if (current && escapedLength(current + ch) > max) {
      chunks.push(current)
      current = ""
    }
    current += ch
  }
  if (current) {
    chunks.push(current)
  }
  return chunks
}

function splitSentence(sentence: string, max: number): string[] {
  const words = sentence
    .split(WHITESPACE)
    .flatMap((w) => (escapedLength(w) <= max ? [w] : splitChars(w, max)))
  return pack(words, " ", max)
}

/**
 * Splits spoken text into parts whose XML-escaped length is at most `max`:
 * at sentence boundaries, falling back to spaces and then characters for a
 * sentence that is longer on its own. Short text comes back whole.
 */
export function splitSpeech(text: string, max: number): string[] {
  const trimmed = text.trim()
  if (escapedLength(trimmed) <= max) {
    return [trimmed]
  }
  const pieces = trimmed
    .split(SENTENCE_BREAK)
    .flatMap((s) => (escapedLength(s) <= max ? [s] : splitSentence(s, max)))
  return pack(pieces, " ", max)
}

const say = (t: string) => `<Say language="en-US">${esc(t)}</Say>`

/** Listen block: a 5 s pause, then Gather's 5 s timeout, then `/silence`. */
const LISTEN_PAUSE_SECONDS = 5
const LISTEN_TIMEOUT_SECONDS = 5
/** How long one listen block waits for input before Twilio calls `/silence`. */
export const LISTEN_WINDOW_MS =
  (LISTEN_PAUSE_SECONDS + LISTEN_TIMEOUT_SECONDS) * 1000

export function listenTwiml(p: {
  gatherUrl: string
  silenceUrl: string
  mode: "quickReply" | "keypadAnswer" | "speech"
}): string {
  const digits = p.mode === "quickReply" ? ' numDigits="1"' : ""
  return `${HEADER}<Response><Gather input="dtmf speech" speechTimeout="auto" language="en-US" finishOnKey="#" timeout="${LISTEN_TIMEOUT_SECONDS}"${digits} action="${esc(p.gatherUrl)}" method="POST"><Pause length="${LISTEN_PAUSE_SECONDS}"/></Gather><Redirect method="POST">${esc(p.silenceUrl)}</Redirect></Response>`
}

/**
 * How input while the bot speaks is collected: `quickReply` submits the first
 * key (a menu choice or a barge-in); `keypadAnswer` is used for a Get User
 * Data question's prompt, so an answer typed during the prompt is collected
 * whole until `#` (or 5 s after the last key) and a spoken answer is heard
 * from the start, exactly like the listen block. `pendingAnswer` is for
 * everything else spoken while a question is pending or about to be asked
 * (its instruction text, retry message, earlier prompt parts): speech is
 * heard and keys are not cut to one digit, with only a 1 s gap after it.
 */
export type SpeakMode = "quickReply" | "pendingAnswer" | "keypadAnswer"

const SPEAK_GATHER: Record<SpeakMode, string> = {
  quickReply: 'input="dtmf" numDigits="1" timeout="1"',
  pendingAnswer:
    'input="dtmf speech" speechTimeout="auto" language="en-US" finishOnKey="#" timeout="1"',
  keypadAnswer:
    'input="dtmf speech" speechTimeout="auto" language="en-US" finishOnKey="#" timeout="5"',
}

/**
 * Each speak document tags its gather action URL with its mode (`?m=`), so
 * the webhook knows which document a Gather came from without any session
 * state (race-free: an older document's late Gather keeps its own tag). The
 * tag is part of the URL Twilio signs.
 */
const SPEAK_MODE_TAG: Record<SpeakMode, string> = {
  quickReply: "q",
  pendingAnswer: "p",
  keypadAnswer: "a",
}

export const speakModeFromTag = (
  tag: string | null | undefined,
): SpeakMode | undefined =>
  (Object.keys(SPEAK_MODE_TAG) as SpeakMode[]).find(
    (mode) => SPEAK_MODE_TAG[mode] === tag,
  )

/** The gather action URL of a speak document in `mode`. */
export const speakGatherUrl = (gatherUrl: string, mode: SpeakMode): string =>
  `${gatherUrl}?m=${SPEAK_MODE_TAG[mode]}`

/** The speak mode a queued say item asks for (see the store's item flags). */
export const speakModeFor = (item: {
  keypadAnswer?: boolean
  pendingAnswer?: boolean
}): SpeakMode => {
  if (item.keypadAnswer) {
    return "keypadAnswer"
  }
  return item.pendingAnswer ? "pendingAnswer" : "quickReply"
}

export function speakTwiml(p: {
  texts: string[]
  gatherUrl: string
  nextUrl: string
  mode?: SpeakMode
}): string {
  const mode = p.mode ?? "quickReply"
  return `${HEADER}<Response><Gather ${SPEAK_GATHER[mode]} action="${esc(speakGatherUrl(p.gatherUrl, mode))}" method="POST">${p.texts.map(say).join("")}</Gather><Redirect method="POST">${esc(p.nextUrl)}</Redirect></Response>`
}

/**
 * The call's last document: speaks `text`, then hangs up, or transfers the
 * call to `transferTo` (E.164). A `<Dial>` with no action ends the call when
 * the transferred leg ends, so nothing follows it.
 */
export function hangupTwiml(p?: {
  text?: string
  transferTo?: string | null
}): string {
  const end = p?.transferTo
    ? `<Dial><Number>${esc(p.transferTo)}</Number></Dial>`
    : "<Hangup/>"
  return `${HEADER}<Response>${p?.text ? say(p.text) : ""}${end}</Response>`
}

export function rejectTwiml(): string {
  return `${HEADER}<Response><Reject/></Response>`
}
