import type { ExternalAgentConnectorModel } from "@chatbotx.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  insertPending: vi.fn(),
  transition: vi.fn(),
  deleteAtVersion: vi.fn(),
  findActiveByTokenHash: vi.fn(),
  findByInbox: vi.fn(),
  findById: vi.fn(),
  isUniqueViolationError: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  isUniqueViolationError: (...args: unknown[]) =>
    mocks.isUniqueViolationError(...args),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  externalAgentConnectorRepository: {
    insertPending: mocks.insertPending,
    transition: mocks.transition,
    deleteAtVersion: mocks.deleteAtVersion,
    findActiveByTokenHash: mocks.findActiveByTokenHash,
    findByInbox: mocks.findByInbox,
    findById: mocks.findById,
  },
}))

import type { RotatableExternalAgentConnector } from "../src/external-agent-connector/service"

const { externalAgentConnectorService, STALE_CONNECTOR_MS } = await import(
  "../src/external-agent-connector/service"
)
const { EXTERNAL_AGENT_CONNECTOR_CONFLICT_CODE } = await import(
  "../src/external-agent-connector/errors"
)
const { hashToken } = await import("../src/workspace-api-token/credentials")

const NOW = new Date("2026-11-30T12:00:00Z")
const TARGET = {
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  provider: "metaBusinessAgent",
} as const

const connector = (
  overrides: Partial<ExternalAgentConnectorModel> = {},
): ExternalAgentConnectorModel => ({
  id: "c-1",
  createdAt: NOW,
  updatedAt: NOW,
  ...TARGET,
  externalConnectorId: null,
  dataScopes: ["catalog"],
  tokenHash: "hash",
  tokenPrefix: "cbx_agt_abcd",
  status: "pending",
  attemptRevision: 0,
  connectedAt: null,
  lastVerifiedAt: null,
  lastFailedAt: null,
  lastErrorCode: null,
  ...overrides,
})

const rotatable = (
  overrides: Partial<ExternalAgentConnectorModel>,
): RotatableExternalAgentConnector =>
  connector(overrides) as RotatableExternalAgentConnector

const lastPatch = () => mocks.transition.mock.calls.at(-1)?.[0].patch

beforeEach(() => {
  vi.resetAllMocks()
  mocks.transition.mockImplementation(
    async ({ from, patch }: { from: object; patch: object }) => ({
      ...from,
      ...patch,
    }),
  )
})

describe("issue", () => {
  test("inserts a pending connector carrying the new token's hash and prefix", async () => {
    mocks.insertPending.mockImplementation(async (input) =>
      connector({ ...input }),
    )

    const { connector: created, token } =
      await externalAgentConnectorService.issue({
        ...TARGET,
        dataScopes: ["catalog"],
      })

    const inserted = mocks.insertPending.mock.calls[0]?.[0]
    expect(inserted).toMatchObject({ ...TARGET, dataScopes: ["catalog"] })
    expect(inserted.tokenHash).toBe(await hashToken(token))
    expect(token.startsWith(inserted.tokenPrefix)).toBe(true)
    expect(created.status).toBe("pending")
  })

  test("reports an existing connector for the inbox as a conflict", async () => {
    const violation = new Error("duplicate")
    mocks.insertPending.mockRejectedValue(violation)
    mocks.isUniqueViolationError.mockReturnValue(true)

    await expect(
      externalAgentConnectorService.issue({
        ...TARGET,
        dataScopes: ["catalog"],
      }),
    ).rejects.toMatchObject({
      code: "externalAgentConnectorExists",
      httpStatusCode: 409,
    })
  })

  test("rethrows any other insert failure untouched", async () => {
    const failure = new Error("connection lost")
    mocks.insertPending.mockRejectedValue(failure)
    mocks.isUniqueViolationError.mockReturnValue(false)

    await expect(
      externalAgentConnectorService.issue({
        ...TARGET,
        dataScopes: ["catalog"],
      }),
    ).rejects.toBe(failure)
  })
})

describe("rotate", () => {
  test("moves to pending at revision + 1 with a new token, from the version read", async () => {
    const failed = rotatable({
      status: "failed",
      attemptRevision: 3,
      lastErrorCode: "nameTaken",
    })

    const { connector: rotated, token } =
      await externalAgentConnectorService.rotate(failed)

    const call = mocks.transition.mock.calls[0]?.[0]
    expect(call.from).toBe(failed)
    expect(call.patch).toMatchObject({
      status: "pending",
      attemptRevision: 4,
      lastErrorCode: null,
      tokenHash: await hashToken(token),
    })
    expect(rotated.status).toBe("pending")
  })

  test("surfaces the loser of a concurrent attempt instead of swallowing it", async () => {
    mocks.transition.mockResolvedValue(null)

    await expect(
      externalAgentConnectorService.rotate(rotatable({ status: "active" })),
    ).rejects.toMatchObject({
      code: EXTERNAL_AGENT_CONNECTOR_CONFLICT_CODE,
      httpStatusCode: 409,
    })
  })
})

describe("transitions", () => {
  test("markActive stamps connectedAt, leaves verification to the smoke test and clears the error", async () => {
    await externalAgentConnectorService.markActive(connector(), NOW)

    expect(lastPatch()).toEqual({
      status: "active",
      connectedAt: NOW,
      lastErrorCode: null,
    })
  })

  test("markVerified only touches lastVerifiedAt and keeps the status", async () => {
    await externalAgentConnectorService.markVerified(
      connector({ status: "active" }),
      NOW,
    )

    expect(lastPatch()).toEqual({ status: "active", lastVerifiedAt: NOW })
  })

  test("markFailed records the error code and time", async () => {
    await externalAgentConnectorService.markFailed(
      connector(),
      "toolSetupFailed",
      NOW,
    )

    expect(lastPatch()).toEqual({
      status: "failed",
      lastFailedAt: NOW,
      lastErrorCode: "toolSetupFailed",
    })
  })

  test("markFailed is allowed from active: a connector whose smoke test fails after it authenticates", async () => {
    const failed = await externalAgentConnectorService.markFailed(
      connector({ status: "active" }),
      "smokeTestFailed",
      NOW,
    )

    expect(failed.status).toBe("failed")
  })

  test("recordExternalConnectorId keeps the attempt's status", async () => {
    await externalAgentConnectorService.recordExternalConnectorId(
      connector(),
      "remote-9",
    )

    expect(lastPatch()).toEqual({
      status: "pending",
      externalConnectorId: "remote-9",
    })
  })

  test("beginRevoke moves to revoking", async () => {
    const revoking = await externalAgentConnectorService.beginRevoke(
      connector({ status: "active" }),
    )

    expect(revoking.status).toBe("revoking")
  })

  test.each([
    [
      "markActive",
      (row: ExternalAgentConnectorModel) =>
        externalAgentConnectorService.markActive(row),
    ],
    [
      "markVerified",
      (row: ExternalAgentConnectorModel) =>
        externalAgentConnectorService.markVerified(row),
    ],
    [
      "markFailed",
      (row: ExternalAgentConnectorModel) =>
        externalAgentConnectorService.markFailed(row, "nameTaken"),
    ],
    [
      "beginRevoke",
      (row: ExternalAgentConnectorModel) =>
        externalAgentConnectorService.beginRevoke(row),
    ],
    [
      "recordExternalConnectorId",
      (row: ExternalAgentConnectorModel) =>
        externalAgentConnectorService.recordExternalConnectorId(row, "r"),
    ],
  ])("%s throws a conflict when the compare-and-set loses", async (_name, run) => {
    mocks.transition.mockResolvedValue(null)

    await expect(run(connector())).rejects.toMatchObject({
      code: EXTERNAL_AGENT_CONNECTOR_CONFLICT_CODE,
    })
  })
})

describe("transition rules", () => {
  const INVALID = "externalAgentConnectorInvalidTransition"

  test("rotate is refused from a revoking connector and writes nothing", async () => {
    const revoking = connector({ status: "revoking" })

    await expect(
      externalAgentConnectorService.rotate(
        revoking as unknown as RotatableExternalAgentConnector,
      ),
    ).rejects.toMatchObject({ code: INVALID, httpStatusCode: 409 })
    expect(mocks.transition).not.toHaveBeenCalled()
  })

  test.each([
    "failed",
    "revoking",
  ] as const)("markActive is refused from %s", async (status) => {
    await expect(
      externalAgentConnectorService.markActive(connector({ status })),
    ).rejects.toMatchObject({ code: INVALID })
    expect(mocks.transition).not.toHaveBeenCalled()
  })

  test.each([
    "active",
    "failed",
    "revoking",
  ] as const)("recordExternalConnectorId is refused from %s", async (status) => {
    await expect(
      externalAgentConnectorService.recordExternalConnectorId(
        connector({ status }),
        "r",
      ),
    ).rejects.toMatchObject({ code: INVALID })
    expect(mocks.transition).not.toHaveBeenCalled()
  })

  test("a revoking connector can only stay revoking", async () => {
    await expect(
      externalAgentConnectorService.markFailed(
        connector({ status: "revoking" }),
        "nameTaken",
      ),
    ).rejects.toMatchObject({ code: INVALID })
  })

  test.each([
    "pending",
    "active",
    "failed",
  ] as const)("rotate is allowed from %s", async (status) => {
    const { connector: rotated } = await externalAgentConnectorService.rotate(
      rotatable({ status }),
    )

    expect(rotated.status).toBe("pending")
  })
})

describe("finishRevoke", () => {
  test("deletes at the version read", async () => {
    mocks.deleteAtVersion.mockResolvedValue(true)
    const revoking = connector({ status: "revoking", attemptRevision: 2 })

    await externalAgentConnectorService.finishRevoke(revoking)

    expect(mocks.deleteAtVersion).toHaveBeenCalledWith(revoking)
  })

  test("throws a conflict when the row moved on or is already gone", async () => {
    mocks.deleteAtVersion.mockResolvedValue(false)

    await expect(
      externalAgentConnectorService.finishRevoke(
        connector({ status: "revoking" }),
      ),
    ).rejects.toMatchObject({ code: EXTERNAL_AGENT_CONNECTOR_CONFLICT_CODE })
  })
})

describe("findActiveByToken", () => {
  test("looks the connector up by the token's hash, never the token", async () => {
    const active = connector({ status: "active" })
    mocks.findActiveByTokenHash.mockResolvedValue(active)

    const found =
      await externalAgentConnectorService.findActiveByToken("cbx_agt_secret")

    expect(found).toBe(active)
    expect(mocks.findActiveByTokenHash).toHaveBeenCalledWith(
      await hashToken("cbx_agt_secret"),
    )
  })

  test("a revoked token is invalid at once: every request reads the database", async () => {
    mocks.findActiveByTokenHash
      .mockResolvedValueOnce(connector({ status: "active" }))
      .mockResolvedValueOnce(null)

    const before = await externalAgentConnectorService.findActiveByToken("t")
    const after = await externalAgentConnectorService.findActiveByToken("t")

    expect(before).not.toBeNull()
    expect(after).toBeNull()
    expect(mocks.findActiveByTokenHash).toHaveBeenCalledTimes(2)
  })
})

describe("lookups", () => {
  test("getByInbox reads through the repository", async () => {
    const row = connector()
    mocks.findByInbox.mockResolvedValue(row)

    expect(await externalAgentConnectorService.getByInbox(TARGET)).toBe(row)
    expect(mocks.findByInbox).toHaveBeenCalledWith(TARGET)
  })
})

describe("isStalePending", () => {
  const ago = (ms: number) => new Date(NOW.getTime() - ms)

  test("a pending connector older than 15 minutes is stale", () => {
    const row = connector({ updatedAt: ago(STALE_CONNECTOR_MS + 1) })

    expect(externalAgentConnectorService.isStalePending(row, NOW)).toBe(true)
  })

  test("a pending connector exactly 15 minutes old is still in progress", () => {
    const row = connector({ updatedAt: ago(STALE_CONNECTOR_MS) })

    expect(externalAgentConnectorService.isStalePending(row, NOW)).toBe(false)
  })

  test("a recent pending connector is not stale", () => {
    expect(
      externalAgentConnectorService.isStalePending(
        connector({ updatedAt: ago(60_000) }),
        NOW,
      ),
    ).toBe(false)
  })

  test.each([
    "active",
    "failed",
    "revoking",
  ] as const)("a %s connector is never reported stale", (status) => {
    const row = connector({
      status,
      updatedAt: ago(STALE_CONNECTOR_MS * 10),
    })

    expect(externalAgentConnectorService.isStalePending(row, NOW)).toBe(false)
  })
})

describe("isCleanupOverdue", () => {
  const ago = (ms: number) => new Date(NOW.getTime() - ms)

  test.each([
    "pending",
    "revoking",
  ] as const)("a %s connector older than the stale window is overdue, a recent one is not", (status) => {
    const old = connector({
      status,
      updatedAt: ago(STALE_CONNECTOR_MS + 1),
    })
    const recent = connector({ status, updatedAt: ago(60_000) })

    expect(externalAgentConnectorService.isCleanupOverdue(old, NOW)).toBe(true)
    expect(externalAgentConnectorService.isCleanupOverdue(recent, NOW)).toBe(
      false,
    )
  })

  test.each([
    "active",
    "failed",
  ] as const)("a %s connector is never overdue", (status) => {
    const row = connector({
      status,
      updatedAt: ago(STALE_CONNECTOR_MS * 10),
    })

    expect(externalAgentConnectorService.isCleanupOverdue(row, NOW)).toBe(false)
  })
})
