import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  inArray,
  sql,
} from "../../client"
import type {
  AdsBudgetKind,
  AdsCreateOwnership,
  AdsCreateRequestState,
  AdsCreateResource,
  AdsCreateStepState,
} from "../../partials/ads-create"
import { adsCreateRequestModel, adsCreateStepModel } from "../../schema"
import type { AdsCreateRequestModel, AdsCreateStepModel } from "../../types"
import { workspaceRepository } from "../workspace/repository"
import {
  adsCommitmentRepository,
  lockSpendLedger,
} from "./commitment-repository"

export type AdsCreateScope = {
  workspaceId: string
  actorKind: string
  actorId: string
  kind: string
}

export type AdsCreateStepInput = {
  stepIndex: number
  parentStepIndex: number | null
  kind: string
  name: string
  payload: Record<string, unknown>
}

export type AdsCreateAcceptInput = AdsCreateScope & {
  idempotencyKey: string
  fingerprint: string
  network: string
  adAccountKey: string
  connectionKind: string
  connectionId: string
  payload: Record<string, unknown>
  steps: AdsCreateStepInput[]
  /** Budgets the steps reserve, written with the request (so a refusal leaves nothing); each is keyed `pending:` until its step holds an object. */
  commitments: {
    stepIndex: number
    budgetKind: AdsBudgetKind
    currency: string
    dailyMinor: string
  }[]
}

/** The proof a worker holds a request: the token it took the lease with. Every write of a run goes through it. */
export type AdsCreateFence = {
  workspaceId: string
  requestId: string
  leaseToken: string
}

export type AdsCreateStepPatch = {
  /** The step moves only when it is in one of these states: forward-only. */
  from: readonly AdsCreateStepState[]
  to: AdsCreateStepState
  attempt?: number
  vendorObjectId?: string | null
  ownership?: AdsCreateOwnership
  resources?: AdsCreateResource[]
  code?: string | null
  /** Adds one to the empty-read count and stamps the read time. */
  emptyRead?: boolean
  stampRead?: boolean
  stampFirstSent?: boolean
}

export type AdsCreateRequestPatch = {
  state: AdsCreateRequestState
  nextRunAt?: Date
  result?: Record<string, unknown> | null
  /** Keeps the poll count growing for the backoff; set when the run ends waiting on a read. */
  polled?: boolean
}

export type AdsCreateAcceptResult =
  | { kind: "claimed"; request: AdsCreateRequestModel }
  | { kind: "existing"; request: AdsCreateRequestModel }
  | { kind: "refused"; reason: string }
  | { kind: "workspaceUnavailable" }

/** Runs `write` under the purge fence: a workspace being purged takes nothing new. */
async function withWritableWorkspace<T>(
  workspaceId: string,
  tx: DatabaseClient,
  write: (client: DatabaseClient) => Promise<T>,
): Promise<T | "workspaceUnavailable"> {
  return await tx.transaction(async (client) => {
    if (
      !(await workspaceRepository.lockWorkspaceForChildWrite(
        { workspaceId },
        client,
      ))
    ) {
      return "workspaceUnavailable" as const
    }
    return await write(client)
  })
}

const stepValues = (
  input: { workspaceId: string; requestId: string },
  step: AdsCreateStepInput,
) => ({
  workspaceId: input.workspaceId,
  requestId: input.requestId,
  stepIndex: step.stepIndex,
  parentStepIndex: step.parentStepIndex,
  kind: step.kind,
  name: step.name,
  state: "intent" as const,
  ownership: "createdHere" as const,
  payload: step.payload,
})

export const adsCreateRepository = {
  /**
   * The durable claim of a create request, taken with its steps and its
   * reservations in ONE commit before anything is sent (the claim is the
   * outbox: a null `dispatchedAt` is what the sweep looks for). The same caller
   * scope, kind and key come back as `existing`. `guard` runs under the
   * workspace's spend lock, after the key lookup and before any insert: the
   * ledger it reads cannot change until this commit.
   */
  async acceptRequest(
    input: AdsCreateAcceptInput,
    options: {
      guard?: (client: DatabaseClient) => Promise<string | null>
    } = {},
    tx: DatabaseClient = db,
  ): Promise<AdsCreateAcceptResult> {
    const outcome = await withWritableWorkspace(
      input.workspaceId,
      tx,
      async (client): Promise<AdsCreateAcceptResult> => {
        await lockSpendLedger(input.workspaceId, client)
        const existing = await adsCreateRepository.findRequestByKey(
          input,
          client,
        )
        if (existing) {
          return { kind: "existing", request: existing }
        }
        const refusal = (await options.guard?.(client)) ?? null
        if (refusal !== null) {
          return { kind: "refused", reason: refusal }
        }
        const [request] = await client
          .insert(adsCreateRequestModel)
          .values({
            workspaceId: input.workspaceId,
            kind: input.kind,
            actorKind: input.actorKind,
            actorId: input.actorId,
            idempotencyKey: input.idempotencyKey,
            fingerprint: input.fingerprint,
            network: input.network,
            adAccountKey: input.adAccountKey,
            connectionKind: input.connectionKind,
            connectionId: input.connectionId,
            state: "queued",
            payload: input.payload,
          })
          .returning()
        if (!request) {
          throw new Error("AdsCreateRequest insert returned no row")
        }
        if (input.steps.length > 0) {
          await client
            .insert(adsCreateStepModel)
            .values(
              input.steps.map((step) =>
                stepValues(
                  { workspaceId: input.workspaceId, requestId: request.id },
                  step,
                ),
              ),
            )
        }
        await adsCommitmentRepository.reserve(
          client,
          input.commitments.map((commitment) => ({
            ...commitment,
            network: input.network,
            adAccountKey: input.adAccountKey,
            resourceKey: `pending:${request.id}:${commitment.stepIndex}`,
            workspaceId: input.workspaceId,
            requestId: request.id,
          })),
        )
        return { kind: "claimed", request }
      },
    )
    return outcome === "workspaceUnavailable"
      ? { kind: "workspaceUnavailable" }
      : outcome
  },

  /** The stored request of a caller scope, kind and key, without claiming anything. */
  async findRequestByKey(
    input: AdsCreateScope & { idempotencyKey: string },
    tx: DatabaseClient = db,
  ): Promise<AdsCreateRequestModel | null> {
    const [row] = await tx
      .select()
      .from(adsCreateRequestModel)
      .where(
        and(
          eq(adsCreateRequestModel.workspaceId, input.workspaceId),
          eq(adsCreateRequestModel.actorKind, input.actorKind),
          eq(adsCreateRequestModel.actorId, input.actorId),
          eq(adsCreateRequestModel.kind, input.kind),
          eq(adsCreateRequestModel.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1)
    return row ?? null
  },

  async findRequest(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ): Promise<AdsCreateRequestModel | null> {
    const [row] = await tx
      .select()
      .from(adsCreateRequestModel)
      .where(
        and(
          eq(adsCreateRequestModel.workspaceId, input.workspaceId),
          eq(adsCreateRequestModel.id, input.id),
        ),
      )
      .limit(1)
    return row ?? null
  },

  async listSteps(
    input: { workspaceId: string; requestId: string },
    tx: DatabaseClient = db,
  ): Promise<AdsCreateStepModel[]> {
    return await tx
      .select()
      .from(adsCreateStepModel)
      .where(
        and(
          eq(adsCreateStepModel.workspaceId, input.workspaceId),
          eq(adsCreateStepModel.requestId, input.requestId),
        ),
      )
      .orderBy(asc(adsCreateStepModel.stepIndex))
  },

  /**
   * The outbox sweep: hands out requests a worker may take (`queued`, or
   * `running` whose lease ran out) that were never dispatched or whose last
   * dispatch is older than `redispatchAfterMs` (a lost queue add or a lost
   * job). Counts the dispatch; the job id carries the count so a finished job
   * never blocks the next one.
   */
  async claimDue(
    input: { now: Date; limit: number; redispatchAfterMs: number },
    tx: DatabaseClient = db,
  ): Promise<AdsCreateRequestModel[]> {
    const nowText = input.now.toISOString()
    const claimed = await tx.execute<{ id: string }>(sql`
      UPDATE ${adsCreateRequestModel}
      SET "dispatchCount" = "dispatchCount" + 1, "dispatchedAt" = ${nowText}::timestamptz, "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" IN (
        SELECT "id" FROM ${adsCreateRequestModel}
        WHERE "state" IN ('queued', 'running')
          AND "nextRunAt" <= ${nowText}::timestamptz
          AND ("leaseUntil" IS NULL OR "leaseUntil" < ${nowText}::timestamptz)
          AND ("dispatchedAt" IS NULL OR "dispatchedAt" < ${nowText}::timestamptz - make_interval(secs => ${input.redispatchAfterMs / 1000}))
        ORDER BY "nextRunAt"
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id"
    `)
    const ids = claimed.rows.map((row) => row.id)
    return ids.length === 0
      ? []
      : await tx
          .select()
          .from(adsCreateRequestModel)
          .where(inArray(adsCreateRequestModel.id, ids))
  },

  /**
   * Hands a just-accepted request to the queue: stamps the first dispatch
   * generation, only while nobody has dispatched it. Null when it was already
   * handed over (the sweep or another caller).
   */
  async claimDispatch(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ): Promise<AdsCreateRequestModel | null> {
    const [row] = await tx
      .update(adsCreateRequestModel)
      .set({
        dispatchCount: sql`${adsCreateRequestModel.dispatchCount} + 1`,
        dispatchedAt: sql`CURRENT_TIMESTAMP`,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(
        and(
          eq(adsCreateRequestModel.workspaceId, input.workspaceId),
          eq(adsCreateRequestModel.id, input.id),
          eq(adsCreateRequestModel.state, "queued"),
          sql`${adsCreateRequestModel.dispatchedAt} IS NULL`,
        ),
      )
      .returning()
    return row ?? null
  },

  /**
   * The lease a cleanup takes: whatever the request's state, unless a worker
   * holds it. The request becomes `stopped` in the same statement, durably, so
   * no worker and no resume ever creates anything more for it. Null = a worker
   * (or another cleanup) holds it, or it is gone.
   */
  async takeCleanupLease(
    input: {
      workspaceId: string
      id: string
      leaseToken: string
      leaseMs: number
    },
    tx: DatabaseClient = db,
  ): Promise<AdsCreateRequestModel | null> {
    const [row] = await tx
      .update(adsCreateRequestModel)
      .set({
        state: "stopped",
        leaseToken: input.leaseToken,
        leaseUntil: sql`CURRENT_TIMESTAMP + make_interval(secs => ${input.leaseMs / 1000})`,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(
        and(
          eq(adsCreateRequestModel.workspaceId, input.workspaceId),
          eq(adsCreateRequestModel.id, input.id),
          sql`(${adsCreateRequestModel.leaseUntil} IS NULL OR ${adsCreateRequestModel.leaseUntil} < CURRENT_TIMESTAMP)`,
        ),
      )
      .returning()
    return row ?? null
  },

  /** Takes the worker lease; null when another worker owns the request (a live lease) or it is not workable. */
  async takeLease(
    input: {
      workspaceId: string
      id: string
      leaseToken: string
      leaseMs: number
      now: Date
      /** The dispatch generation of the job: an older job (a delayed queue delivery) takes nothing. Left out by a person's own action. */
      dispatchCount?: number
    },
    tx: DatabaseClient = db,
  ): Promise<AdsCreateRequestModel | null> {
    const nowText = input.now.toISOString()
    const [row] = await tx
      .update(adsCreateRequestModel)
      .set({
        state: "running",
        leaseToken: input.leaseToken,
        leaseUntil: sql`${nowText}::timestamptz + make_interval(secs => ${input.leaseMs / 1000})`,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(
        and(
          eq(adsCreateRequestModel.workspaceId, input.workspaceId),
          eq(adsCreateRequestModel.id, input.id),
          sql`${adsCreateRequestModel.state} IN ('queued', 'running')`,
          sql`${adsCreateRequestModel.nextRunAt} <= ${nowText}::timestamptz`,
          input.dispatchCount === undefined
            ? undefined
            : eq(adsCreateRequestModel.dispatchCount, input.dispatchCount),
          sql`(${adsCreateRequestModel.leaseUntil} IS NULL OR ${adsCreateRequestModel.leaseUntil} < ${nowText}::timestamptz)`,
        ),
      )
      .returning()
    return row ?? null
  },

  /** Pushes the lease forward while the caller still holds it; false = the lease was lost and the run must stop. */
  async renewLease(
    input: AdsCreateFence & { leaseMs: number },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(adsCreateRequestModel)
      .set({
        leaseUntil: sql`CURRENT_TIMESTAMP + make_interval(secs => ${input.leaseMs / 1000})`,
      })
      .where(
        and(
          eq(adsCreateRequestModel.workspaceId, input.workspaceId),
          eq(adsCreateRequestModel.id, input.requestId),
          eq(adsCreateRequestModel.leaseToken, input.leaseToken),
          sql`${adsCreateRequestModel.leaseUntil} > CURRENT_TIMESTAMP`,
        ),
      )
      .returning({ id: adsCreateRequestModel.id })
    return rows.length > 0
  },

  /**
   * Runs `write` while the caller's lease is valid, under the request row's
   * lock and the purge fence: a worker that lost its lease (or whose workspace
   * is being purged) writes nothing and sends nothing. Null = not held.
   */
  async withFence<T>(
    fence: AdsCreateFence,
    write: (client: DatabaseClient) => Promise<T>,
    tx: DatabaseClient = db,
  ): Promise<T | null> {
    const outcome = await withWritableWorkspace(
      fence.workspaceId,
      tx,
      async (client) => {
        const [held] = await client
          .select({ id: adsCreateRequestModel.id })
          .from(adsCreateRequestModel)
          .where(
            and(
              eq(adsCreateRequestModel.workspaceId, fence.workspaceId),
              eq(adsCreateRequestModel.id, fence.requestId),
              eq(adsCreateRequestModel.leaseToken, fence.leaseToken),
              sql`${adsCreateRequestModel.leaseUntil} > CURRENT_TIMESTAMP`,
            ),
          )
          .for("update")
        return held ? await write(client) : null
      },
    )
    return outcome === "workspaceUnavailable" ? null : outcome
  },

  /**
   * Moves one step forward (only from `patch.from`). A step that now holds an
   * object gives its reservation its real identity in the SAME transaction, so
   * a crash never leaves an object with a `pending:` reservation. False = the
   * step is not in a state the move starts from.
   */
  async updateStep(
    fence: AdsCreateFence,
    stepIndex: number,
    patch: AdsCreateStepPatch,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const moved = await adsCreateRepository.withFence(
      fence,
      async (client) => {
        if (!(await updateStepRow(client, fence, stepIndex, patch))) {
          return false
        }
        if (
          (patch.to === "created" || patch.to === "adopted") &&
          patch.vendorObjectId
        ) {
          await adsCommitmentRepository.bindReservation(client, {
            workspaceId: fence.workspaceId,
            requestId: fence.requestId,
            stepIndex,
            vendorObjectId: patch.vendorObjectId,
            resources: patch.resources ?? [],
          })
        }
        return true
      },
      tx,
    )
    return moved === true
  },

  /** Ends a run: stores the request's state, when it may next run, and gives the lease up. */
  async finishRun(
    fence: AdsCreateFence,
    patch: AdsCreateRequestPatch,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const done = await adsCreateRepository.withFence(
      fence,
      async (client) => {
        await client
          .update(adsCreateRequestModel)
          .set({
            state: patch.state,
            ...(patch.nextRunAt ? { nextRunAt: patch.nextRunAt } : {}),
            // A request that waits is picked up by the sweep at its time, not two minutes after the last dispatch.
            ...(patch.state === "queued" ? { dispatchedAt: null } : {}),
            ...(patch.result === undefined ? {} : { result: patch.result }),
            ...(patch.polled
              ? {
                  pollCount: sql`${adsCreateRequestModel.pollCount} + 1`,
                  pollingStartedAt: sql`COALESCE(${adsCreateRequestModel.pollingStartedAt}, CURRENT_TIMESTAMP)`,
                }
              : {}),
            finishedAt:
              patch.state === "done" || patch.state === "stopped"
                ? sql`COALESCE(${adsCreateRequestModel.finishedAt}, CURRENT_TIMESTAMP)`
                : null,
            leaseToken: null,
            leaseUntil: null,
            updatedAt: sql`CURRENT_TIMESTAMP`,
          })
          .where(eq(adsCreateRequestModel.id, fence.requestId))
        return true
      },
      tx,
    )
    return done === true
  },

  /**
   * A person's action on a request nobody is working on (no live lease): runs
   * `write` under the request row's lock. Null when a worker holds it or it is
   * gone: the caller says "in progress".
   */
  async withIdleRequest<T>(
    input: { workspaceId: string; id: string },
    write: (
      client: DatabaseClient,
      request: AdsCreateRequestModel,
    ) => Promise<T>,
    tx: DatabaseClient = db,
  ): Promise<T | null> {
    const outcome = await withWritableWorkspace(
      input.workspaceId,
      tx,
      async (client) => {
        const [request] = await client
          .select()
          .from(adsCreateRequestModel)
          .where(
            and(
              eq(adsCreateRequestModel.workspaceId, input.workspaceId),
              eq(adsCreateRequestModel.id, input.id),
              sql`(${adsCreateRequestModel.leaseUntil} IS NULL OR ${adsCreateRequestModel.leaseUntil} < CURRENT_TIMESTAMP)`,
            ),
          )
          .for("update")
        return request ? await write(client, request) : null
      },
    )
    return outcome === "workspaceUnavailable" ? null : outcome
  },

  /** Puts an idle request back in the queue (state and when), optionally resetting steps in the same lock. */
  async requeue(
    client: DatabaseClient,
    input: { id: string; state?: AdsCreateRequestState; nextRunAt?: Date },
  ): Promise<void> {
    await client
      .update(adsCreateRequestModel)
      .set({
        state: input.state ?? "queued",
        nextRunAt: input.nextRunAt ?? sql`CURRENT_TIMESTAMP`,
        // A person's action opens a new polling window.
        pollingStartedAt: null,
        pollCount: 0,
        finishedAt: null,
        dispatchedAt: null,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(eq(adsCreateRequestModel.id, input.id))
  },

  async updateStepUnderLock(
    client: DatabaseClient,
    input: { workspaceId: string; requestId: string },
    stepIndex: number,
    patch: AdsCreateStepPatch,
  ): Promise<boolean> {
    return await updateStepRow(client, input, stepIndex, patch)
  },

  /** Deletes up to `limit` answered requests older than `months`; steps and commitments go with them (cascade). */
  async deleteExpired(
    input: { now: Date; months: number; limit: number },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const deleted = await tx.execute<{ id: string }>(sql`
      DELETE FROM ${adsCreateRequestModel}
      WHERE "id" IN (
        SELECT "id" FROM ${adsCreateRequestModel}
        WHERE "finishedAt" IS NOT NULL AND "finishedAt" < ${input.now.toISOString()}::timestamptz - make_interval(months => ${input.months}::int)
        ORDER BY "finishedAt"
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id"
    `)
    return deleted.rows.length
  },
}

async function updateStepRow(
  client: DatabaseClient,
  scope: { workspaceId: string; requestId: string },
  stepIndex: number,
  patch: AdsCreateStepPatch,
): Promise<boolean> {
  const rows = await client
    .update(adsCreateStepModel)
    .set({
      state: patch.to,
      ...(patch.attempt === undefined ? {} : { attempt: patch.attempt }),
      ...(patch.vendorObjectId === undefined
        ? {}
        : { vendorObjectId: patch.vendorObjectId }),
      ...(patch.ownership === undefined ? {} : { ownership: patch.ownership }),
      ...(patch.resources === undefined ? {} : { resources: patch.resources }),
      ...(patch.code === undefined ? {} : { code: patch.code }),
      ...(patch.emptyRead
        ? { emptyReads: sql`${adsCreateStepModel.emptyReads} + 1` }
        : {}),
      ...(patch.emptyRead || patch.stampRead
        ? { lastReadAt: sql`CURRENT_TIMESTAMP` }
        : {}),
      ...(patch.stampFirstSent
        ? {
            firstSentAt: sql`COALESCE(${adsCreateStepModel.firstSentAt}, CURRENT_TIMESTAMP)`,
          }
        : {}),
      updatedAt: sql`CURRENT_TIMESTAMP`,
    })
    .where(
      and(
        eq(adsCreateStepModel.workspaceId, scope.workspaceId),
        eq(adsCreateStepModel.requestId, scope.requestId),
        eq(adsCreateStepModel.stepIndex, stepIndex),
        inArray(adsCreateStepModel.state, [...patch.from]),
      ),
    )
    .returning({ id: adsCreateStepModel.id })
  return rows.length > 0
}
