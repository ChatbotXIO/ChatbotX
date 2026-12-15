import { beforeEach, describe, expect, test, vi } from "vitest"

const mockGetWithHeaders = vi.hoisted(() => vi.fn())

vi.mock("../src/lib/http-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/http-client")>()
  return {
    ...actual,
    facebookCoexistGraphClient: { getWithHeaders: mockGetWithHeaders },
  }
})

const { isSharesRequestRejected, listMessages } = await import(
  "../src/apis/sync"
)
const { MessengerAPIException } = await import("../src/exception")

const MESSAGE_FIELDS =
  "id,message,from,created_time,attachments{id,name,mime_type,size,image_data,video_data,file_url,generic_template}"

const requestOf = () =>
  mockGetWithHeaders.mock.calls[0] as [
    string,
    { searchParams: Record<string, string> },
  ]

describe("listMessages request", () => {
  beforeEach(() => {
    mockGetWithHeaders.mockReset()
    mockGetWithHeaders.mockResolvedValue({
      data: { data: [] },
      headers: new Headers(),
    })
  })

  test("without shares it is exactly today's request: no shares, no locale", async () => {
    await listMessages({ conversationId: "t_1", accessToken: "token" })

    const [, options] = requestOf()
    expect(options.searchParams).toEqual({
      fields: MESSAGE_FIELDS,
      limit: "499",
    })
  })

  test("with shares it adds the shares edge and locale en_US to the same request", async () => {
    await listMessages({
      conversationId: "t_1",
      accessToken: "token",
      after: "cursor-1",
      withShares: true,
    })

    const [endpoint, options] = requestOf()
    expect(endpoint).toBe("v23.0/t_1/messages")
    expect(options.searchParams).toEqual({
      fields: `${MESSAGE_FIELDS},shares.limit(10){description,id,link,name}`,
      locale: "en_US",
      limit: "499",
      after: "cursor-1",
    })
    expect(options.searchParams.fields).not.toContain("template,")
  })
})

describe("isSharesRequestRejected", () => {
  const graphError = (code: number | string) =>
    new MessengerAPIException("Graph error", 500, code)

  test.each([1, 2, "1"])("is true for Graph code %j", (code) => {
    expect(isSharesRequestRejected(graphError(code))).toBe(true)
  })

  test.each([
    4, 190, 200, 613,
  ])("is false for Graph code %j (token, permission, rate limit)", (code) => {
    expect(isSharesRequestRejected(graphError(code))).toBe(false)
  })

  test("is false for an error that is not a Messenger API error", () => {
    expect(isSharesRequestRejected(new Error("boom"))).toBe(false)
  })
})
