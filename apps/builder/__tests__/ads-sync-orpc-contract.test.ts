// @vitest-environment node

import { adsSyncException } from "@chatbotx.io/business/ads-sync/errors"
import { call, onError } from "@orpc/server"
import { describe, expect, test, vi } from "vitest"

vi.mock("@/lib/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn() },
}))

vi.mock("@/middlewares/auth", () => ({ authMiddleware: {} }))
vi.mock("@/middlewares/channel-api-token-auth", () => ({
  channelApiTokenAuthMidddleware: {},
}))
vi.mock("@/middlewares/workspace-token-auth", () => ({
  workspaceTokenAuthMidddleware: {},
}))
vi.mock("@/lib/workspace/authorize-workspace-access", () => ({
  DENIAL_MESSAGES: {
    trialExpired: "Trial expired",
    macLimitReached: "Monthly active contact limit reached",
  },
}))

const { base } = await import("@/middlewares/context")
const { mapKnownOrpcErrors } = await import("@/orpc")
const { commonApiErrors } = await import("@/lib/orpc/orpc-error-helper")
const { rediscoverAdAccountsErrors, syncAdAccountErrors } = await import(
  "@/features/ads/lib/sync-error-sets"
)

/** Throws `error` from a procedure declaring the sync errors, as `ads.syncAdAccount` does. */
const run = (
  error: Error,
  errors:
    | typeof syncAdAccountErrors
    | typeof rediscoverAdAccountsErrors = syncAdAccountErrors,
) =>
  call(
    base
      .errors({ ...commonApiErrors, ...errors })
      .use(onError(mapKnownOrpcErrors))
      .handler(() => {
        throw error
      }),
    {},
    { context: { headers: new Headers() } },
  )

describe("ad sync oRPC contract", () => {
  test("the cooldown reaches the caller with its retryAfterSeconds", async () => {
    await expect(
      run(adsSyncException("syncCooldown", { retryAfterSeconds: 240 })),
    ).rejects.toMatchObject({
      code: "adsSyncCooldown",
      status: 429,
      defined: true,
      data: { retryAfterSeconds: 240 },
    })
  })

  test("a sync in progress reaches the caller with its retryAfterSeconds", async () => {
    await expect(
      run(adsSyncException("syncInProgress", { retryAfterSeconds: 60 })),
    ).rejects.toMatchObject({
      code: "adsSyncInProgress",
      status: 409,
      defined: true,
      data: { retryAfterSeconds: 60 },
    })
  })

  test("a rediscovery inside its cooldown reaches the caller with its retryAfterSeconds, and no connection is a 409", async () => {
    await expect(
      run(
        adsSyncException("rediscoveryCooldown", { retryAfterSeconds: 120 }),
        rediscoverAdAccountsErrors,
      ),
    ).rejects.toMatchObject({
      code: "adsRediscoveryCooldown",
      status: 429,
      defined: true,
      data: { retryAfterSeconds: 120 },
    })
    await expect(
      run(adsSyncException("noAdsConnection"), rediscoverAdAccountsErrors),
    ).rejects.toMatchObject({ code: "adsNoConnection", status: 409 })
  })
})
