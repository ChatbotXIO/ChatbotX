import {
  CONNECT_LINK_DEFAULT_TTL_DAYS,
  type ConnectLinkBundleStatus,
  connectLinkBundleTokenAad,
  type IntegrationType,
} from "@chatbotx.io/database/partials"
import type {
  ConnectLinkBundleCursor,
  ConnectLinkBundleRank,
  ConnectLinkBundleRow,
} from "@chatbotx.io/database/repositories"
import { encryptUtils } from "@chatbotx.io/encryption"
import { isBigintId } from "@chatbotx.io/utils/bigint-id"
import { z } from "zod"
import {
  connectLinkProviderNotConnectableException,
  validationException,
} from "../errors"
import { hashToken } from "../workspace-api-token/credentials"

export const CONNECT_LINK_BUNDLE_TOKEN_PREFIX = "cbx_clb_"

const DAY_MS = 24 * 60 * 60 * 1000
const CURSOR_PATTERN = /^(\d{1,16}):([01]):(\d+)$/

const encryptedTokenSchema = z.object({ token: z.string().min(1) })

/** Decrypts a link's stored token; the ciphertext is bound to its workspace and id. */
export const openBundleToken = async (
  sealed: Parameters<typeof encryptUtils.decryptObject>[0],
  bundle: Pick<ConnectLinkBundleRow, "id" | "workspaceId">,
): Promise<string> =>
  (
    await encryptUtils.decryptObject(
      sealed,
      encryptedTokenSchema,
      connectLinkBundleTokenAad(bundle.workspaceId, bundle.id),
    )
  ).token

/** Only the hash of a per-card attempt token is stored. */
export const attemptTokenHash = (attemptToken: string) =>
  hashToken(`connect-link-bundle-attempt:${attemptToken}`)

export type ConnectLinkBundleView = {
  bundle: ConnectLinkBundleRow
  status: ConnectLinkBundleStatus
  /** Accounts connected through this link whose Connection is still live. */
  connectedAccountCount: number
}

export const deriveConnectLinkBundleStatus = (
  bundle: Pick<ConnectLinkBundleRow, "revokedAt" | "expiresAt">,
  now: Date = new Date(),
): ConnectLinkBundleStatus => {
  if (bundle.revokedAt) {
    return "turned_off"
  }
  return bundle.expiresAt && bundle.expiresAt <= now ? "expired" : "active"
}

const defaultName = (now: Date): string =>
  `Link ${now.toISOString().slice(0, 10)}`

export const normalizeName = (name: string | undefined, now: Date): string =>
  name?.trim() || defaultName(now)

export const resolveExpiry = (
  expiresInDays: number | null | undefined,
  now: Date,
): Date | null => {
  if (expiresInDays === null) {
    return null
  }
  return new Date(
    now.getTime() + (expiresInDays ?? CONNECT_LINK_DEFAULT_TTL_DAYS) * DAY_MS,
  )
}

/** Non-empty and deduplicated, keeping the caller's order. */
export const normalizeProviders = (
  providers: readonly IntegrationType[],
): IntegrationType[] => {
  const unique = [...new Set(providers)]
  if (unique.length === 0) {
    throw validationException("providers", "Choose at least one channel.")
  }
  return unique
}

/** A channel may be added only while it is offered; keeping one already on the link is always allowed. */
export const assertAddedProvidersEligible = (input: {
  providers: readonly IntegrationType[]
  current: readonly IntegrationType[]
  eligible: readonly IntegrationType[]
}) => {
  const rejected = input.providers.filter(
    (provider) =>
      !(input.current.includes(provider) || input.eligible.includes(provider)),
  )
  if (rejected.length > 0) {
    throw connectLinkProviderNotConnectableException(rejected)
  }
}

/** `<asOf ms>:<rank>:<id>`: the first page fixes `asOf`, every later page ranks against it. */
export const encodeCursor = (row: {
  asOf: Date
  rank: ConnectLinkBundleRank
  id: string
}): string => `${row.asOf.getTime()}:${row.rank}:${row.id}`

export const decodeCursor = (
  cursor: string | undefined,
): { asOf: Date; after: ConnectLinkBundleCursor } | undefined => {
  if (!cursor) {
    return
  }
  const match = CURSOR_PATTERN.exec(cursor)
  if (!(match && isBigintId(match[3]))) {
    throw validationException("cursor", "Invalid cursor.")
  }
  const asOf = new Date(Number(match[1]))
  if (Number.isNaN(asOf.getTime())) {
    throw validationException("cursor", "Invalid cursor.")
  }
  return {
    asOf,
    after: { rank: match[2] === "0" ? 0 : 1, id: match[3] },
  }
}

/** What an edit changed, for the audit log: the name and the channels only, never the token. */
export const describeBundleUpdate = (
  before: ConnectLinkBundleRow,
  after: ConnectLinkBundleRow,
): string => {
  const changes: string[] = []
  if (before.name !== after.name) {
    changes.push(`renamed to "${after.name}"`)
  }
  const added = after.providers.filter(
    (provider) => !before.providers.includes(provider),
  )
  if (added.length > 0) {
    changes.push(`added ${added.join(", ")}`)
  }
  const removed = before.providers.filter(
    (provider) => !after.providers.includes(provider),
  )
  if (removed.length > 0) {
    changes.push(`removed ${removed.join(", ")}`)
  }
  const detail = changes.length > 0 ? `: ${changes.join("; ")}` : ""
  return `updated connect link bundle "${after.id}"${detail}`
}
