import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const postFormData = vi.fn()
const post = vi.fn()

vi.mock("../src/lib/http-client", () => ({
  createTelegramClient: () => ({ postFormData, post }),
}))

const { sendTelegramVideoNote, sendTelegramVoice } = await import(
  "../src/apis/bot"
)
const { TELEGRAM_UPLOAD_MAX_BYTES } = await import("../src/lib/upload-file")
const { mapToChannelError } = await import("../src/lib/error-mapper")
const { ChannelErrorCategory } = await import("@chatbotx.io/sdk")

const auth = { secretText: "tok" }

const fileResponse = (bytes: number, headers: Record<string, string> = {}) =>
  new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { "content-type": "video/mp4", ...headers },
  })

beforeEach(() => {
  postFormData.mockResolvedValue({ ok: true, result: { message_id: 42 } })
})

afterEach(() => {
  vi.restoreAllMocks()
  postFormData.mockReset()
  post.mockReset()
})

describe("video notes and voice messages are uploaded, never sent by URL", () => {
  test("a video note downloads the file and posts it as multipart", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(fileResponse(10))

    const id = await sendTelegramVideoNote(auth, {
      chat_id: "200",
      video_note: "https://cdn.example.com/media/round.mp4",
      business_connection_id: "conn-1",
      reply_markup: {
        inline_keyboard: [[{ text: "Yes", callback_data: "y" }]],
      },
    })

    expect(id).toBe(42)
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://cdn.example.com/media/round.mp4",
      expect.any(Object),
    )
    expect(post).not.toHaveBeenCalled()
    const [endpoint, form] = postFormData.mock.calls[0] as [string, FormData]
    expect(endpoint).toBe("sendVideoNote")
    expect(form.get("chat_id")).toBe("200")
    expect(form.get("business_connection_id")).toBe("conn-1")
    expect(JSON.parse(form.get("reply_markup") as string)).toEqual({
      inline_keyboard: [[{ text: "Yes", callback_data: "y" }]],
    })
    const file = form.get("video_note") as File
    expect(file).toBeInstanceOf(Blob)
    expect(file.name).toBe("round.mp4")
    expect(file.size).toBe(10)
  })

  test("a voice message is uploaded under the voice field", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      fileResponse(5, { "content-type": "audio/ogg" }),
    )
    await sendTelegramVoice(auth, {
      chat_id: "200",
      voice: "https://cdn.example.com/a.ogg",
    })
    const [endpoint, form] = postFormData.mock.calls[0] as [string, FormData]
    expect(endpoint).toBe("sendVoice")
    expect(form.get("voice")).toBeInstanceOf(Blob)
    expect(form.has("business_connection_id")).toBe(false)
  })

  test("a download error fails the send without calling Telegram", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("nope", { status: 404 }),
    )
    await expect(
      sendTelegramVoice(auth, { chat_id: "200", voice: "https://x/a.ogg" }),
    ).rejects.toThrow()
    expect(postFormData).not.toHaveBeenCalled()
  })

  test("an unreachable media host is a temporary (network) failure", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new TypeError("fetch failed"),
    )
    const error = await sendTelegramVoice(auth, {
      chat_id: "200",
      voice: "https://x/a.ogg",
    }).catch((caught: unknown) => caught)
    expect(mapToChannelError(error).category).toBe(
      ChannelErrorCategory.NETWORK_ERROR,
    )
  })

  test("a missing media file is a bad payload, not a network failure", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("gone", { status: 404 }),
    )
    const error = await sendTelegramVoice(auth, {
      chat_id: "200",
      voice: "https://x/a.ogg",
    }).catch((caught: unknown) => caught)
    expect(mapToChannelError(error).category).toBe(
      ChannelErrorCategory.PAYLOAD_INVALID,
    )
  })

  test("a file over Telegram's upload limit is refused before uploading", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      fileResponse(1, {
        "content-length": String(TELEGRAM_UPLOAD_MAX_BYTES + 1),
      }),
    )
    await expect(
      sendTelegramVideoNote(auth, {
        chat_id: "200",
        video_note: "https://x/big.mp4",
      }),
    ).rejects.toThrow()
    expect(postFormData).not.toHaveBeenCalled()
  })
})
