import {
  leadConnectorStepDefaultFn,
  POST_COMMENT_PAYLOAD_TYPE,
} from "@chatbotx.io/flow-config"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  saveMapping: vi.fn(),
  listConnections: vi.fn(),
  verify: vi.fn(),
  claimKey: vi.fn(),
  logStepProviderError: vi.fn(),
  createBlankSafeResolver: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@chatbotx.io/business", () => ({
  leadConnectorActionService: {
    run: mocks.run,
    saveMapping: mocks.saveMapping,
  },
}))
vi.mock("@chatbotx.io/business/connection", () => ({
  connectionStateService: { list: mocks.listConnections },
}))
vi.mock("@chatbotx.io/connections", () => ({
  connectionService: { verify: mocks.verify },
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: { claimKey: mocks.claimKey },
}))
vi.mock("@chatbotx.io/variables", () => ({
  createBlankSafeResolver: mocks.createBlankSafeResolver,
}))
vi.mock("../src/integration/handlers/flow-utils", () => ({
  logStepProviderError: mocks.logStepProviderError,
}))
vi.mock("../src/lib/logger", () => ({ logger: mocks.logger }))

const { runLeadConnectorStep } = await import(
  "../src/integration/handlers/lead-connector-handler"
)

const TOKEN = "secret-access-token"
const FIELD_VALUE = "jane.private@example.com"
const BODY_VALUE = "private-response-body-value"
const CRM_MESSAGE = `Duplicate contact ${FIELD_VALUE}`

const mapping = [{ jsonPath: "contact.id", outputFieldId: "501" }]
const body = { contact: { id: "crm-1", note: BODY_VALUE } }

const result = (overrides: Record<string, unknown> = {}) => ({
  status: "success",
  statusCode: 200,
  durationMs: 12,
  body,
  ...overrides,
})

const failure = (overrides: Record<string, unknown> = {}) =>
  result({
    status: "failed",
    statusCode: 422,
    errorMessage: CRM_MESSAGE,
    ...overrides,
  })

const createProps = () =>
  ({
    conversation: {
      id: "conversation-1",
      workspaceId: "workspace-1",
      contactId: "contact-1",
    },
    contactInbox: { id: "contact-inbox-1", sourceId: "source-1" },
    sentByUserId: "user-1",
    step: {
      ...leadConnectorStepDefaultFn(),
      request: {
        action: "upsertContact",
        fields: { email: FIELD_VALUE },
      },
      keysToRemove: "traceId",
      mapping,
    },
  }) as unknown as Parameters<typeof runLeadConnectorStep>[0]

/** Lets the health check, which the step does not wait for, finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const logged = () =>
  JSON.stringify(
    Object.values(mocks.logger).flatMap((method) => method.mock.calls),
    (_key, value) =>
      value instanceof Error
        ? { message: value.message, stack: value.stack }
        : value,
  )

const claimed = new Set<string>()

beforeEach(() => {
  vi.resetAllMocks()
  claimed.clear()
  mocks.run.mockResolvedValue(result())
  mocks.saveMapping.mockResolvedValue(undefined)
  mocks.listConnections.mockResolvedValue({
    data: [{ id: "connection-1", status: "connected" }],
    count: 1,
  })
  mocks.verify.mockResolvedValue(undefined)
  // `SET key owner NX EX ttl`: the first claim wins.
  mocks.claimKey.mockImplementation((key: string) => {
    if (claimed.has(key)) {
      return Promise.resolve(false)
    }
    claimed.add(key)
    return Promise.resolve(true)
  })
  mocks.logStepProviderError.mockResolvedValue(undefined)
  mocks.createBlankSafeResolver.mockReturnValue(async (text: string) => text)
})

describe("runLeadConnectorStep", () => {
  test("runs the step for the running contact", async () => {
    const props = createProps()

    await runLeadConnectorStep(props)

    expect(mocks.createBlankSafeResolver).toHaveBeenCalledWith({
      contactId: "contact-1",
      contactInbox: props.contactInbox,
      conversation: props.conversation,
      sentByUserId: "user-1",
    })
    const resolveText = mocks.createBlankSafeResolver.mock.results[0]?.value
    expect(mocks.run).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      request: props.step.request,
      keysToRemove: "traceId",
      resolveText,
    })
  })

  test("a flow started by a comment resolves with its post comment", async () => {
    const postComment = {
      channelPostId: "post-1",
      commentMessageId: "comment-1",
      commentMessageCreatedAt: "2026-12-29T10:00:00.000Z",
    }
    const props = {
      ...createProps(),
      metadata: { type: POST_COMMENT_PAYLOAD_TYPE, ...postComment },
    } as unknown as Parameters<typeof runLeadConnectorStep>[0]

    await runLeadConnectorStep(props)

    expect(mocks.createBlankSafeResolver).toHaveBeenCalledWith({
      contactId: "contact-1",
      contactInbox: props.contactInbox,
      conversation: props.conversation,
      sentByUserId: "user-1",
      postComment,
    })
  })

  test("resolves with the appointment the flow runs for", async () => {
    const props = { ...createProps(), appointmentId: "appointment-1" }

    await runLeadConnectorStep(props)

    expect(mocks.createBlankSafeResolver).toHaveBeenCalledWith({
      contactId: "contact-1",
      contactInbox: props.contactInbox,
      conversation: props.conversation,
      sentByUserId: "user-1",
      appointmentId: "appointment-1",
    })
  })

  test.each([
    "success",
    "nothingFound",
  ])("%s saves the mappings, logs nothing and returns success", async (status) => {
    mocks.run.mockResolvedValue(result({ status }))

    await expect(runLeadConnectorStep(createProps())).resolves.toEqual({
      status: "success",
      result: null,
    })

    expect(mocks.saveMapping).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      contactId: "contact-1",
      body,
      mapping,
      resolveText: expect.any(Function),
    })
    expect(mocks.logStepProviderError).not.toHaveBeenCalled()
  })

  test("a failure saves nothing, writes one Error Logs row and returns error", async () => {
    mocks.run.mockResolvedValue(failure())
    const props = createProps()

    await expect(runLeadConnectorStep(props)).resolves.toEqual({
      status: "error",
      result: null,
    })

    expect(mocks.saveMapping).not.toHaveBeenCalled()
    expect(mocks.logStepProviderError).toHaveBeenCalledTimes(1)
    expect(mocks.logStepProviderError).toHaveBeenCalledWith(
      "leadconnector",
      props,
      CRM_MESSAGE,
      "422",
    )
  })

  test("shows no status when nothing was called", async () => {
    mocks.run.mockResolvedValue(
      failure({
        statusCode: null,
        body: undefined,
        errorMessage: "The CRM is not connected",
      }),
    )

    await runLeadConnectorStep(createProps())

    expect(mocks.logStepProviderError).toHaveBeenCalledWith(
      "leadconnector",
      expect.anything(),
      "The CRM is not connected",
      null,
    )
  })

  test("tags not added: saves the mappings, logs it and returns error", async () => {
    mocks.run.mockResolvedValue(failure({ partial: "tagsNotAdded" }))
    const message = `The contact was saved, but tags were not added: ${CRM_MESSAGE}`

    await expect(runLeadConnectorStep(createProps())).resolves.toEqual({
      status: "error",
      result: null,
    })

    expect(mocks.saveMapping).toHaveBeenCalledTimes(1)
    expect(mocks.logStepProviderError).toHaveBeenCalledTimes(1)
    expect(mocks.logStepProviderError).toHaveBeenCalledWith(
      "leadconnector",
      expect.anything(),
      message,
      "422",
    )
  })

  test.each([
    ["success", result(), "success"],
    ["tags not added", failure({ partial: "tagsNotAdded" }), "error"],
  ])("a failing save does not change the state: %s", async (_name, run, status) => {
    mocks.run.mockResolvedValue(run)
    mocks.saveMapping.mockRejectedValue(new TypeError(BODY_VALUE))

    await expect(runLeadConnectorStep(createProps())).resolves.toMatchObject({
      status,
    })
    expect(mocks.logger.error).toHaveBeenCalledWith(
      {
        workspaceId: "workspace-1",
        contactId: "contact-1",
        action: "upsertContact",
        errorName: "TypeError",
      },
      expect.any(String),
    )
  })

  test("an unexpected exception returns error and never rejects", async () => {
    mocks.run.mockRejectedValue(new TypeError(`boom ${TOKEN}`))

    await expect(runLeadConnectorStep(createProps())).resolves.toEqual({
      status: "error",
      result: null,
    })
    expect(mocks.logStepProviderError).toHaveBeenCalledWith(
      "leadconnector",
      expect.anything(),
      "The CRM action could not be completed",
      null,
    )
    expect(logged()).not.toContain(TOKEN)
  })

  test("never rejects when writing Error Logs fails", async () => {
    mocks.run.mockResolvedValue(failure())
    mocks.logStepProviderError.mockRejectedValue(new TypeError(FIELD_VALUE))

    await expect(runLeadConnectorStep(createProps())).resolves.toEqual({
      status: "error",
      result: null,
    })
    expect(mocks.logStepProviderError).toHaveBeenCalledTimes(1)
    expect(logged()).not.toContain(FIELD_VALUE)
  })
})

describe("health check after a 401", () => {
  const unauthorized = () =>
    failure({ statusCode: 401, errorMessage: "Invalid JWT" })

  test("verifies the workspace's active connection", async () => {
    mocks.run.mockResolvedValue(unauthorized())

    await runLeadConnectorStep(createProps())
    await settle()

    expect(mocks.listConnections).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      provider: "leadConnector",
      status: ["connected", "degraded"],
    })
    expect(mocks.claimKey).toHaveBeenCalledWith(
      "lead-connector:health-check:connection-1",
      "1",
      600,
    )
    expect(mocks.verify).toHaveBeenCalledWith({
      connectionId: "connection-1",
      workspaceId: "workspace-1",
    })
  })

  test("starts once for two concurrent runs", async () => {
    mocks.run.mockResolvedValue(unauthorized())

    await Promise.all([
      runLeadConnectorStep(createProps()),
      runLeadConnectorStep(createProps()),
    ])
    await settle()

    expect(mocks.claimKey).toHaveBeenCalledTimes(2)
    expect(mocks.verify).toHaveBeenCalledTimes(1)
  })

  test("also starts on a partial failure", async () => {
    mocks.run.mockResolvedValue(
      failure({ statusCode: 401, partial: "tagsNotAdded" }),
    )

    await runLeadConnectorStep(createProps())
    await settle()

    expect(mocks.verify).toHaveBeenCalledTimes(1)
  })

  test.each([
    200, 422, 500,
  ])("does not start on status %i", async (statusCode) => {
    mocks.run.mockResolvedValue(failure({ statusCode }))

    await runLeadConnectorStep(createProps())
    await settle()

    expect(mocks.listConnections).not.toHaveBeenCalled()
    expect(mocks.verify).not.toHaveBeenCalled()
  })

  test("does nothing without an active connection", async () => {
    mocks.run.mockResolvedValue(unauthorized())
    mocks.listConnections.mockResolvedValue({ data: [], count: 0 })

    await runLeadConnectorStep(createProps())
    await settle()

    expect(mocks.claimKey).not.toHaveBeenCalled()
    expect(mocks.verify).not.toHaveBeenCalled()
  })

  test("the step does not wait for it", async () => {
    mocks.run.mockResolvedValue(unauthorized())
    mocks.verify.mockReturnValue(new Promise(() => undefined))

    await expect(runLeadConnectorStep(createProps())).resolves.toMatchObject({
      status: "error",
    })
  })

  test.each([
    ["the lookup", mocks.listConnections],
    ["Redis", mocks.claimKey],
    ["verify", mocks.verify],
  ])("a failure of %s does not change the result", async (_name, dependency) => {
    mocks.run.mockResolvedValue(unauthorized())
    dependency.mockRejectedValue(new RangeError(TOKEN))

    await expect(runLeadConnectorStep(createProps())).resolves.toEqual({
      status: "error",
      result: null,
    })
    await settle()

    expect(mocks.logger.warn).toHaveBeenCalledWith(
      { workspaceId: "workspace-1", errorName: "RangeError" },
      expect.any(String),
    )
    expect(logged()).not.toContain(TOKEN)
  })
})

describe("server logs", () => {
  test("no logger call contains the token, field values, bodies or CRM message", async () => {
    mocks.run.mockResolvedValue(
      failure({ statusCode: 401, partial: "tagsNotAdded" }),
    )
    mocks.saveMapping.mockRejectedValue(
      new Error(`${FIELD_VALUE} ${BODY_VALUE}`),
    )
    mocks.verify.mockRejectedValue(new Error(`${TOKEN} ${CRM_MESSAGE}`))

    await runLeadConnectorStep(createProps())
    await settle()

    const calls = logged()
    expect(mocks.logger.error).toHaveBeenCalled()
    expect(mocks.logger.warn).toHaveBeenCalled()
    for (const secret of [TOKEN, FIELD_VALUE, BODY_VALUE, CRM_MESSAGE]) {
      expect(calls).not.toContain(secret)
    }
  })
})
