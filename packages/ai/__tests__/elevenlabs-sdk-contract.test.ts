import { createElevenLabs } from "@ai-sdk/elevenlabs"
import { APICallError, generateSpeech } from "ai"
import { describe, expect, test, vi } from "vitest"

/** What the real SDK sends and throws, against a fetch that never leaves the process. */
describe("@ai-sdk/elevenlabs speech", () => {
  test("posts to the voice's text-to-speech route with the key header, and returns the audio bytes", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          headers: { "content-type": "audio/mpeg" },
        }),
    )
    const model = createElevenLabs({ apiKey: "xi-test", fetch }).speech(
      "eleven_flash_v2_5",
    )

    const result = await generateSpeech({
      maxRetries: 0,
      model,
      text: "Xin chào",
      voice: "voice-123",
    })

    const [url, init] = fetch.mock.calls[0] as unknown as [
      string,
      { body: string; headers: Record<string, string> },
    ]
    expect(url).toContain("/v1/text-to-speech/voice-123")
    expect(new Headers(init.headers).get("xi-api-key")).toBe("xi-test")
    expect(JSON.parse(init.body)).toMatchObject({
      model_id: "eleven_flash_v2_5",
      text: "Xin chào",
    })
    expect(result.audio.uint8Array).toEqual(new Uint8Array([1, 2, 3]))
  })

  test("a failed call throws an APICallError carrying the status and the body the error mapping reads", async () => {
    const body = JSON.stringify({ detail: { code: "voice_not_found" } })
    const fetch = vi.fn(async () => new Response(body, { status: 404 }))
    const model = createElevenLabs({ apiKey: "xi-test", fetch }).speech(
      "eleven_v3",
    )

    const error = await generateSpeech({
      maxRetries: 0,
      model,
      text: "Hi",
      voice: "gone",
    }).catch((err: unknown) => err)

    expect(APICallError.isInstance(error)).toBe(true)
    expect(error).toMatchObject({ responseBody: body, statusCode: 404 })
  })
})
