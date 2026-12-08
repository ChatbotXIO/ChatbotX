// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act } from "react"
import { toast } from "sonner"
import { describe, expect, test, vi } from "vitest"
import { state } from "./meta-business-agent-panel.mocks"
import {
  CHECKLIST,
  LINKS,
  overview,
  panelHarness,
} from "./meta-business-agent-panel.test-utils"

vi.mock("next-intl", async () =>
  (await import("./meta-business-agent-panel.mocks")).nextIntlMock(),
)
vi.mock("sonner", async () =>
  (await import("./meta-business-agent-panel.mocks")).sonnerMock(),
)
vi.mock("next/link", async () =>
  (await import("./meta-business-agent-panel.mocks")).nextLinkMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/tooltip", async () =>
  (await import("./meta-business-agent-panel.mocks")).tooltipMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/dialog", async () =>
  (await import("./meta-business-agent-panel.mocks")).dialogMock(),
)
vi.mock("@tanstack/react-query", async () =>
  (await import("./meta-business-agent-panel.mocks")).reactQueryMock(),
)
vi.mock("@/lib/orpc/query", async () =>
  (await import("./meta-business-agent-panel.mocks")).orpcQueryMock(),
)

const READY_CHECKLIST = {
  ...CHECKLIST,
  instructions: { active: 1, inReview: 0, blocked: 0 },
}
const IDS = { workspaceId: "ws-1", inboxId: "inbox-1" }
const ROLES_KEY = "wa.getWhatsappRoutingRolesAPI"
const SYNC_KEY = "wa.syncWhatsappRoutingRolesAPI"
const snapshot = (roles: string[], isStandby = true) => ({
  enabled: true,
  roles,
  isStandby,
  checkedAt: new Date().toISOString(),
})

describe("Go-live steps and turn off", () => {
  const h = panelHarness()
  const {
    container,
    render,
    setSummary,
    buttonByText,
    click,
    invalidatedKeys,
    text,
  } = h

  const setStatus = (status: string) => {
    state.queries["mba.get"] = {
      data: { ...overview(status), checklist: READY_CHECKLIST },
    }
  }
  /** Opens the dialog at a step through the card button that leads there. */
  const openAt = (
    status: string,
    button: string,
    summary: Record<string, unknown> = {},
  ) => {
    setStatus(status)
    setSummary(summary)
    render()
    click(buttonByText(button))
  }
  const onTurnOnStep = (summary: Record<string, unknown> = {}) => {
    openAt("off", "actions.turnOnForTestNumbers", summary)
    state.queries[ROLES_KEY] = {
      data: snapshot(["customer_service", "escalation"]),
    }
    render()
  }

  test("turning on sends test numbers only, then checks the routing", async () => {
    onTurnOnStep()
    click(buttonByText("goLive.next.turnOn"))
    expect(state.mutations["mba.enable"].mutate).toHaveBeenCalledWith({
      ...IDS,
      audience: "testNumbersOnly",
    })
    await act(async () => {
      await state.mutations["mba.enable"].options.onSuccess()
    })
    expect(invalidatedKeys()).toEqual(
      expect.arrayContaining(["get", "getAudience"]),
    )
    expect(state.mutations[SYNC_KEY].mutate).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      integrationWhatsappId: "wa-1",
    })
  })

  test("the roles change after turning on is generated from the roles before and after", async () => {
    onTurnOnStep()
    click(buttonByText("goLive.next.turnOn"))
    await act(async () => {
      await state.mutations[SYNC_KEY].options.onMutate?.()
    })
    expect(text()).toContain("verify.checking")
    await act(async () => {
      await state.mutations[SYNC_KEY].options.onSuccess(
        snapshot(["escalation"]),
      )
    })
    expect(text()).toContain("verify.lost")
    expect(text()).toContain("conversationRouting.roles.customer_service")
    expect(text()).toContain("verify.held")
    expect(text()).toContain("conversationRouting.roles.escalation")
    setStatus("liveForTestNumbers")
    render()
    expect(buttonByText("goLive.next.next")).toBeDefined()
  })

  test("a failed check says so and offers Try again once the agent is on", async () => {
    onTurnOnStep()
    setStatus("liveForTestNumbers")
    render()
    await act(async () => {
      await state.mutations[SYNC_KEY].options.onError(new Error("meta"))
    })
    expect(text()).toContain("verify.failed")
    // Why it may fail, and where it is fixed: the routing settings in Meta.
    expect(text()).toContain("verify.failedWhy")
    expect(container.querySelector(`a[href="${LINKS.routing}"]`)).not.toBeNull()
    click(buttonByText("goLive.next.tryAgain"))
    expect(state.mutations[SYNC_KEY].mutate).toHaveBeenCalled()
  })

  test("an agent that is already on offers Check routing instead of turning on again", () => {
    openAt("liveForTestNumbers", "actions.messageFromTestPhone")
    click(buttonByText("goLive.back"))
    expect(buttonByText("goLive.next.checkRouting")).toBeDefined()
    expect(buttonByText("goLive.next.turnOn")).toBeUndefined()
  })

  test("a Meta blocker keeps the dialog open with its fix link", async () => {
    onTurnOnStep()
    click(buttonByText("goLive.next.turnOn"))
    await act(() => {
      state.mutations["mba.enable"].options.onError(
        new ORPCError("metaBusinessAgentPaymentRequired"),
      )
    })
    expect(text()).toContain("enable.payment")
    expect(container.querySelector(`a[href="${LINKS.billing}"]`)).not.toBeNull()
    expect(invalidatedKeys()).toContain("get")
  })

  test("after a blocker, the retry hint names the button that is really there", async () => {
    onTurnOnStep()
    click(buttonByText("goLive.next.turnOn"))
    await act(() => {
      state.mutations["mba.enable"].options.onError(
        new ORPCError("metaBusinessAgentRoutingSetupRequired"),
      )
    })
    expect(text()).toContain(
      'enable.afterFixing:{"action":"metaBusinessAgent.goLive.next.turnOn"}',
    )
  })

  test("any other enable failure is a toast and still refreshes the overview", async () => {
    onTurnOnStep()
    click(buttonByText("goLive.next.turnOn"))
    await act(async () => {
      await state.mutations["mba.enable"].options.onError(
        new ORPCError("conflict"),
      )
    })
    expect(toast.error).toHaveBeenCalledWith(
      "metaBusinessAgent.errors.conflict",
    )
    expect(invalidatedKeys()).toContain("get")
  })

  test("Turn on waits until the routing roles were read", () => {
    openAt("off", "actions.turnOnForTestNumbers")
    state.queries[ROLES_KEY] = { isPending: true }
    render()
    expect(buttonByText("goLive.next.turnOn").disabled).toBe(true)
  })

  test("turning off refreshes the cached roles, and Turn on waits for a background refetch", async () => {
    setStatus("live")
    setSummary({})
    state.queries[ROLES_KEY] = { data: snapshot(["escalation"]) }
    render()
    click(buttonByText("status.turnOff"))
    state.invalidate.mockClear()
    await act(async () => {
      await state.mutations["mba.disable"].options.onSuccess()
    })
    expect(state.invalidate).toHaveBeenCalledWith({
      queryKey: ["wa", "getWhatsappRoutingRolesAPI"],
    })
    setStatus("off")
    setSummary({})
    state.queries[ROLES_KEY] = {
      data: snapshot(["escalation"]),
      isFetching: true,
    }
    render()
    click(buttonByText("actions.turnOnForTestNumbers"))
    expect(buttonByText("goLive.next.turnOn").disabled).toBe(true)
    state.queries[ROLES_KEY] = {
      data: snapshot(["escalation"]),
      isFetching: false,
    }
    render()
    expect(buttonByText("goLive.next.turnOn").disabled).toBe(false)
  })

  test("without a pre-enable snapshot the dialog shows only what is still held", async () => {
    onTurnOnStep()
    state.queries[ROLES_KEY] = { data: null }
    render()
    click(buttonByText("goLive.next.turnOn"))
    await act(async () => {
      await state.mutations[SYNC_KEY].options.onSuccess(
        snapshot(["escalation"]),
      )
    })
    expect(text()).toContain("verify.held")
    expect(text()).not.toContain("verify.lost")
  })

  test("checking an agent that was already on never claims roles were lost", async () => {
    openAt("liveForTestNumbers", "actions.messageFromTestPhone")
    state.queries[ROLES_KEY] = {
      data: snapshot(["customer_service", "escalation"]),
    }
    render()
    click(buttonByText("goLive.back"))
    click(buttonByText("goLive.next.checkRouting"))
    await act(async () => {
      await state.mutations[SYNC_KEY].options.onSuccess(
        snapshot(["escalation"]),
      )
    })
    expect(text()).toContain("verify.held")
    expect(text()).not.toContain("verify.lost")
  })

  test("a passed check is void once the agent is turned off", async () => {
    openAt("liveForTestNumbers", "actions.answerEveryone")
    await act(async () => {
      await state.mutations[SYNC_KEY].options.onSuccess(
        snapshot(["escalation"]),
      )
    })
    expect(buttonByText("goLive.next.answerEveryone").disabled).toBe(false)
    setStatus("off")
    render()
    expect(text()).toContain("everyone.locked")
    expect(buttonByText("goLive.next.answerEveryone").disabled).toBe(true)
    click(buttonByText("goLive.back"))
    click(buttonByText("goLive.back"))
    expect(buttonByText("goLive.next.turnOn")).toBeDefined()
  })

  describe("routing step warning", () => {
    const routingStep = (
      roles: ReturnType<typeof snapshot> | null,
      summary: Record<string, unknown> = {},
    ) => {
      onTurnOnStep(summary)
      state.queries[ROLES_KEY] = { data: roles }
      click(buttonByText("goLive.back"))
    }

    test("without the escalation role, customers outside the list get no reply", () => {
      routingStep(snapshot(["customer_service"]))
      expect(text()).toContain("warning.wontReply")
      expect(text()).toContain("routing.escalationMissing")
      expect(
        container.querySelector(`a[href="${LINKS.routing}"]`),
      ).not.toBeNull()
    })

    test("with all three prerequisites, the wait is bounded", () => {
      routingStep(snapshot(["escalation"]))
      expect(text()).toContain("warning.mayWait")
    })

    test("reply monitoring unavailable names it as the missing prerequisite", () => {
      routingStep(snapshot(["escalation"]), {
        noReplySeen: {
          state: "ready",
          pending: 0,
          autoTaken7d: 0,
          flagged: 0,
          monitoring: "unavailable",
        },
      })
      expect(text()).toContain("warning.mayNotReply")
      expect(text()).toContain("missing.monitoring")
    })

    test("an unreadable test list names it", () => {
      routingStep(snapshot(["escalation"]))
      setSummary({ testNumbers: { state: "unavailable" } })
      render()
      expect(text()).toContain("missing.testList")
    })

    test("missing standby visibility links to the routing settings", () => {
      routingStep(snapshot(["escalation"], false))
      expect(text()).toContain("enable.notVisible")
      expect(text()).toContain("enable.routingPath")
    })
  })

  describe("test numbers step", () => {
    const testNumbersStep = (count: number) => {
      openAt("off", "actions.turnOnForTestNumbers")
      setSummary({ testNumbers: { state: "ready", count, max: 20 } })
      render()
      click(buttonByText("goLive.back"))
      click(buttonByText("goLive.back"))
    }

    test("with no test numbers, Next stays disabled", () => {
      testNumbersStep(0)
      expect(buttonByText("goLive.next.next").disabled).toBe(true)
    })

    test("Add a test number opens the audience dialog", () => {
      testNumbersStep(2)
      expect(text()).toContain('testNumbers.count:{"count":2}')
      click(buttonByText("actions.addTestNumber"))
      expect(container.querySelectorAll('[data-testid="dialog"]')).toHaveLength(
        1,
      )
      expect(text()).not.toContain("goLive.title")
    })
  })

  describe("answer everyone", () => {
    const everyoneStep = () =>
      openAt("liveForTestNumbers", "actions.answerEveryone")

    test("is locked until the routing check passed", () => {
      everyoneStep()
      expect(text()).toContain("everyone.locked")
      expect(buttonByText("goLive.next.answerEveryone").disabled).toBe(true)
    })

    test("Meta refusing everyone for a missing payment method stays on the step with the billing fix", async () => {
      everyoneStep()
      await act(async () => {
        await state.mutations[SYNC_KEY].options.onSuccess(
          snapshot(["escalation"]),
        )
      })
      click(buttonByText("goLive.next.answerEveryone"))
      await act(async () => {
        await state.mutations["mba.updateAudience"].options.onError(
          new ORPCError("metaBusinessAgentPaymentRequired"),
        )
      })
      expect(text()).toContain("enable.payment")
      expect(toast.error).not.toHaveBeenCalled()
      expect(text()).toContain(
        'enable.afterFixing:{"action":"metaBusinessAgent.goLive.next.answerEveryone"}',
      )
    })

    test("after the check it shows the payment note and answers everyone", async () => {
      everyoneStep()
      await act(async () => {
        await state.mutations[SYNC_KEY].options.onSuccess(
          snapshot(["escalation"]),
        )
      })
      expect(text()).toContain("everyone.payment")
      expect(
        container.querySelector(`a[href="${LINKS.billing}"]`),
      ).not.toBeNull()
      click(buttonByText("goLive.next.answerEveryone"))
      expect(state.mutations["mba.updateAudience"].mutate).toHaveBeenCalledWith(
        {
          ...IDS,
          audience: "everyone",
        },
      )
      state.invalidate.mockClear()
      await act(async () => {
        await state.mutations["mba.updateAudience"].options.onSuccess()
      })
      expect(invalidatedKeys()).toEqual(
        expect.arrayContaining(["get", "getAudience"]),
      )
      expect(text()).toContain("steps.confirmReply.body")
    })

    test("a failed change shows the error and refreshes the audience", async () => {
      everyoneStep()
      await act(async () => {
        await state.mutations["mba.updateAudience"].options.onError(
          new ORPCError("conflict"),
        )
      })
      expect(toast.error).toHaveBeenCalledWith(
        "metaBusinessAgent.errors.conflict",
      )
      expect(invalidatedKeys()).toContain("getAudience")
    })
  })

  describe("turn off", () => {
    test("Turn off opens the dialog and confirming disables the agent", async () => {
      setStatus("live")
      setSummary({})
      render()
      click(buttonByText("status.turnOff"))
      expect(text()).toContain("disable.title")
      click(buttonByText("disable.confirm"))
      expect(state.mutations["mba.disable"].mutate).toHaveBeenCalledWith(IDS)
      await act(async () => {
        await state.mutations["mba.disable"].options.onSuccess()
      })
      expect(invalidatedKeys()).toContain("get")
      expect(toast.success).toHaveBeenCalledWith("messages.savedSuccessfully")
    })

    test("the confirm button is disabled while the mutation is pending", () => {
      setStatus("live")
      setSummary({})
      state.pending["mba.disable"] = true
      render()
      click(buttonByText("status.turnOff"))
      expect(buttonByText("disable.confirm").disabled).toBe(true)
    })

    test("a failed disable shows the error and still refreshes the overview", async () => {
      setStatus("live")
      setSummary({})
      render()
      click(buttonByText("status.turnOff"))
      await act(async () => {
        await state.mutations["mba.disable"].options.onError(
          new ORPCError("conflict"),
        )
      })
      expect(toast.error).toHaveBeenCalledWith(
        "metaBusinessAgent.errors.conflict",
      )
      expect(invalidatedKeys()).toContain("get")
    })
  })
})
