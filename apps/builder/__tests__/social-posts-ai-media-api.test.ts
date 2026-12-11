// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

type Handler = (args: {
  context: {
    workspace: { id: string; ownerId: string }
    apiToken: { id: string }
  }
  input: Record<string, unknown>
}) => Promise<unknown>

type Captured = {
  route: { method: string; path: string; description?: string }
  errors?: Record<string, { status: number; data?: unknown }>
  handler?: Handler
}

const h = vi.hoisted(() => {
  const captured: Captured[] = []
  const makeProcedure = (route: Captured["route"]) => {
    const record: Captured = { route }
    captured.push(record)
    const chain = {
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn((errors: Captured["errors"]) => {
        record.errors = errors
        return chain
      }),
      handler: vi.fn((fn: Handler) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }
  return {
    assertNotBlocked: vi.fn(),
    captured,
    cancel: vi.fn(),
    create: vi.fn(),
    get: vi.fn(),
    api: { route: vi.fn((route: Captured["route"]) => makeProcedure(route)) },
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope: () => h.api }))
vi.mock("@chatbotx.io/business", () => ({
  aiMediaJobService: { cancel: h.cancel, create: h.create, get: h.get },
}))
vi.mock("@/features/social-posts-ai/lib/generate-post-text", () => ({
  generatePostText: vi.fn(),
}))
vi.mock("@/lib/workspace-quota", () => ({
  assertWorkspaceNotBlocked: h.assertNotBlocked,
}))

await import("@/features/social-posts-ai/api/public")
const { createMediaRequest, mediaJobIdFields } = await import(
  "@/features/social-posts-ai/schema"
)
const errorHelper = await import("@/lib/orpc/orpc-error-helper")

const find = (method: string, path: string) => {
  const found = h.captured.find(
    (p) => p.route.method === method && p.route.path === path,
  )
  if (!found?.handler) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return { ...found, handler: found.handler }
}

const context = {
  apiToken: { id: "tok-1" },
  workspace: { id: "ws-1", ownerId: "owner-1" },
}
const scenes = (count: number) =>
  Array.from({ length: count }, () => ({ text: "Cold and creamy" }))

beforeEach(() => {
  vi.clearAllMocks()
  h.assertNotBlocked.mockResolvedValue(undefined)
})

describe("createMediaRequest", () => {
  test("3 to 6 scenes are accepted, with a library image or none", () => {
    expect(
      createMediaRequest.safeParse({ kind: "video", scenes: scenes(3) })
        .success,
    ).toBe(true)
    expect(
      createMediaRequest.safeParse({
        kind: "video",
        scenes: [...scenes(5), { mediaFileId: "123", text: "Come and try it" }],
      }).success,
    ).toBe(true)
  })

  test("a video is vertical, faded and captioned unless asked otherwise, and takes the 1:1 and 4:5 shapes", () => {
    const parse = (extra: object) =>
      createMediaRequest.safeParse({
        kind: "video",
        scenes: scenes(3),
        ...extra,
      })

    expect(parse({}).data).toMatchObject({
      aspect: "9:16",
      captions: true,
      transitions: true,
    })
    expect(parse({ aspect: "1:1" }).success).toBe(true)
    expect(
      parse({ aspect: "4:5", captions: false, transitions: false }).data,
    ).toMatchObject({ aspect: "4:5", captions: false, transitions: false })
    expect(parse({ aspect: "16:9" }).success).toBe(false)
  })

  // The schema only knows the highest value an operator may set (12); the
  // server's own most (6 by default) is enforced by the service (422), see
  // `ai-media-job-service.test.ts`. Changed from "7 scenes are refused".
  test("13 scenes, 2 scenes or a sentence of 121 characters are refused", () => {
    expect(
      createMediaRequest.safeParse({ kind: "video", scenes: scenes(13) })
        .success,
    ).toBe(false)
    expect(
      createMediaRequest.safeParse({ kind: "video", scenes: scenes(2) })
        .success,
    ).toBe(false)
    expect(
      createMediaRequest.safeParse({
        kind: "video",
        scenes: [{ text: "x".repeat(121) }, ...scenes(2)],
      }).success,
    ).toBe(false)
  })

  test("an agent needs to know nothing but the post text for an image, and the key is optional", () => {
    const parsed = createMediaRequest.parse({ kind: "image", text: "Sale" })

    expect(parsed).toMatchObject({ aspect: "1:1", kind: "image" })
    expect(parsed.idempotencyKey).toBeUndefined()
  })
})

describe("createMedia image style", () => {
  test.each([
    "studio",
    "lifestyle",
    "flatLay",
    "minimal",
    "seasonal",
  ])("takes the %s style, and none keeps today's request", (style) => {
    expect(
      createMediaRequest.parse({ kind: "image", style, text: "Sale" }),
    ).toMatchObject({ style })
    expect(
      createMediaRequest.parse({ kind: "image", text: "Sale" }),
    ).not.toHaveProperty("style")
  })

  test("takes up to 300 characters of direction and refuses more", () => {
    expect(
      createMediaRequest.safeParse({
        direction: "x".repeat(300),
        kind: "image",
        text: "Sale",
      }).success,
    ).toBe(true)
    expect(
      createMediaRequest.safeParse({
        direction: "x".repeat(301),
        kind: "image",
        text: "Sale",
      }).success,
    ).toBe(false)
  })

  test("refuses a style it does not know", () => {
    expect(
      createMediaRequest.safeParse({
        kind: "image",
        style: "neon",
        text: "Sale",
      }).success,
    ).toBe(false)
  })
})

describe("createMedia", () => {
  const procedure = find("POST", "/v1/posts/ai/media")

  test("queues the job for the API credential and returns its id", async () => {
    h.create.mockResolvedValue({ id: "job-1" })
    const input = createMediaRequest.parse({
      kind: "video",
      scenes: scenes(3),
    })

    await expect(procedure.handler({ context, input })).resolves.toEqual({
      id: "job-1",
    })

    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        // A token has no user: nobody to attribute the job to (`createdBy` is an FK).
        actorId: null,
        caller: "token:tok-1",
        kind: "video",
        workspaceId: "ws-1",
      }),
    )
  })

  test("an expired workspace is refused (402) before any job is made", async () => {
    h.assertNotBlocked.mockRejectedValue(
      Object.assign(new Error("expired"), { code: "workspaceBlocked" }),
    )

    await expect(
      procedure.handler({
        context,
        input: createMediaRequest.parse({ kind: "image", text: "Sale" }),
      }),
    ).rejects.toMatchObject({ code: "workspaceBlocked" })

    expect(h.assertNotBlocked).toHaveBeenCalledWith("owner-1")
    expect(h.create).not.toHaveBeenCalled()
  })

  test("declares the codes the service answers, the ones with a fix carrying data", () => {
    expect(procedure.errors).toMatchObject({
      mediaJobInProgress: { status: 409 },
      mediaKindUnavailable: { status: 501 },
      notFound: { status: 404 },
      workspaceBlocked: { status: 402 },
    })
    expect(procedure.errors?.mediaJobInProgress.data).toBeDefined()
    expect(errorHelper.STRUCTURED_ERROR_CODES.has("mediaJobInProgress")).toBe(
      true,
    )
    expect(errorHelper.STRUCTURED_ERROR_CODES.has("mediaKindUnavailable")).toBe(
      true,
    )
  })

  test("declares the AI video refusals the service throws, forwarding their fix", () => {
    expect(procedure.errors).toMatchObject({
      aiVideoDailyLimit: { status: 429 },
      aiVideoDisabled: { status: 409 },
      aiVideoNotConnected: { status: 409 },
      videoOptionUnsupported: { status: 422 },
    })
    for (const code of [
      "aiVideoDailyLimit",
      "aiVideoDisabled",
      "aiVideoNotConnected",
    ]) {
      expect(errorHelper.STRUCTURED_ERROR_CODES.has(code)).toBe(true)
    }
  })
})

describe("the error contracts of media", () => {
  test("a publish refused while files are optimized declares and forwards data.fileIds", () => {
    const declared =
      errorHelper.possibleErrorsOnChangingSocialPost.mediaProcessing
    expect(declared.status).toBe(409)
    expect(declared.data.parse({ fileIds: "1,2" })).toEqual({
      fileIds: "1,2",
    })
    expect(errorHelper.STRUCTURED_ERROR_CODES.has("mediaProcessing")).toBe(true)
  })

  test("the ElevenLabs voice list and a file retry declare their own refusals", () => {
    expect(errorHelper.possibleErrorsOnListingElevenLabsVoices).toMatchObject({
      elevenLabsKeyRejected: { status: 409 },
      elevenLabsUnavailable: { status: 502 },
    })
    expect(
      errorHelper.possibleErrorsOnRetryingMediaProcessing.mediaNotRetryable
        .status,
    ).toBe(409)
  })

  test("a media job id is a bigint id: anything else is a 400, never a database error", () => {
    expect(mediaJobIdFields.safeParse({ id: "12" }).success).toBe(true)
    expect(mediaJobIdFields.safeParse({ id: "job-1" }).success).toBe(false)
  })
})

describe("getMedia and cancelMedia", () => {
  test("read the job inside the token's workspace", async () => {
    h.get.mockResolvedValue({ id: "job-1", status: "running" })

    await find("GET", "/v1/posts/ai/media/{id}").handler({
      context,
      input: { id: "job-1" },
    })

    expect(h.get).toHaveBeenCalledWith({ id: "job-1", workspaceId: "ws-1" })
  })

  test("cancel runs even in an expired workspace (no block check) and says it cannot be undone", async () => {
    h.cancel.mockResolvedValue({ id: "job-1", status: "canceled" })
    const procedure = find("POST", "/v1/posts/ai/media/{id}/cancel")

    await procedure.handler({ context, input: { id: "job-1" } })

    expect(h.assertNotBlocked).not.toHaveBeenCalled()
    expect(h.cancel).toHaveBeenCalledWith({ id: "job-1", workspaceId: "ws-1" })
    expect(procedure.route.description).toContain("cannot be undone")
  })
})
