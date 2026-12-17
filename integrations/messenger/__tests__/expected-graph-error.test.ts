import { HttpResponse, http } from "msw"
import { setupServer } from "msw/node"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"

vi.mock("../src/lib/logger", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

import { fetchFacebookPostAuthorPictureUrl } from "../src/apis/post-author-picture"
import { getUserProfile } from "../src/apis/user"
import type { ChannelErrorSource } from "../src/exception"
import { facebookGraphClient } from "../src/lib/http-client"
import { logger } from "../src/lib/logger"

// The real HTTP client runs here: it logs and wraps a Graph error before the
// caller can handle it, which a mocked client cannot show.
const NODE_URL = "https://graph.facebook.com/v23.0/node-1"

const server = setupServer()

const graphError = (code: number, message: string) =>
  HttpResponse.json(
    { error: { code, message, type: "OAuthException" } },
    { status: 400 },
  )

const requestedFields = (request: Request): string =>
  new URL(request.url).searchParams.get("fields") ?? ""

beforeAll(() => server.listen({ onUnhandledRequest: "error" }))
beforeEach(() => vi.clearAllMocks())
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

describe("isExpectedError", () => {
  const isRefusedField = ({ code }: ChannelErrorSource) => code === 100
  const options = { isExpectedError: isRefusedField }
  const path = "v23.0/node-1"

  test.each([
    ["get", () => facebookGraphClient.get(path, options)],
    ["getWithHeaders", () => facebookGraphClient.getWithHeaders(path, options)],
    ["post", () => facebookGraphClient.post(path, options)],
    [
      "postWithHeaders",
      () => facebookGraphClient.postWithHeaders(path, options),
    ],
    ["delete", () => facebookGraphClient.delete(path, options)],
  ])("%s still throws a matching error but logs it at debug", async (_, send) => {
    server.use(http.all(NODE_URL, () => graphError(100, "Refused field")))

    await expect(send()).rejects.toMatchObject({ code: 100 })

    expect(logger.debug).toHaveBeenCalledTimes(1)
    expect(logger.error).not.toHaveBeenCalled()
  })

  test("an error that does not match is logged as an error", async () => {
    server.use(http.get(NODE_URL, () => graphError(190, "Invalid token")))

    await expect(facebookGraphClient.get(path, options)).rejects.toMatchObject({
      code: 190,
    })

    expect(logger.error).toHaveBeenCalledTimes(1)
  })
})

test("an App post creator gets its logo without an error log", async () => {
  const logoUrl = "https://scontent.fbcdn.net/app.png"
  server.use(
    http.get(NODE_URL, ({ request }) =>
      requestedFields(request) === "logo_url"
        ? HttpResponse.json({ logo_url: logoUrl })
        : graphError(12, "(#12) Application picture edge is deprecated"),
    ),
  )

  await expect(
    fetchFacebookPostAuthorPictureUrl({
      accessToken: "TOKEN",
      authorId: "node-1",
      version: "v23.0",
    }),
  ).resolves.toBe(logoUrl)

  expect(logger.error).not.toHaveBeenCalled()
})

test("a Page commenter gets the Page name without an error log", async () => {
  server.use(
    http.get(NODE_URL, ({ request }) =>
      requestedFields(request).includes("first_name")
        ? graphError(
            100,
            "(#100) Tried accessing nonexisting field (first_name) on node type (Page)",
          )
        : HttpResponse.json({ id: "node-1", name: "Other Page" }),
    ),
  )

  await expect(
    getUserProfile({
      data: { sourceId: "node-1", includeAvatar: false },
      ctx: {
        auth: {
          metadata: { version: "v23.0" },
          tokens: { accessToken: "TOKEN" },
        },
      },
    } as never),
  ).resolves.toMatchObject({ firstName: "Other Page" })

  expect(logger.error).not.toHaveBeenCalled()
})
