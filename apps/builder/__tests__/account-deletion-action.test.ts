// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const requestAccountDeletion = vi.fn()

vi.mock("@chatbotx.io/business", () => ({
  userService: { requestAccountDeletion },
}))

vi.mock("@/lib/safe-action", () => ({
  authActionClientAllowPendingDeletion: {
    inputSchema: () => ({ action: (handler: unknown) => handler }),
  },
}))

const { requestAccountDeletion: requestAccountDeletionActionUntyped } =
  await import(
    "../src/features/account-deletion/actions/request-account-deletion"
  )
const requestAccountDeletionAction =
  requestAccountDeletionActionUntyped as unknown as (props: {
    ctx: { user: { id: string } }
  }) => Promise<{ status: "success" }>

beforeEach(() => {
  vi.clearAllMocks()
})

describe("requestAccountDeletion", () => {
  test("schedules deletion for the authenticated user", async () => {
    requestAccountDeletion.mockResolvedValue({
      scheduledDeletionAt: new Date("2026-11-13T12:00:00.000Z"),
    })

    await expect(
      requestAccountDeletionAction({ ctx: { user: { id: "user-1" } } }),
    ).resolves.toEqual({ status: "success" })
    expect(requestAccountDeletion).toHaveBeenCalledWith({
      actor: { userId: "user-1" },
      userId: "user-1",
    })
  })
})
