import { vi } from "vitest"

// ---------------------------------------------------------------------------
// An in-memory stand-in for `adsChangeRepository` (the real one is tested on a
// database in `packages/database/__tests__/integration/ads-change-repository`
// and `__tests__/integration/ads-change-db.test.ts`): the same claim, replay
// and forward-only row rules, so the service tests run the whole production
// path (claim, intent rows, settle, close) without a database. A test file
// mocks the module with
//   vi.mock("@chatbotx.io/database/repositories/ads-change", async () =>
//     (await import("./helpers/ads-change-fake")).adsChangeModule)
// and calls `resetAdsChangeFake()` before each test.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown> & {
  rowIndex: number
  state: string
  code: string | null
}
type Request = {
  id: string
  workspaceId: string
  actorKind: string
  actorId: string
  procedure: string
  idempotencyKey: string | null
  fingerprint: string
  state: string
  attempts: number
  payload: Record<string, unknown>
  result: Record<string, unknown> | null
  rows: Map<number, Row>
}

export const changeFake = {
  requests: [] as Request[],
  failing: new Set<string>(),
  nextId: 1,
  /** Runs right after a request is claimed: a test moves the world on here (recovery taking the request, say). */
  afterClaim: null as null | ((request: Request) => void),
  firstSent: null as null | { expected: string | null },
}

export const resetAdsChangeFake = () => {
  changeFake.requests = []
  changeFake.failing.clear()
  changeFake.nextId = 1
  changeFake.afterClaim = null
  changeFake.firstSent = null
}

const guard = (operation: string) => {
  if (changeFake.failing.has(operation)) {
    throw new Error(`ads change ${operation} down`)
  }
}

const scopeMatches = (
  request: Request,
  input: Record<string, unknown>,
): boolean =>
  request.workspaceId === input.workspaceId &&
  request.actorKind === input.actorKind &&
  request.actorId === input.actorId &&
  request.procedure === input.procedure &&
  request.idempotencyKey === input.idempotencyKey

const asModel = (request: Request) => ({
  ...request,
  id: request.id,
  createdAt: new Date(),
  updatedAt: new Date(),
  finishedAt: request.state === "done" ? new Date() : null,
})

const rowModel = (request: Request, row: Row) => ({
  id: `${request.id}-${row.rowIndex}`,
  workspaceId: request.workspaceId,
  requestId: request.id,
  createdAt: new Date(),
  updatedAt: new Date(),
  observedEffective: null,
  effectiveAt: null,
  vendorTaskId: null,
  vendorRequestId: null,
  ...row,
})

const acceptedRows = () =>
  changeFake.requests.flatMap((request) =>
    [...request.rows.values()].map((row) => rowModel(request, row)),
  )

export const adsChangeFake = {
  claimRequest: vi.fn((input: Record<string, unknown>) => {
    guard("claimRequest")
    if (input.idempotencyKey !== null) {
      const existing = changeFake.requests.find((request) =>
        scopeMatches(request, input),
      )
      if (existing) {
        return Promise.resolve({ kind: "existing", request: asModel(existing) })
      }
    }
    const request: Request = {
      id: String(changeFake.nextId++),
      workspaceId: String(input.workspaceId),
      actorKind: String(input.actorKind),
      actorId: String(input.actorId),
      procedure: String(input.procedure),
      idempotencyKey: (input.idempotencyKey as string | null) ?? null,
      fingerprint: String(input.fingerprint),
      state: "sending",
      attempts: 0,
      payload: input.payload as Record<string, unknown>,
      result: null,
      rows: new Map(),
    }
    changeFake.requests.push(request)
    changeFake.afterClaim?.(request)
    return Promise.resolve({ kind: "claimed", request: asModel(request) })
  }),
  findRequestByKey: vi.fn((input: Record<string, unknown>) => {
    guard("findRequestByKey")
    const found = changeFake.requests.find((request) =>
      scopeMatches(request, input),
    )
    return Promise.resolve(found ? asModel(found) : null)
  }),
  settleChanges: vi.fn(
    (input: {
      requestId: string
      rows: (Row & Record<string, unknown>)[]
      requireOpenRequest?: boolean
    }) => {
      guard("settleChanges")
      const request = changeFake.requests.find(
        (entry) => entry.id === input.requestId,
      )
      if (
        input.requireOpenRequest &&
        (request?.state !== "sending" || request.attempts !== 0)
      ) {
        return Promise.resolve(false)
      }
      for (const row of input.rows) {
        const stored = request?.rows.get(row.rowIndex)
        const replaceable =
          stored === undefined ||
          (stored.state === "unknown" &&
            (row.state !== "unknown" || stored.code === "sendAttempted"))
        if (replaceable) {
          request?.rows.set(row.rowIndex, {
            ...row,
            createdAt: stored?.createdAt ?? new Date(),
            expected: row.expected ?? stored?.expected ?? null,
            adAccountKey: row.adAccountKey ?? stored?.adAccountKey ?? null,
          })
        }
      }
      return Promise.resolve(true)
    },
  ),
  listChangesOfRequest: vi.fn((input: { requestId: string }) => {
    const request = changeFake.requests.find(
      (entry) => entry.id === input.requestId,
    )
    return Promise.resolve(
      request
        ? [...request.rows.values()]
            .sort((a, b) => a.rowIndex - b.rowIndex)
            .map((row) => rowModel(request, row))
        : [],
    )
  }),
  finishRequestFromRows: vi.fn(
    (input: {
      id: string
      build: (rows: unknown[]) => Record<string, unknown>
      canClose?: (rows: unknown[]) => boolean
    }) => {
      guard("finishRequestFromRows")
      const request = changeFake.requests.find((entry) => entry.id === input.id)
      if (!request) {
        return Promise.resolve(null)
      }
      const rows = [...request.rows.values()]
        .sort((a, b) => a.rowIndex - b.rowIndex)
        .map((row) => rowModel(request, row))
      if (input.canClose && !input.canClose(rows)) {
        return Promise.resolve(null)
      }
      request.result = input.build(rows)
      request.state = "done"
      return Promise.resolve(request.result)
    },
  ),
  takeForRecovery: vi.fn(() => {
    const taken = changeFake.requests.filter(
      (request) => request.state !== "done",
    )
    for (const request of taken) {
      request.state = "recovering"
      request.attempts += 1
    }
    return Promise.resolve(taken.map(asModel))
  }),
  releaseForRetry: vi.fn((input: { id: string }) => {
    const request = changeFake.requests.find((entry) => entry.id === input.id)
    if (request?.state === "recovering") {
      request.state = "sending"
    }
    return Promise.resolve()
  }),
  /** The change on an object's field the network accepted and has not finished (the second change of a scheduled budget waits for it). */
  findPendingScheduled: vi.fn(
    (input: { objectKey: string; field: string; network: string }) =>
      Promise.resolve(
        acceptedRows().find(
          (model) =>
            model.state === "accepted" &&
            model.objectKey === input.objectKey &&
            model.field === input.field &&
            model.network === input.network,
        ) ?? null,
      ),
  ),
  /** Accepted changes whose time has come (the reconciliation's batch). */
  takeAcceptedDue: vi.fn((input: { now: Date }) =>
    Promise.resolve(
      acceptedRows().filter(
        (model) =>
          model.state === "accepted" &&
          (model.effectiveAt === null ||
            (model.effectiveAt as Date) <= input.now),
      ),
    ),
  ),
  settleAcceptedChange: vi.fn(
    (input: {
      id: string
      state: string
      code: string | null
      observed: string | null
    }) => {
      for (const request of changeFake.requests) {
        for (const row of request.rows.values()) {
          if (
            `${request.id}-${row.rowIndex}` === input.id &&
            row.state === "accepted"
          ) {
            row.state = input.state
            row.code = input.code
            row.observed = input.observed
            return Promise.resolve(true)
          }
        }
      }
      return Promise.resolve(false)
    },
  ),
  /** The oldest sent change of an object's field in the window; a test fills `changeFake.firstSent`. */
  findFirstSentSince: vi.fn(() => Promise.resolve(changeFake.firstSent)),
  listChanges: vi.fn(() => Promise.resolve([])),
  deleteExpired: vi.fn(() => Promise.resolve(0)),
}

export const adsChangeModule = { adsChangeRepository: adsChangeFake }

/** `adsSyncService` for the refresh a write asks for. */
export const adsSyncRequest = vi.fn(() => Promise.resolve())
export const adsSyncServiceModule = {
  adsSyncService: { requestSync: adsSyncRequest },
}

/** `recordStatusInInventory`: what a write stored in the inventory. */
export const recordInInventory = vi.fn(() => Promise.resolve())
/** `recordFieldsInInventory`: what a field change stored in the inventory. */
export const recordFieldsInInventory = vi.fn(() => Promise.resolve(true))
