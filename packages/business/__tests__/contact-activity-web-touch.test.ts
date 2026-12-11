import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  error: vi.fn(),
  record: vi.fn(),
  resolve: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("../src/contact-activity/service", () => ({
  contactActivityService: { record: mocks.record },
}))
vi.mock("../src/contact-activity/text-reference", () => ({
  contactActivityTextReferenceService: { resolve: mocks.resolve },
}))
vi.mock("../src/logger", () => ({
  logger: { error: mocks.error, warn: mocks.warn },
}))

const { webTouchService } = await import("../src/contact-activity/web-touch")

const WORKSPACE = "11"
const PAGE = "https://example.com/pricing?utm_source=ads&gclid=1#top"

describe("webTouchService.resolve", () => {
  afterEach(() => {
    delete process.env.CONTACT_ACTIVITY_WRITES_ENABLED
  })

  beforeEach(() => {
    vi.resetAllMocks()
    mocks.resolve.mockImplementation(
      async ({ values }: { values: Array<{ referenceType: string }> }) =>
        values.map((value, index) => ({ ...value, id: `${index + 1}` })),
    )
  })

  test("resolves the canonical page and parameters to dictionary ids", async () => {
    expect(
      await webTouchService.resolve({ url: PAGE, workspaceId: WORKSPACE }),
    ).toEqual([
      { referenceId: "1", referenceType: "webPage" },
      { referenceId: "2", referenceType: "webParam" },
    ])
    expect(mocks.resolve).toHaveBeenCalledWith({
      values: [
        { referenceType: "webPage", value: "https://example.com/pricing" },
        { referenceType: "webParam", value: "utm_source=ads" },
      ],
      workspaceId: WORKSPACE,
    })
  })

  test.each([
    ["no URL", undefined],
    ["a URL that is not a page", "ftp://example.com/a"],
  ])("does no dictionary work for %s", async (_name, url) => {
    expect(
      await webTouchService.resolve({ url, workspaceId: WORKSPACE }),
    ).toEqual([])
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  test("does no dictionary work when the activity writes are switched off", async () => {
    process.env.CONTACT_ACTIVITY_WRITES_ENABLED = "false"

    expect(
      await webTouchService.resolve({ url: PAGE, workspaceId: WORKSPACE }),
    ).toEqual([])
    expect(
      await webTouchService.resolveForMessage({
        currentUrl: PAGE,
        previousUrl: undefined,
        wantFullSet: true,
        workspaceId: WORKSPACE,
      }),
    ).toEqual({ changed: [], full: [] })
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  test("yields nothing and logs when the dictionary fails, so the caller is never failed", async () => {
    mocks.resolve.mockRejectedValue(new Error("db down"))

    expect(
      await webTouchService.resolve({ url: PAGE, workspaceId: WORKSPACE }),
    ).toEqual([])
    expect(mocks.warn).toHaveBeenCalledTimes(1)
  })
})

describe("webTouchService.resolveForMessage, the changed set", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.resolve.mockResolvedValue([])
  })

  test.each([
    ["the same URL", PAGE, PAGE],
    [
      "a URL that differs only in dropped parts",
      "https://EXAMPLE.com/pricing?utm_source=ads&fbclid=2",
      PAGE,
    ],
    ["no current URL", undefined, PAGE],
  ])("reads and writes nothing for %s", async (_name, currentUrl, previousUrl) => {
    expect(
      await webTouchService.resolveForMessage({
        currentUrl,
        previousUrl,
        wantFullSet: false,
        workspaceId: WORKSPACE,
      }),
    ).toEqual({ changed: [], full: undefined })
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  test.each([
    ["another page", "https://example.com/contact", PAGE],
    ["another campaign", "https://example.com/pricing?utm_source=mail", PAGE],
    ["a first URL", PAGE, undefined],
    ["a first URL after a null", PAGE, null],
  ])("resolves the new set when it is %s", async (_name, currentUrl, previousUrl) => {
    await webTouchService.resolveForMessage({
      currentUrl,
      previousUrl,
      wantFullSet: false,
      workspaceId: WORKSPACE,
    })

    expect(mocks.resolve).toHaveBeenCalledTimes(1)
  })
})

describe("webTouchService.resolveForMessage", () => {
  const row = { id: "9", referenceType: "webPage" as const, value: "x" }
  const known = [{ referenceId: "5", referenceType: "webPage" as const }]
  const ref = (url: string, previousUrl: string | undefined, extra = {}) =>
    webTouchService.resolveForMessage({
      currentUrl: url,
      previousUrl,
      wantFullSet: true,
      workspaceId: WORKSPACE,
      ...extra,
    })

  beforeEach(() => {
    vi.resetAllMocks()
    mocks.resolve.mockResolvedValue([row])
  })

  test("a changed page is resolved once and serves both the visit and the origin", async () => {
    const { changed, full } = await ref("https://example.com/contact", PAGE)

    expect(mocks.resolve).toHaveBeenCalledTimes(1)
    expect(full).toBe(changed)
    expect(changed).toEqual([{ referenceId: "9", referenceType: "webPage" }])
  })

  test("an unchanged page records no visit and resolves once for the origin", async () => {
    const { changed, full } = await ref(PAGE, PAGE)

    expect(changed).toEqual([])
    expect(full).toEqual([{ referenceId: "9", referenceType: "webPage" }])
    expect(mocks.resolve).toHaveBeenCalledTimes(1)
  })

  test("a set the caller already resolved is reused with no dictionary read", async () => {
    const { changed, full } = await ref(PAGE, PAGE, { knownFullSet: known })

    expect(changed).toEqual([])
    expect(full).toBe(known)
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  test("without the full set requested an unchanged page costs nothing", async () => {
    const { changed, full } = await ref(PAGE, PAGE, { wantFullSet: false })

    expect(changed).toEqual([])
    expect(full).toBeUndefined()
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
})

describe("webTouchService.record", () => {
  const savepoint = { tag: "savepoint" }
  const transaction = vi.fn()
  const tx = { transaction } as never
  const input = {
    contactId: "5",
    occurredAt: new Date("2026-12-01T00:00:00Z"),
    references: [
      { referenceId: "1", referenceType: "webPage" as const },
      { referenceId: "2", referenceType: "webParam" as const },
    ],
    tx,
    workspaceId: WORKSPACE,
  }

  beforeEach(() => {
    vi.resetAllMocks()
    transaction.mockImplementation(async (callback) => callback(savepoint))
    mocks.record.mockResolvedValue(true)
  })

  test("records one webPageVisited per reference in a savepoint of the caller's transaction", async () => {
    await webTouchService.record(input)

    expect(mocks.record).toHaveBeenCalledWith({
      entries: [
        {
          activityType: "webPageVisited",
          contactId: "5",
          occurredAt: input.occurredAt,
          referenceId: "1",
          referenceType: "webPage",
        },
        {
          activityType: "webPageVisited",
          contactId: "5",
          occurredAt: input.occurredAt,
          referenceId: "2",
          referenceType: "webParam",
        },
      ],
      tx: savepoint,
      workspaceId: WORKSPACE,
    })
  })

  test("opens no savepoint for no references", async () => {
    await webTouchService.record({ ...input, references: [] })

    expect(transaction).not.toHaveBeenCalled()
  })

  test("logs and continues when the write fails, leaving the caller's transaction usable", async () => {
    transaction.mockRejectedValue(new Error("write failed"))

    await expect(webTouchService.record(input)).resolves.toBeUndefined()
    expect(mocks.error).toHaveBeenCalledTimes(1)
  })
})
