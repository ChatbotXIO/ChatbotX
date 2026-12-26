// @vitest-environment node

import { adsAttentionException } from "@chatbotx.io/business/ads-attention/errors"
import { adsSyncException } from "@chatbotx.io/business/ads-sync/errors"
import { call, type ErrorMap, onError } from "@orpc/server"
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
const { checkAdAccountErrors, listAttentionErrors } = await import(
  "@/features/ads/lib/attention-error-sets"
)

/** Throws `error` from a procedure declaring `errors`, as the attention operations do. */
const run = (errors: ErrorMap, error: Error) =>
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

describe("ads attention oRPC contract", () => {
  test("a forged list cursor is a declared 400 invalidCursor", async () => {
    await expect(
      run(listAttentionErrors, adsAttentionException("invalidCursor")),
    ).rejects.toMatchObject({
      code: "invalidCursor",
      status: 400,
      defined: true,
    })
  })

  test.each([
    [
      adsAttentionException("adAccountNoConnection"),
      "adAccountNoConnection",
      409,
    ],
    [adsAttentionException("invalidAdAccountId"), "invalidAdAccountId", 400],
    [
      adsAttentionException("adAccountListUnavailable"),
      "adAccountListUnavailable",
      503,
    ],
    [
      adsAttentionException("adAccountConnectionIncomplete"),
      "adAccountConnectionIncomplete",
      400,
    ],
    [adsSyncException("adAccountNotSynced"), "adAccountNotSynced", 404],
  ])("the account check's %#: declared with its code and status", async (error, code, status) => {
    await expect(run(checkAdAccountErrors, error)).rejects.toMatchObject({
      code,
      status,
      defined: true,
    })
  })
})
