import { beforeEach, describe, expect, test, vi } from "vitest"

const transition = vi.fn()

vi.mock("@chatbotx.io/database/repositories", () => ({
  socialPostApprovalRepository: { applyTransition: transition },
}))

const {
  SOCIAL_POST_APPROVAL_NOT_ALLOWED_CODE,
  NEEDS_HUMAN_APPROVAL_CODE,
  applyApprovalTransition,
  assertApprovalAllowsPublishing,
} = await import("../src/social-post/approval-transitions")

const tx = { kind: "tx" } as never
const member = { kind: "member", userId: "u1" } as const
const system = { kind: "system" } as const
const STATES = ["pending", "approved", "rejected", "expired"] as const

beforeEach(() => {
  transition.mockReset()
  transition.mockResolvedValue(true)
})

describe("the approval transition table, through applyApprovalTransition", () => {
  const attempt = async (
    decider: typeof member | typeof system,
    from: (typeof STATES)[number],
    to: (typeof STATES)[number],
  ) => {
    transition.mockClear()
    try {
      await applyApprovalTransition(tx, {
        decider,
        from,
        id: "p1",
        to,
        workspaceId: "w1",
      })
    } catch {
      // A refused move is read from whether the repository was reached.
    }
    return transition.mock.calls.length > 0
  }

  const allowed = async (decider: typeof member | typeof system) => {
    const moves: string[] = []
    for (const from of STATES) {
      for (const to of STATES) {
        if (await attempt(decider, from, to)) {
          moves.push(`${from}>${to}`)
        }
      }
    }
    return moves
  }

  test("a member may make exactly the five moves of the plan, the expiry job exactly one", async () => {
    expect(await allowed(member)).toEqual([
      "pending>approved",
      "pending>rejected",
      "rejected>approved",
      "expired>approved",
      "expired>rejected",
    ])
    expect(await allowed(system)).toEqual(["pending>expired"])
  })

  test("approved is final and nothing returns to pending", async () => {
    for (const decider of [member, system]) {
      for (const to of STATES) {
        expect(await attempt(decider, "approved", to)).toBe(false)
      }
      for (const from of STATES) {
        expect(await attempt(decider, from, "pending")).toBe(false)
      }
    }
  })
})

describe("assertApprovalAllowsPublishing", () => {
  test.each([
    "pending",
    "expired",
    "rejected",
  ] as const)("a %s post is refused with 403 needsHumanApproval", (approvalState) => {
    expect(() => assertApprovalAllowsPublishing({ approvalState })).toThrow(
      expect.objectContaining({
        code: NEEDS_HUMAN_APPROVAL_CODE,
        httpStatusCode: 403,
      }),
    )
  })

  test.each([
    null,
    undefined,
    "approved",
  ] as const)("an ordinary or approved post (%s) is allowed", (approvalState) => {
    expect(() =>
      assertApprovalAllowsPublishing({ approvalState }),
    ).not.toThrow()
  })
})

describe("applyApprovalTransition", () => {
  test("a member's decision records who decided", async () => {
    await expect(
      applyApprovalTransition(tx, {
        decider: member,
        from: "pending",
        id: "p1",
        to: "approved",
        workspaceId: "w1",
      }),
    ).resolves.toBe(true)

    expect(transition).toHaveBeenCalledWith(
      {
        from: "pending",
        id: "p1",
        to: "approved",
        workspaceId: "w1",
      },
      tx,
    )
  })

  test("the expiry job records no member", async () => {
    await applyApprovalTransition(tx, {
      decider: system,
      from: "pending",
      id: "p1",
      to: "expired",
      workspaceId: "w1",
    })

    expect(transition).toHaveBeenCalledWith(
      expect.objectContaining({ to: "expired" }),
      tx,
    )
  })

  test("a move outside the table, or the system approving, is refused before any write", async () => {
    for (const props of [
      { decider: member, from: "approved", to: "pending" },
      { decider: member, from: "rejected", to: "pending" },
      { decider: system, from: "pending", to: "approved" },
      { decider: member, from: "pending", to: "expired" },
    ] as const) {
      await expect(
        applyApprovalTransition(tx, { ...props, id: "p1", workspaceId: "w1" }),
      ).rejects.toMatchObject({
        code: SOCIAL_POST_APPROVAL_NOT_ALLOWED_CODE,
        httpStatusCode: 409,
      })
    }
    expect(transition).not.toHaveBeenCalled()
  })

  test("a post that is no longer in the state returns false so the caller can say alreadyDecided", async () => {
    transition.mockResolvedValue(false)

    await expect(
      applyApprovalTransition(tx, {
        decider: member,
        from: "pending",
        id: "p1",
        to: "rejected",
        workspaceId: "w1",
      }),
    ).resolves.toBe(false)
  })
})
