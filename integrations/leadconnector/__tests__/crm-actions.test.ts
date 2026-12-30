import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { CrmCall } from "../src/crm-actions"
import { runCrmCall } from "../src/crm-client"
import { json, mockHttp, type RecordedCall } from "./helpers"

const logger = vi.hoisted(() => ({ warn: vi.fn() }))
vi.mock("../src/logger", () => ({ leadConnectorLogger: logger }))

const TOKEN = "secret-access-token"

beforeEach(() => {
  logger.warn.mockClear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const run = (call: CrmCall) => runCrmCall(TOKEN, call)

const bodyOf = (call: RecordedCall | undefined) =>
  call?.body ? JSON.parse(call.body) : undefined

const CUSTOM_FIELDS = [{ id: "cf1", fieldValue: "a" }]

const CONTACT = {
  firstName: "Jane",
  lastName: "Doe",
  name: "Jane Doe",
  email: "jane@example.test",
  phone: "+15550100",
  address1: "1 Main St",
  city: "Austin",
  state: "TX",
  postalCode: "78701",
  country: "US",
  website: "https://example.test",
  customFields: CUSTOM_FIELDS,
}

const OPPORTUNITY = {
  pipelineId: "p1",
  pipelineStageId: "s1",
  name: "Deal",
  status: "open" as const,
  contactId: "c1",
  assignedTo: "u1",
  monetaryValue: 12.5,
  customFields: CUSTOM_FIELDS,
}

type RequestCase = {
  call: CrmCall
  route: string
  query?: Record<string, string>
  body?: unknown
}

const REQUESTS: RequestCase[] = [
  {
    call: { action: "searchContacts", query: "jane", limit: 5 },
    route: "POST /contacts/search",
    body: { query: "jane", pageLimit: 5 },
  },
  {
    call: {
      action: "searchDuplicateContact",
      email: "jane@example.test",
      phone: "+15550100",
    },
    route: "GET /contacts/search/duplicate",
    query: { email: "jane@example.test", number: "+15550100" },
  },
  {
    call: { action: "searchDuplicateContact", phone: "+15550100" },
    route: "GET /contacts/search/duplicate",
    query: { number: "+15550100" },
  },
  {
    call: { action: "getContact", contactId: "c1" },
    route: "GET /contacts/c1",
  },
  {
    call: {
      action: "createContact",
      contact: { ...CONTACT, tags: ["vip"] },
    },
    route: "POST /contacts",
    body: { ...CONTACT, tags: ["vip"] },
  },
  {
    call: { action: "updateContact", contactId: "c1", contact: CONTACT },
    route: "PATCH /contacts/c1",
    body: CONTACT,
  },
  {
    call: {
      action: "upsertContact",
      contact: { email: "jane@example.test", tags: [], customFields: [] },
    },
    route: "POST /contacts/upsert",
    body: { email: "jane@example.test" },
  },
  {
    call: { action: "deleteContact", contactId: "c1" },
    route: "DELETE /contacts/c1",
  },
  {
    call: {
      action: "searchOpportunities",
      filters: {
        assignedTo: "u1",
        contactId: "c1",
        status: "all",
        pipelineId: "p1",
        pipelineStageId: "s1",
        query: "deal",
        campaignId: "m1",
        country: "US",
        getCalendarEvents: false,
        limit: 1,
      },
    },
    route: "GET /opportunities/search",
    query: {
      assignedTo: "u1",
      contactId: "c1",
      status: "all",
      pipelineId: "p1",
      pipelineStageId: "s1",
      query: "deal",
      campaignId: "m1",
      country: "US",
      getCalendarEvents: "false",
      limit: "1",
    },
  },
  {
    call: { action: "searchOpportunities", filters: { limit: 20 } },
    route: "GET /opportunities/search",
    query: { limit: "20" },
  },
  {
    call: { action: "getPipelines" },
    route: "GET /opportunities/pipelines",
  },
  {
    call: { action: "getOpportunity", opportunityId: "o1" },
    route: "GET /opportunities/o1",
  },
  {
    call: { action: "createOpportunity", opportunity: OPPORTUNITY },
    route: "POST /opportunities/",
    body: OPPORTUNITY,
  },
  {
    call: {
      action: "updateOpportunity",
      opportunityId: "o1",
      opportunity: { name: "Deal", monetaryValue: 0 },
    },
    route: "PUT /opportunities/o1",
    body: { name: "Deal", monetaryValue: 0 },
  },
  {
    call: {
      action: "upsertOpportunity",
      opportunity: { pipelineId: "p1", contactId: "c1" },
    },
    route: "POST /opportunities/upsert",
    body: { pipelineId: "p1", contactId: "c1" },
  },
  {
    call: { action: "deleteOpportunity", opportunityId: "o1" },
    route: "DELETE /opportunities/o1",
  },
  {
    call: {
      action: "updateOpportunityStatus",
      opportunityId: "o1",
      status: "won",
    },
    route: "PUT /opportunities/o1/status",
    body: { status: "won" },
  },
]

describe("runCrmCall requests", () => {
  test.each(REQUESTS)("$call.action sends $route", async (expected) => {
    const http = mockHttp({
      [expected.route]: [() => json({ traceId: "t1" })],
    })

    const result = await run(expected.call)

    expect(result).toMatchObject({
      ok: true,
      statusCode: 200,
      body: { traceId: "t1" },
    })
    expect(result.errorMessage).toBeUndefined()
    expect(http.paths()).toEqual([expected.route])
    const [sent] = http.calls
    expect(sent?.url.origin).toBe("https://services.leadconnectorhq.com")
    expect(sent?.headers.get("Version")).toBe("v4")
    expect(sent?.headers.get("Authorization")).toBe(`Bearer ${TOKEN}`)
    expect(sent?.headers.get("Accept")).toBe("application/json")
    expect(Object.fromEntries(sent?.url.searchParams ?? [])).toEqual(
      expected.query ?? {},
    )
    expect(bodyOf(sent)).toEqual(expected.body)
  })

  test("never follows a redirect", async () => {
    const redirects: string[] = []
    vi.stubGlobal("fetch", (input: Request) => {
      redirects.push(input.redirect)
      return Promise.resolve(Response.redirect("https://elsewhere.test/", 302))
    })

    const result = await run({ action: "getPipelines" })

    expect(redirects).toEqual(["manual"])
    expect(result).toMatchObject({
      ok: false,
      statusCode: 302,
      errorMessage: "The CRM returned an error (HTTP 302)",
    })
  })
})

const saved = {
  new: false,
  contact: { id: "c1", tags: ["old"] },
  traceId: "t1",
}
const tagged = { tags: ["old", "vip"], tagsAdded: ["vip"], traceId: "t2" }

describe("runCrmCall tags", () => {
  test.each([
    {
      call: {
        action: "updateContact",
        contactId: "c1",
        contact: { city: "Austin", tags: ["vip"] },
      } as CrmCall,
      save: "PATCH /contacts/c1",
      body: { city: "Austin" },
      status: 200,
    },
    {
      call: {
        action: "upsertContact",
        contact: { email: "jane@example.test", tags: ["vip"] },
      } as CrmCall,
      save: "POST /contacts/upsert",
      body: { email: "jane@example.test" },
      status: 201,
    },
  ])("$call.action saves without tags, then adds them", async (expected) => {
    const http = mockHttp({
      [expected.save]: [() => json(saved, expected.status)],
      "POST /contacts/c1/tags": [() => json(tagged, 201)],
    })

    const result = await run(expected.call)

    expect(http.paths()).toEqual([expected.save, "POST /contacts/c1/tags"])
    expect(bodyOf(http.calls[0])).toEqual(expected.body)
    expect(bodyOf(http.calls[1])).toEqual({ tags: ["vip"] })
    expect(result).toEqual({
      ok: true,
      statusCode: expected.status,
      durationMs: expect.any(Number),
      body: { ...saved, contact: { id: "c1", tags: ["old", "vip"] } },
    })
  })

  const onlyTags: CrmCall = {
    action: "updateContact",
    contactId: "c1",
    contact: { tags: ["vip"], customFields: [] },
  }

  test("update with only tags adds them, then reads the contact", async () => {
    const http = mockHttp({
      "POST /contacts/c1/tags": [() => json(tagged, 201)],
      "GET /contacts/c1": [
        () => json({ contact: { id: "c1", city: "Austin", tags: ["old"] } }),
      ],
    })

    const result = await run(onlyTags)

    expect(http.paths()).toEqual(["POST /contacts/c1/tags", "GET /contacts/c1"])
    expect(result).toMatchObject({ ok: true, statusCode: 200 })
    expect(result.body).toEqual({
      contact: { id: "c1", city: "Austin", tags: ["old", "vip"] },
    })
  })

  test("update with only tags is a plain failure when adding them fails", async () => {
    const http = mockHttp({
      "POST /contacts/c1/tags": [
        () => json({ error: { message: "Bad tags" } }, 422),
      ],
    })

    const result = await run(onlyTags)

    expect(http.paths()).toEqual(["POST /contacts/c1/tags"])
    expect(result).toMatchObject({
      ok: false,
      statusCode: 422,
      errorMessage: "Bad tags",
      body: { error: { message: "Bad tags" } },
    })
    expect(result.partial).toBeUndefined()
  })

  test("says the tags were added when the contact cannot then be read", async () => {
    mockHttp({
      "POST /contacts/c1/tags": [() => json(tagged, 201)],
      "GET /contacts/c1": [() => json({ error: { message: "Gone" } }, 404)],
    })

    const result = await run(onlyTags)

    expect(result).toMatchObject({
      ok: false,
      statusCode: 404,
      errorMessage: "The tags were added, but the contact could not be read",
      errorDetails: { code: "tagsAddedNotRead" },
      body: { error: { message: "Gone" } },
    })
    expect(result.partial).toBeUndefined()
  })

  test("reports a saved contact whose tags were not added", async () => {
    mockHttp({
      "POST /contacts/upsert": [() => json(saved, 201)],
      "POST /contacts/c1/tags": [
        () => json({ error: { message: "Bad tags" } }, 422),
      ],
    })

    const result = await run({
      action: "upsertContact",
      contact: { email: "jane@example.test", tags: ["vip"] },
    })

    expect(result).toMatchObject({
      ok: false,
      statusCode: 422,
      errorMessage: "Bad tags",
      partial: "tagsNotAdded",
      body: saved,
    })
    expect(logger.warn).toHaveBeenCalledWith(
      { action: "upsertContact", status: 422, kind: "rejected" },
      expect.any(String),
    )
  })

  test("does not add tags when the save fails", async () => {
    const http = mockHttp({
      "PATCH /contacts/c1": [() => json({ error: { message: "No" } }, 404)],
    })

    const result = await run({
      action: "updateContact",
      contactId: "c1",
      contact: { city: "Austin", tags: ["vip"] },
    })

    expect(http.paths()).toEqual(["PATCH /contacts/c1"])
    expect(result.partial).toBeUndefined()
  })
})

const CREATES: CrmCall[] = [
  { action: "createContact", contact: { email: "jane@example.test" } },
  {
    action: "createOpportunity",
    opportunity: { pipelineId: "p1", name: "Deal", status: "open" },
  },
]
const createRoute = (call: CrmCall) =>
  call.action === "createContact" ? "POST /contacts" : "POST /opportunities/"

const GET: CrmCall = { action: "getContact", contactId: "c1" }

/** A `fetch` that never answers until the request is aborted. */
const hangingFetch = () => {
  const attempts: number[] = []
  vi.stubGlobal("fetch", (input: Request) => {
    attempts.push(Date.now())
    return new Promise((_resolve, reject) => {
      input.signal.addEventListener("abort", () => reject(input.signal.reason))
    })
  })
  return attempts
}

const settle = async <T>(promise: Promise<T>) => {
  await vi.runAllTimersAsync()
  return await promise
}

describe("runCrmCall retries", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  test.each([
    ...CREATES,
    GET,
  ])("retries 429 twice for $action", async (call) => {
    const route = call === GET ? "GET /contacts/c1" : createRoute(call)
    const http = mockHttp({
      [route]: [() => json({ message: "Too many requests" }, 429)],
    })

    const result = await settle(run(call))

    expect(http.calls).toHaveLength(3)
    expect(result).toMatchObject({
      ok: false,
      statusCode: 429,
      errorMessage: "Too many requests",
      durationMs: 4000,
    })
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith(
      { action: call.action, status: 429, kind: "rate_limited" },
      expect.any(String),
    )
  })

  test("retries a 503 and returns the answer that follows", async () => {
    const http = mockHttp({
      "GET /contacts/c1": [
        () => json({}, 503),
        () => json({ contact: { id: "c1" } }),
      ],
    })

    const result = await settle(run(GET))

    expect(http.calls).toHaveLength(2)
    expect(result).toMatchObject({ ok: true, statusCode: 200 })
  })

  test("retries a network error", async () => {
    const http = mockHttp({
      "GET /contacts/c1": [
        () => Promise.reject(new TypeError(`fetch failed ${TOKEN}`)),
      ],
    })

    const result = await settle(run(GET))

    expect(http.calls).toHaveLength(3)
    expect(result).toEqual({
      ok: false,
      statusCode: null,
      durationMs: 4000,
      body: undefined,
      errorMessage: "The CRM could not be reached",
      errorDetails: { code: "unreachable" },
    })
  })

  test.each(CREATES)("does not retry a 503 on $action", async (call) => {
    const http = mockHttp({ [createRoute(call)]: [() => json({}, 503)] })

    const result = await settle(run(call))

    expect(http.calls).toHaveLength(1)
    expect(result.statusCode).toBe(503)
  })

  test.each(CREATES)("does not retry a timeout on $action", async (call) => {
    const attempts = hangingFetch()

    const result = await settle(run(call))

    expect(attempts).toHaveLength(1)
    expect(result).toMatchObject({
      ok: false,
      statusCode: null,
      durationMs: 10_000,
      errorMessage:
        "The CRM did not answer in time; the change may have been saved",
      errorDetails: { code: "timeoutWrite" },
    })
  })

  test("stops after 30 seconds, retries included", async () => {
    const attempts = hangingFetch()

    const result = await settle(run(GET))

    expect(attempts).toHaveLength(3)
    expect(result).toMatchObject({ ok: false, durationMs: 30_000 })
  })

  test("shares the retries and the 30 seconds with the tag call", async () => {
    const slow = (status: number, body: unknown) => () =>
      new Promise<Response>((resolve) => {
        setTimeout(() => resolve(json(body, status)), 7000)
      })
    const http = mockHttp({
      "POST /contacts/upsert": [slow(503, {}), slow(503, {}), slow(201, saved)],
      "POST /contacts/c1/tags": [() => json({}, 503)],
    })

    const result = await settle(
      run({
        action: "upsertContact",
        contact: { email: "jane@example.test", tags: ["vip"] },
      }),
    )

    // Both retries went on the save, so the tag call is tried once.
    expect(http.paths()).toEqual([
      "POST /contacts/upsert",
      "POST /contacts/upsert",
      "POST /contacts/upsert",
      "POST /contacts/c1/tags",
    ])
    expect(result).toMatchObject({ ok: false, partial: "tagsNotAdded" })
    expect(result.durationMs).toBeLessThanOrEqual(30_000)
  })

  test("gives the tag call only the time that is left", async () => {
    vi.stubGlobal("fetch", (input: Request) => {
      if (input.url.endsWith("/tags")) {
        return new Promise((_resolve, reject) => {
          input.signal.addEventListener("abort", () =>
            reject(input.signal.reason),
          )
        })
      }
      return Promise.resolve(json(saved, 201))
    })

    const result = await settle(
      run({
        action: "upsertContact",
        contact: { email: "jane@example.test", tags: ["vip"] },
      }),
    )

    expect(result).toMatchObject({
      ok: false,
      statusCode: null,
      partial: "tagsNotAdded",
      durationMs: 30_000,
      body: saved,
    })
  })

  test("does not retry a rejected request", async () => {
    const http = mockHttp({ "GET /contacts/c1": [() => json({}, 401)] })

    const result = await settle(run(GET))

    expect(http.calls).toHaveLength(1)
    expect(result.errorMessage).toBe("The CRM returned an error (HTTP 401)")
  })
})

const DELETES: { call: CrmCall; route: string }[] = [
  {
    call: { action: "deleteContact", contactId: "c1" },
    route: "DELETE /contacts/c1",
  },
  {
    call: { action: "deleteOpportunity", opportunityId: "o1" },
    route: "DELETE /opportunities/o1",
  },
]

describe.each(DELETES)("runCrmCall retried $call.action", ({ call, route }) => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  const notFound = () => json({ message: "Not found" }, 404)
  const unavailable = () => json({}, 503)
  const rateLimited = () => json({}, 429)

  test.each([
    { name: "a 503", answers: [unavailable, notFound] },
    {
      name: "a network error",
      answers: [() => Promise.reject(new TypeError("reset")), notFound],
    },
    { name: "a 503 and a 429", answers: [unavailable, rateLimited, notFound] },
  ])("is done when nothing is found after $name", async ({ answers }) => {
    const http = mockHttp({ [route]: answers })

    const result = await settle(run(call))

    expect(http.calls).toHaveLength(answers.length)
    expect(result).toEqual({
      ok: true,
      statusCode: 404,
      durationMs: expect.any(Number),
      body: { success: true },
    })
    expect(logger.warn).not.toHaveBeenCalled()
  })

  test("is done when nothing is found after a timeout", async () => {
    let attempts = 0
    vi.stubGlobal("fetch", (input: Request) => {
      attempts += 1
      if (attempts > 1) {
        return Promise.resolve(notFound())
      }
      return new Promise((_resolve, reject) => {
        input.signal.addEventListener("abort", () =>
          reject(input.signal.reason),
        )
      })
    })

    const result = await settle(run(call))

    expect(attempts).toBe(2)
    expect(result).toMatchObject({ ok: true, body: { success: true } })
  })

  test.each([
    { name: "on the first attempt", answers: [notFound] },
    { name: "after a 429", answers: [rateLimited, notFound] },
  ])("fails when nothing is found $name", async ({ answers }) => {
    const http = mockHttp({ [route]: answers })

    const result = await settle(run(call))

    expect(http.calls).toHaveLength(answers.length)
    expect(result).toMatchObject({
      ok: false,
      statusCode: 404,
      errorMessage: "Not found",
      body: { message: "Not found" },
    })
  })
})

test("a retried read that finds nothing still fails", async () => {
  vi.useFakeTimers()
  mockHttp({
    "GET /contacts/c1": [() => json({}, 503), () => json({}, 404)],
  })

  const result = await settle(run(GET))

  expect(result).toMatchObject({ ok: false, statusCode: 404 })
})

const UNREADABLE = "The CRM returned an unreadable response"
const UNREADABLE_WRITE = `${UNREADABLE}; the change may have been saved`

/** Answers the status, then never delivers the rest of the body. */
const lostBody = {
  /** Fails while the body is read. */
  "a body that breaks": (status: number) => () =>
    new Response(
      new ReadableStream({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode('{"contact":'))
        },
        pull: (controller) => {
          controller.error(new TypeError(`terminated ${TOKEN}`))
        },
      }),
      { status },
    ),
  /** Hangs until the request is aborted. */
  "a body that stalls": (status: number) => (signal: AbortSignal) =>
    new Response(
      new ReadableStream({
        start: (controller) => {
          signal.addEventListener("abort", () =>
            controller.error(signal.reason),
          )
        },
      }),
      { status },
    ),
}

describe.each(
  Object.entries(lostBody),
)("runCrmCall with %s after the headers", (_name, lost) => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  /** Answers in order; the last one repeats. */
  const answer = (...responses: ((signal: AbortSignal) => Response)[]) => {
    const sent: string[] = []
    vi.stubGlobal("fetch", (input: Request) => {
      const next = responses[Math.min(sent.length, responses.length - 1)]
      sent.push(`${input.method} ${new URL(input.url).pathname}`)
      return Promise.resolve(next?.(input.signal))
    })
    return sent
  }

  test.each([302, 404, 422])("a %i is a definite failure", async (status) => {
    const sent = answer(lost(status))

    const result = await settle(run(GET))

    expect(sent).toHaveLength(1)
    expect(result).toMatchObject({
      ok: false,
      statusCode: status,
      body: undefined,
      errorMessage: `The CRM returned an error (HTTP ${status})`,
      errorDetails: { code: "httpError", httpStatus: status },
    })
    expect(logger.warn).toHaveBeenCalledWith(
      { action: GET.action, status, kind: "rejected" },
      expect.any(String),
    )
  })

  test.each(DELETES)("a first 404 never makes $call.action done", async ({
    call,
  }) => {
    const sent = answer(lost(404))

    const result = await settle(run(call))

    expect(sent).toHaveLength(1)
    expect(result).toMatchObject({ ok: false, statusCode: 404 })
  })

  test("a 429 is retried, even for a create", async () => {
    const sent = answer(lost(429), () => json({ contact: { id: "c1" } }, 201))

    const result = await settle(run(CREATES[0] as CrmCall))

    expect(sent).toHaveLength(2)
    expect(result).toMatchObject({ ok: true, statusCode: 201 })
  })

  test("a 503 stays uncertain and keeps its status", async () => {
    const sent = answer(lost(503))

    const result = await settle(run(GET))

    expect(sent).toHaveLength(3)
    expect(result).toMatchObject({
      statusCode: 503,
      errorMessage: "The CRM returned an error (HTTP 503)",
    })
  })

  test.each(
    CREATES,
  )("a 201 to $action is not repeated and may have been saved", async (call) => {
    const sent = answer(lost(201))

    const result = await settle(run(call))

    expect(sent).toHaveLength(1)
    expect(result).toMatchObject({
      ok: false,
      statusCode: 201,
      body: undefined,
      errorMessage: UNREADABLE_WRITE,
    })
    expect(logger.warn).toHaveBeenCalledWith(
      { action: call.action, status: 201, kind: "unexpected_response" },
      expect.any(String),
    )
  })

  test("a 200 to a read is repeated, without the hint", async () => {
    const sent = answer(lost(200))

    const result = await settle(run(GET))

    expect(sent).toHaveLength(3)
    expect(result).toMatchObject({
      ok: false,
      statusCode: 200,
      errorMessage: UNREADABLE,
    })
  })

  test("a repeated delete that then finds nothing is done", async () => {
    const sent = answer(lost(200), () => json({}, 404))

    const result = await settle(
      run({ action: "deleteOpportunity", opportunityId: "o1" }),
    )

    expect(sent).toHaveLength(2)
    expect(result).toMatchObject({ ok: true, statusCode: 404 })
  })
})

describe("runCrmCall unreadable answers to a write", () => {
  test.each([
    { name: "not JSON", response: () => new Response("<html></html>") },
    {
      name: "over 2 MB",
      response: () => json({ padding: "x".repeat(2 * 1024 * 1024) }),
    },
  ])("says the change may have been saved when it is $name", async ({
    response,
  }) => {
    const http = mockHttp({ "POST /contacts": [response] })

    const result = await run(CREATES[0] as CrmCall)

    expect(http.calls).toHaveLength(1)
    expect(result).toMatchObject({
      ok: false,
      statusCode: 200,
      body: undefined,
      errorMessage: UNREADABLE_WRITE,
      errorDetails: { code: "unreadableWrite" },
    })
  })

  test("a contact search is a read, though it is a POST", async () => {
    mockHttp({ "POST /contacts/search": [() => new Response("<html></html>")] })

    const result = await run({
      action: "searchContacts",
      query: "jane",
      limit: 1,
    })

    expect(result.errorMessage).toBe(UNREADABLE)
  })

  test.each([
    { name: "no contact", body: { new: true } },
    { name: "a blank id", body: { contact: { id: "" } } },
  ])("a save that answers $name adds no tags", async ({ body }) => {
    const http = mockHttp({
      "POST /contacts/upsert": [() => json(body, 201)],
    })

    const result = await run({
      action: "upsertContact",
      contact: { email: "jane@example.test", tags: ["vip"] },
    })

    expect(http.paths()).toEqual(["POST /contacts/upsert"])
    expect(result).toMatchObject({
      ok: false,
      statusCode: 201,
      partial: "tagsNotAdded",
      body,
      errorMessage: UNREADABLE,
      errorDetails: { code: "unreadable" },
    })
  })
})

describe("runCrmCall writes whose outcome is uncertain", () => {
  const MAY_HAVE_SAVED = "; the change may have been saved"
  const UPDATE: CrmCall = {
    action: "updateContact",
    contactId: "c1",
    contact: { city: "Austin" },
  }
  const UPDATE_ROUTE = "PATCH /contacts/c1"
  const dropped = () => Promise.reject(new TypeError("reset"))
  const unavailable = () => json({}, 503)
  const ownUnavailable = () => json({ message: "Try later" }, 503)
  const rateLimited = () => json({ message: "Too many requests" }, 429)

  beforeEach(() => {
    vi.useFakeTimers()
  })

  test.each([
    {
      name: "a dropped connection",
      answers: [dropped],
      statusCode: null,
      errorMessage: `The CRM could not be reached${MAY_HAVE_SAVED}`,
      errorDetails: { code: "unreachableWrite" },
    },
    {
      name: "a 5xx without a message",
      answers: [unavailable],
      statusCode: 503,
      errorMessage: `The CRM returned an error (HTTP 503)${MAY_HAVE_SAVED}`,
      errorDetails: { code: "httpErrorWrite", httpStatus: 503 },
    },
    {
      name: "a 5xx over 2 MB",
      answers: [() => json({ padding: "x".repeat(2 * 1024 * 1024) }, 503)],
      statusCode: 503,
      errorMessage: `The CRM returned an error (HTTP 503)${MAY_HAVE_SAVED}`,
      errorDetails: { code: "httpErrorWrite", httpStatus: 503 },
    },
    {
      name: "a 5xx with the CRM's message",
      answers: [ownUnavailable],
      statusCode: 503,
      errorMessage: `Try later${MAY_HAVE_SAVED}`,
      errorDetails: { code: "crmErrorWrite" },
    },
    {
      name: "a 5xx and then only 429",
      answers: [unavailable, rateLimited],
      statusCode: 429,
      errorMessage: `Too many requests${MAY_HAVE_SAVED}`,
      errorDetails: { code: "crmErrorWrite" },
    },
    {
      name: "a success whose reply was lost, and then only 429",
      answers: [
        lostBody["a body that breaks"](200) as () => Response,
        () => json({}, 429),
      ],
      statusCode: 429,
      errorMessage: `The CRM returned an error (HTTP 429)${MAY_HAVE_SAVED}`,
      errorDetails: { code: "httpErrorWrite", httpStatus: 429 },
    },
  ])("$name may have been saved", async ({
    answers,
    name: _name,
    ...expected
  }) => {
    const http = mockHttp({ [UPDATE_ROUTE]: answers })

    const result = await settle(run(UPDATE))

    expect(http.calls).toHaveLength(3)
    expect(result).toMatchObject({ ok: false, ...expected })
    expect(Object.keys(result).sort()).toEqual([
      "body",
      "durationMs",
      "errorDetails",
      "errorMessage",
      "ok",
      "statusCode",
    ])
  })

  test("keeps the hint after a message cut at 500 characters", async () => {
    mockHttp({
      [UPDATE_ROUTE]: [() => json({ message: "x".repeat(5000) }, 500)],
    })

    const result = await settle(run(UPDATE))

    expect(result.errorMessage).toBe(`${"x".repeat(500)}${MAY_HAVE_SAVED}`)
  })

  test.each([
    ...CREATES.map((call) => ({ call, route: createRoute(call) })),
    ...DELETES,
    {
      call: {
        action: "updateContact",
        contactId: "c1",
        contact: { tags: ["vip"] },
      } as CrmCall,
      route: "POST /contacts/c1/tags",
    },
    {
      call: {
        action: "upsertContact",
        contact: { email: "jane@example.test", tags: ["vip"] },
      } as CrmCall,
      route: "POST /contacts/upsert",
    },
  ])("says so for $route", async ({ call, route }) => {
    mockHttp({ [route]: [unavailable] })

    const result = await settle(run(call))

    expect(result.errorDetails).toEqual({
      code: "httpErrorWrite",
      httpStatus: 503,
    })
    expect(result.partial).toBeUndefined()
  })

  test.each([
    { name: "a refusal", answers: [() => json({ message: "No" }, 422)] },
    {
      name: "a refusal after a 5xx",
      answers: [unavailable, () => json({ message: "No" }, 422)],
    },
    { name: "429 throughout", answers: [() => json({ message: "No" }, 429)] },
  ])("$name keeps the CRM's message alone", async ({ answers }) => {
    mockHttp({ [UPDATE_ROUTE]: answers })

    const result = await settle(run(UPDATE))

    expect(result.errorMessage).toBe("No")
    expect(result.errorDetails).toBeUndefined()
  })

  test.each([
    { call: GET, route: "GET /contacts/c1" },
    {
      call: { action: "searchContacts", query: "jane", limit: 1 } as CrmCall,
      route: "POST /contacts/search",
    },
  ])("a read keeps its text: $route", async ({ call, route }) => {
    mockHttp({ [route]: [ownUnavailable] })

    const result = await settle(run(call))

    expect(result.errorMessage).toBe("Try later")
    expect(result.errorDetails).toBeUndefined()
  })

  test("tags that were not added keep their own wording", async () => {
    mockHttp({
      "POST /contacts/upsert": [() => json(saved, 201)],
      "POST /contacts/c1/tags": [ownUnavailable],
    })

    const result = await settle(
      run({
        action: "upsertContact",
        contact: { email: "jane@example.test", tags: ["vip"] },
      }),
    )

    expect(result).toMatchObject({
      statusCode: 503,
      partial: "tagsNotAdded",
      errorMessage: "Try later",
    })
    expect(result.errorDetails).toBeUndefined()
  })
})

describe("runCrmCall results", () => {
  const errorOf = async (body: unknown, status = 422) => {
    mockHttp({ "GET /contacts/c1": [() => json(body, status)] })
    return await run(GET)
  }

  test.each([
    { body: { error: { message: "Contact error" } }, text: "Contact error" },
    {
      body: {
        error: {
          message: "One or more custom field values are invalid",
          details: {
            errors: [{ message: "first" }, { message: "second" }],
          },
        },
      },
      text: "first; second",
    },
    {
      body: {
        error: {
          message: "No duplicated contacts.",
          details: { contactName: "Someone Else", errors: [] },
        },
      },
      text: "No duplicated contacts.",
    },
    {
      body: { statusCode: 422, message: ["a", "b"], meta: { existingId: "x" } },
      text: "a; b",
    },
    {
      body: { message: "Opportunity not found" },
      text: "Opportunity not found",
    },
    { body: { meta: {} }, text: "The CRM returned an error (HTTP 422)" },
  ])("reads the message: $text", async ({ body, text }) => {
    const result = await errorOf(body)

    expect(result.errorMessage).toBe(text)
    expect(result.body).toEqual(body)
    // Only our own text has a code; the CRM's is passed on as it is.
    expect(result.errorDetails).toEqual(
      text.startsWith("The CRM returned an error")
        ? { code: "httpError", httpStatus: 422 }
        : undefined,
    )
  })

  test("bounds the length of the CRM's message", async () => {
    const result = await errorOf({ message: "x".repeat(5000) })

    expect(result.errorMessage).toHaveLength(500)
  })

  test("URL-encodes ids in paths", async () => {
    const http = mockHttp({
      "PUT /opportunities/a%2F..%3Fb%23c/status": [() => json({})],
    })

    await run({
      action: "updateOpportunityStatus",
      opportunityId: "a/..?b#c",
      status: "won",
    })

    expect(http.calls).toHaveLength(1)
  })

  test.each([".", "..", "", "  "])("refuses %j as an id", async (contactId) => {
    const http = mockHttp({})

    const result = await run({ action: "deleteContact", contactId })

    expect(http.calls).toHaveLength(0)
    expect(result).toMatchObject({
      ok: false,
      statusCode: null,
      errorMessage: "The CRM record id is not valid",
      errorDetails: { code: "invalidId" },
    })
  })

  test("turns an empty 204 into a success body", async () => {
    mockHttp({
      "DELETE /contacts/c1": [() => new Response(null, { status: 204 })],
    })

    const result = await run({ action: "deleteContact", contactId: "c1" })

    expect(result).toMatchObject({
      ok: true,
      statusCode: 204,
      body: { success: true },
    })
  })

  test.each([
    { name: "an HTML page", response: () => new Response("<html></html>") },
    { name: "an empty 200", response: () => new Response(null) },
  ])("fails on $name", async ({ response }) => {
    mockHttp({ "GET /contacts/c1": [response] })

    const result = await run(GET)

    expect(result).toMatchObject({
      ok: false,
      statusCode: 200,
      body: undefined,
      errorMessage: "The CRM returned an unreadable response",
      errorDetails: { code: "unreadable" },
    })
  })

  test("fails on a response over 2 MB", async () => {
    mockHttp({
      "GET /contacts/c1": [
        () => json({ padding: "x".repeat(2 * 1024 * 1024) }),
      ],
    })

    const result = await run(GET)

    expect(result).toMatchObject({
      ok: false,
      statusCode: 200,
      body: undefined,
      errorMessage: "The CRM returned a response that is too large",
      errorDetails: { code: "responseTooLarge" },
    })
  })

  test("never carries the token, in the result or the log", async () => {
    const result = await errorOf({
      message: `Invalid JWT ${TOKEN}`,
      [TOKEN]: [{ header: `Bearer ${TOKEN}` }],
    })

    expect(result.errorMessage).toBe("Invalid JWT [redacted]")
    expect(JSON.stringify(result)).not.toContain(TOKEN)
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(TOKEN)
  })
})
