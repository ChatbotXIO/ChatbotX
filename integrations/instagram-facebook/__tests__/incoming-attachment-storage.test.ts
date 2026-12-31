import { beforeEach, describe, expect, test, vi } from "vitest"

// Channel-scoped storage key the received media must land under.
const CHANNEL_MEDIA_KEY = /^public\/instagram\/ws-1\/int-1\/2026\/10\/06\//
const WORKSPACE_MEDIA_KEY = /^public\/ws\/ws-1\/2026\/10\/06\//

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }))

// A host outside Meta goes through the checked download: it is public here and
// its pinned request is served by the stubbed global `fetch`.
vi.mock("@chatbotx.io/utils/net/ssrf-guard", () => ({
  checkSsrfSafety: async () => ({
    unsafe: false,
    resolvedIps: ["93.184.216.34"],
  }),
}))
vi.mock("@chatbotx.io/utils/net/pinned-fetch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/net/pinned-fetch")
  >()),
  pinnedGet: (input: {
    headers?: Record<string, string>
    signal?: AbortSignal
    url: string
  }) =>
    globalThis.fetch(input.url, {
      headers: input.headers,
      redirect: "manual",
      signal: input.signal,
    }),
}))

const { getMessageAttachmentEntity } = await import("../src/apis/attachment")

const buildCtx = (prefixes: {
  storagePrefix: string
  mediaStoragePrefix?: string
}) =>
  ({
    ...prefixes,
    auth: { tokens: { accessToken: "page-token" } },
    uploader: { putObject: vi.fn(async () => undefined) },
  }) as never

const attachment = {
  type: "file",
  payload: { url: "https://cdn.example/file.pdf" },
} as never

describe("instagram-facebook received attachment storage", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", mocks.fetch)
    mocks.fetch.mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-type": "application/pdf" },
      }),
    )
  })

  test("stores received media under the channel-scoped prefix", async () => {
    const result = await getMessageAttachmentEntity({
      ctx: buildCtx({
        storagePrefix: "public/ws/ws-1/2026/10/06",
        mediaStoragePrefix: "public/instagram/ws-1/int-1/2026/10/06",
      }),
      attachment,
    })

    expect(result?.originPath).toMatch(CHANNEL_MEDIA_KEY)
  })

  test("falls back to the workspace prefix when the context has no channel prefix", async () => {
    const result = await getMessageAttachmentEntity({
      ctx: buildCtx({ storagePrefix: "public/ws/ws-1/2026/10/06" }),
      attachment,
    })

    expect(result?.originPath).toMatch(WORKSPACE_MEDIA_KEY)
  })
})
