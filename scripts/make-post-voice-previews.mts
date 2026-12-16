/**
 * MANUAL, PAID, RUN ONCE: makes the 13 voice previews the Posts AI voice picker
 * plays (`apps/builder/public/post-studio/voices/<voice>.mp3`).
 *
 * It calls OpenAI text-to-speech 13 times with the development team's key, the
 * same short Vietnamese sentence for every voice, so it costs real money.
 * Nothing runs it automatically and no test calls it. Run it by hand:
 *
 *   OPENAI_API_KEY=sk-... pnpm tsx scripts/make-post-voice-previews.mts
 *
 * A voice whose file already exists is skipped, so a rerun after a failure only
 * pays for what is missing. A file over 100 KB is refused (not written).
 * When all 13 files exist, set `VOICE_PREVIEWS_COMMITTED = true`
 * (`apps/builder/src/features/social-posts-ai/lib/voice-previews.ts`).
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { aiTextToSpeechVoiceTypes } from "../packages/flow-config/src/steps/ai-text-to-speech.ts"

// The voices are the text-to-speech step's own, never a copy of the list.
const VOICES = aiTextToSpeechVoiceTypes.options
const SENTENCE = "Xin chào, đây là giọng đọc cho video của bạn."
const MODEL = "gpt-4o-mini-tts"
const MAX_BYTES = 100 * 1024
const OUT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "../apps/builder/public/post-studio/voices",
)

const key = process.env.OPENAI_API_KEY
if (!key) {
  console.error("Set OPENAI_API_KEY to the development team's key.")
  process.exit(1)
}
mkdirSync(OUT_DIR, { recursive: true })

for (const voice of VOICES) {
  const file = join(OUT_DIR, `${voice}.mp3`)
  if (existsSync(file)) {
    console.log(`${voice}: exists, skipped`)
    continue
  }
  const response = await fetch("https://api.openai.com/v1/audio/speech", {
    body: JSON.stringify({
      input: SENTENCE,
      model: MODEL,
      response_format: "mp3",
      voice,
    }),
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    method: "POST",
  })
  if (!response.ok) {
    console.error(`${voice}: OpenAI answered ${response.status}`)
    process.exit(1)
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.byteLength > MAX_BYTES) {
    console.error(`${voice}: ${bytes.byteLength} bytes is over ${MAX_BYTES}`)
    process.exit(1)
  }
  writeFileSync(file, bytes)
  console.log(`${voice}: ${bytes.byteLength} bytes`)
}
