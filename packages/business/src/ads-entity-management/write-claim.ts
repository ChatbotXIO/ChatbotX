import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import { adsWriteException } from "./write-errors"

/** Who makes a write: a member (builder) or an API token (public API, CLI, MCP). */
export type AdsWriteActor =
  | { via: "builder"; userId: string }
  | {
      via: "token"
      credentialId: string
      /** The person behind the token when the credential is one person's (an MCP client acts for its user): two identities of one person are one person to the approval rule. */
      personId?: string
    }

/**
 * Whether the actor names one person: a builder member, or a token whose
 * credential is one person's (an MCP client's user, an account token's user).
 * A plain workspace token does not, so it can neither propose nor approve a
 * change that needs a second person (who held it cannot be told apart).
 */
export const actorHasPerson = (actor: AdsWriteActor): boolean =>
  actor.via === "builder" || actor.personId !== undefined

export const actorScopeOf = (actor: AdsWriteActor) =>
  actor.via === "builder"
    ? ({ actorKind: "member", actorId: actor.userId } as const)
    : ({ actorKind: "token", actorId: actor.credentialId } as const)

/** SHA-256 of the request's canonical text, hex (Web Crypto: this module is reachable from the builder's router, so no `node:crypto`). */
export async function fingerprintOf(
  parts: readonly unknown[],
): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(parts))
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes)
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
}

export type WriteClaim =
  | { kind: "claimed"; requestId: string }
  | { kind: "replay"; result: Record<string, unknown> }
  | { kind: "unavailable" }

/**
 * Takes the durable claim of a write request BEFORE anything is sent. A
 * database that cannot take it answers `unavailable`: the caller sends nothing.
 * The same caller scope, procedure and key come back as the stored answer
 * (`replay`), as `idempotencyKeyConflict` while the first call is still
 * running or in recovery, and as `idempotencyKeyReused` when the input differs.
 * Without a key every call is its own request.
 */
export async function claimWriteRequest(input: {
  workspaceId: string
  actor: AdsWriteActor
  procedure: string
  idempotencyKey: string | null
  fingerprint: string
  payload: Record<string, unknown>
}): Promise<WriteClaim> {
  let claim: Awaited<ReturnType<typeof adsChangeRepository.claimRequest>>
  try {
    claim = await adsChangeRepository.claimRequest({
      workspaceId: input.workspaceId,
      ...actorScopeOf(input.actor),
      procedure: input.procedure,
      idempotencyKey: input.idempotencyKey,
      fingerprint: input.fingerprint,
      payload: input.payload,
    })
  } catch (err) {
    logger.error(
      { err, workspaceId: input.workspaceId, procedure: input.procedure },
      "Ads write: the request could not be claimed; nothing was sent",
    )
    return { kind: "unavailable" }
  }
  if (claim.kind === "workspaceUnavailable") {
    return { kind: "unavailable" }
  }
  if (claim.kind === "claimed") {
    return { kind: "claimed", requestId: claim.request.id }
  }
  return answerOfStored(claim.request, input.fingerprint)
}

/** What a stored request of the same scope and key means for a new call: its answer, or why it has none. */
function answerOfStored(
  request: {
    fingerprint: string
    state: string
    result: Record<string, unknown> | null
  },
  fingerprint: string,
): WriteClaim {
  if (request.fingerprint !== fingerprint) {
    throw adsWriteException("keyReused")
  }
  if (request.state === "done" && request.result) {
    return { kind: "replay", result: request.result }
  }
  throw adsWriteException("inProgress")
}

/**
 * The stored answer of a key already used, looked up before write admission so
 * a retry of an applied change is answered even while writes are throttled or
 * switched off. Null when the key is new (or there is none).
 */
export async function findStoredWriteAnswer(input: {
  workspaceId: string
  actor: AdsWriteActor
  procedure: string
  idempotencyKey: string | null
  fingerprint: string
}): Promise<Extract<WriteClaim, { kind: "replay" }> | null> {
  if (input.idempotencyKey === null) {
    return null
  }
  try {
    const stored = await adsChangeRepository.findRequestByKey({
      workspaceId: input.workspaceId,
      ...actorScopeOf(input.actor),
      procedure: input.procedure,
      idempotencyKey: input.idempotencyKey,
    })
    return stored
      ? (answerOfStored(stored, input.fingerprint) as Extract<
          WriteClaim,
          { kind: "replay" }
        >)
      : null
  } catch (err) {
    if (err instanceof ChatbotXException) {
      throw err
    }
    logger.warn({ err }, "Ads write: stored request lookup failed")
    return null
  }
}
