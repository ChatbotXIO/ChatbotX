import { vi } from "vitest"

// ---------------------------------------------------------------------------
// An in-memory stand-in for `adsStagedChangeRepository` (the real one is tested
// on a database in packages/database/__tests__/integration/ads-staged-change-
// repository.test.ts): the same single-statement transitions (a take succeeds
// only from `pending` and before `expiresAt`; a close only from `approving` by
// the same decider and attempt), so the service tests run the whole approval
// path without a database.
// ---------------------------------------------------------------------------

export type StagedRow = {
  id: string
  workspaceId: string
  procedure: string
  category: "money" | "delete"
  network: string
  level: string
  payload: Record<string, unknown>
  previewBound: string | null
  fingerprint: string
  proposerKind: "member" | "token"
  proposerId: string
  proposerPersonId: string | null
  state: string
  deciderKind: "member" | "token" | null
  deciderId: string | null
  decidedAt: Date | null
  attempts: number
  expiresAt: Date
  resultRequestId: string | null
  resultCode: string | null
  result: Record<string, unknown> | null
  createdAt: Date
  updatedAt: Date
}

export const stagedFake = {
  rows: [] as StagedRow[],
  nextId: 1,
}

export const resetStagedFake = () => {
  stagedFake.rows = []
  stagedFake.nextId = 1
}

const isOpen = (row: StagedRow, now = new Date()) =>
  row.state === "approving" || (row.state === "pending" && row.expiresAt > now)

const sameDecider = (
  row: StagedRow,
  input: { decider: { kind: string; id: string }; attempts: number },
) =>
  row.state === "approving" &&
  row.deciderKind === input.decider.kind &&
  row.deciderId === input.decider.id &&
  row.attempts === input.attempts

type WorkspaceId = { workspaceId: string }

export const adsStagedChangeFake = {
  stage: vi.fn(
    (
      input: WorkspaceId & Record<string, unknown> & { fingerprint: string },
    ) => {
      for (const row of stagedFake.rows) {
        if (
          row.workspaceId === input.workspaceId &&
          row.fingerprint === input.fingerprint &&
          row.state === "pending" &&
          row.expiresAt <= new Date()
        ) {
          row.state = "expired"
        }
      }
      const twin = stagedFake.rows.find(
        (row) =>
          row.workspaceId === input.workspaceId &&
          row.fingerprint === input.fingerprint &&
          (row.state === "pending" || row.state === "approving"),
      )
      if (twin) {
        return Promise.resolve({ kind: "staged", row: twin, isNew: false })
      }
      const proposer = input.proposer as {
        kind: "member" | "token"
        id: string
        personId: string | null
      }
      const row: StagedRow = {
        id: String(stagedFake.nextId++),
        workspaceId: input.workspaceId,
        procedure: String(input.procedure),
        category: input.category as StagedRow["category"],
        network: String(input.network),
        level: String(input.level),
        payload: input.payload as Record<string, unknown>,
        previewBound: (input.previewBound as string | null) ?? null,
        fingerprint: input.fingerprint,
        proposerKind: proposer.kind,
        proposerId: proposer.id,
        proposerPersonId: proposer.personId,
        state: "pending",
        deciderKind: null,
        deciderId: null,
        decidedAt: null,
        attempts: 0,
        expiresAt: input.expiresAt as Date,
        resultRequestId: null,
        resultCode: null,
        result: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
      stagedFake.rows.push(row)
      return Promise.resolve({ kind: "staged", row, isNew: true })
    },
  ),
  findOpenByFingerprint: vi.fn((input: WorkspaceId & { fingerprint: string }) =>
    Promise.resolve(
      stagedFake.rows.find(
        (row) =>
          row.workspaceId === input.workspaceId &&
          row.fingerprint === input.fingerprint &&
          isOpen(row),
      ) ?? null,
    ),
  ),
  findById: vi.fn((input: WorkspaceId & { id: string }) =>
    Promise.resolve(
      stagedFake.rows.find(
        (row) => row.workspaceId === input.workspaceId && row.id === input.id,
      ) ?? null,
    ),
  ),
  list: vi.fn(
    (
      input: WorkspaceId & {
        states?: string[]
        proposer?: { kind: string; id: string }
        id?: string
        limit: number
      },
    ) =>
      Promise.resolve(
        stagedFake.rows
          .filter(
            (row) =>
              row.workspaceId === input.workspaceId &&
              (!input.states || input.states.includes(row.state)) &&
              (!input.proposer ||
                (row.proposerKind === input.proposer.kind &&
                  row.proposerId === input.proposer.id)) &&
              (!input.id || row.id === input.id),
          )
          .slice(0, input.limit),
      ),
  ),
  takeForDecision: vi.fn(
    (
      input: WorkspaceId & {
        id: string
        decision: "approving" | "rejected"
        decider: { kind: "member" | "token"; id: string }
        now: Date
      },
    ) => {
      const row = stagedFake.rows.find(
        (candidate) =>
          candidate.workspaceId === input.workspaceId &&
          candidate.id === input.id &&
          candidate.state === "pending" &&
          candidate.expiresAt > input.now,
      )
      if (!row) {
        return Promise.resolve(null)
      }
      row.state = input.decision
      row.deciderKind = input.decider.kind
      row.deciderId = input.decider.id
      row.decidedAt = input.now
      return Promise.resolve(row)
    },
  ),
  finish: vi.fn(
    (
      input: WorkspaceId & {
        id: string
        decider: { kind: string; id: string }
        attempts: number
        state: "applied" | "failed"
        resultRequestId: string | null
        resultCode: string | null
        result: Record<string, unknown> | null
      },
    ) => {
      const row = stagedFake.rows.find(
        (candidate) =>
          candidate.workspaceId === input.workspaceId &&
          candidate.id === input.id &&
          sameDecider(candidate, input),
      )
      if (!row) {
        return Promise.resolve(null)
      }
      row.state = input.state
      row.resultRequestId = input.resultRequestId
      row.resultCode = input.resultCode
      row.result = input.result
      return Promise.resolve(row)
    },
  ),
  release: vi.fn(
    (
      input: WorkspaceId & {
        id: string
        decider: { kind: string; id: string }
        attempts: number
        resultCode: string | null
      },
    ) => {
      const row = stagedFake.rows.find(
        (candidate) =>
          candidate.workspaceId === input.workspaceId &&
          candidate.id === input.id &&
          sameDecider(candidate, input),
      )
      if (!row) {
        return Promise.resolve(null)
      }
      row.state = "pending"
      row.attempts += 1
      row.deciderKind = null
      row.deciderId = null
      row.decidedAt = null
      row.resultCode = input.resultCode
      return Promise.resolve(row)
    },
  ),
  expireDue: vi.fn((input: { now: Date; limit: number }) => {
    const due = stagedFake.rows
      .filter((row) => row.state === "pending" && row.expiresAt <= input.now)
      .slice(0, input.limit)
    for (const row of due) {
      row.state = "expired"
    }
    return Promise.resolve(due.length)
  }),
  listStuckApproving: vi.fn((input: { staleBefore: Date; limit: number }) =>
    Promise.resolve(
      stagedFake.rows
        .filter(
          (row) =>
            row.state === "approving" && row.updatedAt < input.staleBefore,
        )
        .slice(0, input.limit),
    ),
  ),
  deleteClosedBefore: vi.fn((input: { before: Date; limit: number }) => {
    const gone = stagedFake.rows.filter(
      (row) =>
        row.state !== "pending" &&
        row.state !== "approving" &&
        row.updatedAt < input.before,
    )
    stagedFake.rows = stagedFake.rows.filter((row) => !gone.includes(row))
    return Promise.resolve(Math.min(gone.length, input.limit))
  }),
}

export const adsStagedChangeModule = {
  adsStagedChangeRepository: adsStagedChangeFake,
}
