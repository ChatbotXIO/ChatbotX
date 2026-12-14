import { afterEach, describe, expect, test, vi } from "vitest"
import { receiveMessage } from "../src/handlers/message/incoming-message"

const buildCtx = () => ({
  auth: { secretText: "123:telegram-token" },
  storagePrefix: "workspace-1",
  mediaStoragePrefix: "public/telegram/ws-1/int-1/2026/10/06",
  uploader: { putObject: vi.fn().mockResolvedValue(undefined) },
})

const stubGetFileError = (status: number, description: string) => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      Response.json({ ok: false, error_code: status, description }, { status }),
    )
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

const videoMessagePayload = {
  update_id: 1,
  message: {
    message_id: 10,
    from: { id: 100, is_bot: false, first_name: "Ada" },
    chat: { id: 100, type: "private" },
    date: 1_765_440_000,
    caption: "Here is the recording",
    video: {
      file_id: "big-video",
      file_unique_id: "big-video-unique",
      file_size: 25 * 1024 * 1024,
      mime_type: "video/mp4",
    },
  },
}

describe("receiveMessage with a file getFile cannot serve", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test("keeps the message and its caption when the file is over the 20 MB getFile limit", async () => {
    const fetchMock = stubGetFileError(400, "Bad Request: file is too big")
    const testCtx = buildCtx()

    const result = await receiveMessage({
      ctx: testCtx as never,
      data: {
        integrationType: "telegram",
        integrationIdentifier: "123",
        payload: videoMessagePayload,
      },
    })

    expect(result.message?.text).toBe("Here is the recording")
    expect(result.message?.attachments).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(testCtx.uploader.putObject).not.toHaveBeenCalled()
  })

  test("still rejects on any other getFile error", async () => {
    stubGetFileError(401, "Unauthorized")

    await expect(
      receiveMessage({
        ctx: buildCtx() as never,
        data: {
          integrationType: "telegram",
          integrationIdentifier: "123",
          payload: videoMessagePayload,
        },
      }),
    ).rejects.toThrow("Unauthorized")
  })
})
