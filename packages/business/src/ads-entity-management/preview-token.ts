import { distributedStore } from "@chatbotx.io/redis"
import { type AdsWriteActor, fingerprintOf } from "./write-claim"

/** A preview token lives this long and works once. */
export const PREVIEW_TOKEN_TTL_SECONDS = 10 * 60

type StoredPreview = {
  workspaceId: string
  actor: string
  inputHash: string
  /** What the preview decided that the input alone does not say (a budget's kind), handed back when the token is spent. */
  bound: string | null
}

const keyOf = (token: string): string => `ads:preview-token:${token}`

const actorKeyOf = (actor: AdsWriteActor): string =>
  actor.via === "builder"
    ? `member:${actor.userId}`
    : `token:${actor.credentialId}`

/**
 * Issues the token a preview hands to the apply call: bound to the workspace,
 * the actor and the exact input (hash), valid 10 minutes, usable once. Redis
 * failing throws: no token is better than one that cannot be spent once.
 */
export async function issuePreviewToken(input: {
  workspaceId: string
  actor: AdsWriteActor
  procedure: string
  inputParts: readonly unknown[]
  bound?: string
}): Promise<string> {
  const token = globalThis.crypto.randomUUID()
  const stored: StoredPreview = {
    workspaceId: input.workspaceId,
    actor: actorKeyOf(input.actor),
    inputHash: await fingerprintOf([input.procedure, ...input.inputParts]),
    bound: input.bound ?? null,
  }
  await distributedStore.put(keyOf(token), stored, PREVIEW_TOKEN_TTL_SECONDS)
  return token
}

export type PreviewTokenCheck =
  | { valid: true; bound?: string }
  | { valid: false; reason: "unknown" | "mismatch" }

/**
 * Spends the token. The take is atomic, so of two calls at once only one gets
 * it, and a token is spent even when it does not match (a token for another
 * workspace, actor or input is never usable again). Redis failing throws:
 * the caller must then not apply.
 */
export async function spendPreviewToken(input: {
  token: string
  workspaceId: string
  actor: AdsWriteActor
  procedure: string
  inputParts: readonly unknown[]
}): Promise<PreviewTokenCheck> {
  const stored = await distributedStore.take<StoredPreview>(keyOf(input.token))
  if (!stored) {
    return { valid: false, reason: "unknown" }
  }
  const inputHash = await fingerprintOf([input.procedure, ...input.inputParts])
  return stored.workspaceId === input.workspaceId &&
    stored.actor === actorKeyOf(input.actor) &&
    stored.inputHash === inputHash
    ? { valid: true, ...(stored.bound === null ? {} : { bound: stored.bound }) }
    : { valid: false, reason: "mismatch" }
}
