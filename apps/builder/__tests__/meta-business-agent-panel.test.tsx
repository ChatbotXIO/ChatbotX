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

describe("MetaBusinessAgentPanel", () => {
  const h = panelHarness()
  const {
    container,
    render,
    setOverview,
    buttonsByText,
    buttonByText,
    click,
    invalidatedKeys,
    text,
    precedes,
    slot,
    hasIcon,
    inOrder,
    textNode,
  } = h
  const titleOf = (title: string) =>
    slot("card-title").find((node) => node.textContent?.includes(title)) ?? null

  test("shows the skeleton while the overview loads", () => {
    state.queries["mba.get"] = { isPending: true }
    render()
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBe(6)
  })

  test.each([
    ["notSupported", "states.notSupported.title"],
    ["unavailable", "states.unavailable.title"],
    ["termsRequired", "states.termsRequired.title"],
    ["noAccess", "states.noAccess.title"],
    ["notSetUp", "states.notSetUp.title"],
  ])("renders the %s card without the checklist or test chat", (status, key) => {
    setOverview(status, false)
    render()
    expect(container.textContent).toContain(key)
    expect(container.textContent).not.toContain("checklist.title")
    expect(container.textContent).not.toContain("testChat.title")
  })

  test("unavailable shows Meta's reason", () => {
    state.queries["mba.get"] = {
      data: { ...overview("unavailable", false), unavailableReason: "No" },
    }
    render()
    expect(container.textContent).toContain('"reason":"No"')
  })

  test("termsRequired links to WhatsApp Manager and can check again", () => {
    setOverview("termsRequired", false)
    render()
    expect(
      container.querySelector(`a[href="${LINKS.whatsappManager}"]`),
    ).not.toBeNull()
    click(buttonByText("checkAgain"))
    expect(state.refetch).toHaveBeenCalled()
  })

  test("noAccess links an admin to the settings tab to reconnect", () => {
    setOverview("noAccess", false)
    render()
    expect(
      container.querySelector('a[href="/space/ws-1/whatsapps/wa-1/settings"]'),
    ).not.toBeNull()
  })

  test("notSetUp: Set up runs the setup mutation, which invalidates the overview", async () => {
    setOverview("notSetUp", false)
    render()
    click(buttonByText("states.notSetUp.action"))
    expect(state.mutations["mba.setup"].mutate).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
    })
    await act(async () => {
      await state.mutations["mba.setup"].options.onSuccess(
        overview("notSetUp", false),
      )
    })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ["mba", "get"] })
  })

  test("a failed setup shows the error and refreshes the overview, which may have changed at Meta", async () => {
    setOverview("notSetUp", false)
    render()
    click(buttonByText("states.notSetUp.action"))
    await act(async () => {
      await state.mutations["mba.setup"].options.onError(
        new ORPCError("metaBusinessAgentUnavailable"),
      )
    })
    expect(toast.error).toHaveBeenCalledWith(
      "metaBusinessAgent.errors.unavailable",
    )
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ["mba", "get"] })
  })

  test("preparing while setup is pending, with no Set up button", () => {
    setOverview("notSetUp", false)
    state.pending["mba.setup"] = true
    render()
    expect(container.textContent).toContain("states.preparing.title")
    expect(buttonByText("states.notSetUp.action")).toBeUndefined()
  })

  test("off: progress, checklist rows, test chat and Go live", () => {
    setOverview("off")
    render()
    expect(container.textContent).toContain('"done":3')
    expect(container.textContent).toContain("status.off")
    expect(container.textContent).toContain("checklist.instructions.title")
    expect(container.textContent).toContain("testChat.title")
    expect(buttonByText("status.goLive")).toBeDefined()
    expect(buttonByText("status.turnOff")).toBeUndefined()
  })

  test("liveForTestNumbers offers Go live and an amber pill", () => {
    setOverview("liveForTestNumbers")
    render()
    expect(container.textContent).toContain("status.testNumbers")
    expect(buttonByText("status.goLive")).toBeDefined()
  })

  test("members see the controls disabled", () => {
    setOverview("off")
    render(false)
    expect(buttonByText("status.goLive").disabled).toBe(true)
    expect(buttonByText("actions.edit").disabled).toBe(true)
    expect(buttonByText("actions.connect").disabled).toBe(true)
    expect(
      (container.querySelector("input") as HTMLInputElement).disabled,
    ).toBe(true)
  })

  test("store: connect confirms and a failed attempt shows its code message", async () => {
    setOverview("off")
    render()
    click(buttonByText("actions.connect"))
    expect(container.textContent).toContain("storeConnection.title")
    await act(async () => {
      await state.mutations["mba.connectStore"].options.onSuccess({
        status: "failed",
        errorCode: "nameTaken",
      })
    })
    expect(container.textContent).toContain("storeConnection.errors.nameTaken")
    expect(state.invalidate).toHaveBeenCalledWith({
      queryKey: ["mba", "getStoreConnection"],
    })
  })

  test("store: a failed attempt without a code shows the generic message", async () => {
    setOverview("off")
    render()
    click(buttonByText("actions.connect"))
    await act(async () => {
      await state.mutations["mba.connectStore"].options.onSuccess({
        status: "failed",
        errorCode: null,
      })
    })
    expect(container.textContent).toContain("storeConnection.failed")
    expect(toast.success).not.toHaveBeenCalled()
  })

  test("store: a successful connect confirms and closes the dialog", async () => {
    setOverview("off")
    render()
    click(buttonByText("actions.connect"))
    await act(async () => {
      await state.mutations["mba.connectStore"].options.onSuccess({
        status: "active",
        errorCode: null,
      })
    })
    expect(toast.success).toHaveBeenCalledWith("messages.savedSuccessfully")
    expect(container.textContent).not.toContain("storeConnection.canRead")
  })

  test("store: closing the dialog clears a shown failure", async () => {
    setOverview("off")
    render()
    click(buttonByText("actions.connect"))
    await act(async () => {
      await state.mutations["mba.connectStore"].options.onSuccess({
        status: "failed",
        errorCode: "nameTaken",
      })
    })
    click(buttonByText("actions.cancel"))
    expect(container.textContent).not.toContain("storeConnection.canRead")
    click(buttonByText("actions.connect"))
    expect(container.textContent).toContain("storeConnection.canRead")
    expect(container.textContent).not.toContain(
      "storeConnection.errors.nameTaken",
    )
  })

  test("store: a failed connection offers both Retry and Disconnect, so a stuck one can be removed", () => {
    state.queries["mba.get"] = {
      data: {
        ...overview("off"),
        checklist: {
          ...CHECKLIST,
          storeConnection: { status: "failed" },
        },
      },
    }
    render()
    expect(buttonByText("actions.retry")).toBeDefined()
    click(buttonByText("actions.disconnect"))
    click(
      Array.from(container.querySelectorAll("button")).filter((button) =>
        button.textContent?.includes("actions.disconnect"),
      )[1],
    )
    expect(state.mutations["mba.disconnectStore"].mutate).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
    })
  })

  test("store: a connected store offers Disconnect", () => {
    state.queries["mba.get"] = {
      data: {
        ...overview("off"),
        checklist: {
          ...CHECKLIST,
          storeConnection: { status: "connected" },
        },
      },
    }
    render()
    click(buttonByText("actions.disconnect"))
    click(
      Array.from(container.querySelectorAll("button")).filter((button) =>
        button.textContent?.includes("actions.disconnect"),
      )[1],
    )
    expect(state.mutations["mba.disconnectStore"].mutate).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
    })
  })

  describe("checklist done count", () => {
    test.each([
      ["blocked", { active: 0, inReview: 0, blocked: 1 }],
      ["in review", { active: 0, inReview: 1, blocked: 0 }],
    ])("an instruction only %s is not done", (_label, instructions) => {
      state.queries["mba.get"] = {
        data: {
          ...overview("off"),
          checklist: { ...CHECKLIST, instructions },
        },
      }
      render()
      expect(container.textContent).toContain('"done":2')
    })
  })

  describe("loading and failure states", () => {
    test("notSupported shows its card with no Set up button or checklist", () => {
      setOverview("notSupported", false)
      render()
      expect(container.textContent).toContain("states.notSupported.description")
      expect(buttonByText("states.notSetUp.action")).toBeUndefined()
      expect(container.textContent).not.toContain("checklist.title")
    })

    test("loadFailed shows Meta's rate-limit message and can check again", () => {
      state.queries["mba.get"] = {
        isError: true,
        error: new ORPCError("metaBusinessAgentRateLimited"),
      }
      render()
      expect(container.textContent).toContain("states.loadFailed.title")
      expect(container.textContent).toContain(
        "metaBusinessAgent.errors.rateLimited",
      )
      click(buttonByText("checkAgain"))
      expect(state.refetch).toHaveBeenCalled()
    })

    test("loadFailed with an unrelated error shows no raw message", () => {
      state.queries["mba.get"] = {
        isError: true,
        error: new ORPCError("conflict"),
      }
      render()
      expect(container.textContent).toContain("states.loadFailed.title")
      expect(container.textContent).not.toContain("errors.conflict")
    })
  })

  describe("preparing poll", () => {
    const startPreparing = async () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      setOverview("notSetUp", false)
      render()
      await act(async () => {
        await state.mutations["mba.setup"].options.onSuccess({
          status: "notSetUp",
        })
      })
    }
    const interval = (status: string) =>
      state.queryOptions["mba.get"].refetchInterval?.({
        state: { data: { status } },
      })

    test("polls every 4 s while notSetUp within 90 s", async () => {
      await startPreparing()
      expect(interval("notSetUp")).toBe(4000)
      expect(container.textContent).toContain("states.preparing.title")
    })

    test("stops polling once the status changes", async () => {
      await startPreparing()
      expect(interval("off")).toBe(false)
    })

    test("stops polling after 90 s and falls back to the Set up card", async () => {
      await startPreparing()
      vi.setSystemTime(Date.now() + 91_000)
      expect(interval("notSetUp")).toBe(false)
    })

    test("polls while the store connection is disconnecting or connecting, not once settled", () => {
      setOverview("off")
      render()
      const poll = (storeStatus: string) =>
        state.queryOptions["mba.get"].refetchInterval?.({
          state: {
            data: {
              status: "off",
              checklist: { storeConnection: { status: storeStatus } },
            },
          },
        })
      expect(poll("disconnecting")).toBe(4000)
      expect(poll("connecting")).toBe(4000)
      expect(poll("connected")).toBe(false)
    })

    test("the store connection poll stops after 90 s", () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      setOverview("off")
      render()
      const poll = () =>
        state.queryOptions["mba.get"].refetchInterval?.({
          state: {
            data: {
              status: "off",
              checklist: { storeConnection: { status: "disconnecting" } },
            },
          },
        })
      expect(poll()).toBe(4000)
      vi.setSystemTime(Date.now() + 91_000)
      expect(poll()).toBe(false)
    })

    test("does not poll before a setup was started", () => {
      setOverview("notSetUp", false)
      render()
      expect(
        state.queryOptions["mba.get"].refetchInterval?.({
          state: { data: { status: "notSetUp" } },
        }),
      ).toBe(false)
    })
  })

  describe("closing one dialog", () => {
    test("a late success from a dismissed dialog does not close the dialog open now", async () => {
      setOverview("off")
      state.queries["mba.getBusinessInfo"] = {
        data: { description: "Shop" },
      }
      state.queries["mba.listFaqs"] = { data: { faqs: [] } }
      render()
      click(buttonByText("actions.edit"))
      click(buttonByText("actions.cancel"))
      click(buttonsByText("actions.manage")[0])
      expect(container.textContent).toContain("metaBusinessAgent.faqs.title")
      await act(async () => {
        await state.mutations["mba.updateBusinessInfo"].options.onSuccess()
      })
      expect(container.textContent).toContain("metaBusinessAgent.faqs.title")
    })
  })

  describe("store connection invalidation", () => {
    const connected = () => {
      state.queries["mba.get"] = {
        data: {
          ...overview("off"),
          checklist: { ...CHECKLIST, storeConnection: { status: "connected" } },
        },
      }
    }

    test("confirming a disconnect invalidates the connection and the overview", async () => {
      connected()
      render()
      click(buttonByText("actions.disconnect"))
      await act(async () => {
        await state.mutations["mba.disconnectStore"].options.onSuccess()
      })
      expect(invalidatedKeys()).toEqual(
        expect.arrayContaining(["get", "getStoreConnection"]),
      )
    })

    test("a failed disconnect still invalidates the connection", async () => {
      connected()
      render()
      click(buttonByText("actions.disconnect"))
      await act(async () => {
        await state.mutations["mba.disconnectStore"].options.onError(
          new ORPCError("conflict"),
        )
      })
      expect(toast.error).toHaveBeenCalledWith(
        "metaBusinessAgent.errors.conflict",
      )
      expect(invalidatedKeys()).toContain("getStoreConnection")
      expect(invalidatedKeys()).toContain("get")
    })

    test("a failed connect shows the message and still invalidates the connection", async () => {
      setOverview("off")
      render()
      click(buttonByText("actions.connect"))
      await act(async () => {
        await state.mutations["mba.connectStore"].options.onError(
          new ORPCError("conflict"),
        )
      })
      expect(container.textContent).toContain(
        "metaBusinessAgent.errors.conflict",
      )
      expect(invalidatedKeys()).toContain("getStoreConnection")
      expect(invalidatedKeys()).toContain("get")
    })
  })

  describe("mockup conformance", () => {
    test("progress is one row: bar grows, text keeps its width", () => {
      setOverview("off")
      render()
      const bar = container.querySelector('[data-slot="progress"]')
      const row = bar?.parentElement
      expect(row?.className).toContain("flex items-center")
      expect(bar?.className).toContain("flex-1")
      expect(row?.lastElementChild?.className).toContain("shrink-0")
      expect(row?.textContent).toContain('"done":3')
    })

    test("preparing puts the spinner in the title row, not in the card action", () => {
      setOverview("notSetUp", false)
      state.pending["mba.setup"] = true
      render()
      const title = slot("card-title")[0]
      const spinner = container.querySelector('[aria-label="actions.loading"]')
      expect(title.contains(spinner)).toBe(true)
      expect(title.firstElementChild).toBe(spinner)
      expect(slot("card-action")).toHaveLength(0)
    })

    test.each([
      "notSetUp",
      "unavailable",
      "noAccess",
    ])("%s: the action sits below the description, not in the card action", (status) => {
      setOverview(status, false)
      render()
      const action = container.querySelector("button, a[href]") as HTMLElement
      expect(slot("card-action")).toHaveLength(0)
      expect(action).not.toBeNull()
      expect(precedes(slot("card-description")[0], action)).toBe(true)
    })

    test("loadFailed: Check again sits below the description", () => {
      render()
      const action = buttonByText("checkAgain")
      expect(slot("card-action")).toHaveLength(0)
      expect(precedes(slot("card-description")[0], action)).toBe(true)
    })

    test.each([
      "off",
      "live",
      "liveForTestNumbers",
    ])("%s keeps its main action in the card action", (status) => {
      setOverview(status)
      render()
      expect(slot("card-action")[0]?.querySelector("button")).not.toBeNull()
    })

    test("the terms link carries a trailing icon", () => {
      setOverview("termsRequired", false)
      render()
      const terms = container.querySelector(
        `a[href="${LINKS.whatsappManager}"]`,
      )
      expect(terms?.lastElementChild?.getAttribute("aria-hidden")).toBe("true")
      expect(hasIcon(terms)).toBe(true)
    })

    test("the note link carries a trailing icon", () => {
      setOverview("off")
      render()
      expect(
        hasIcon(container.querySelector(`a[href="${LINKS.whatsappManager}"]`)),
      ).toBe(true)
    })

    test("the instructions summary reads total, then statuses joined by commas", () => {
      setOverview("off")
      render()
      const total = 'metaBusinessAgent.checklist.instructions.total:{"count":2}'
      const active =
        'metaBusinessAgent.checklist.instructions.active:{"count":1}'
      const inReview =
        'metaBusinessAgent.checklist.instructions.inReview:{"count":1}'
      expect(text()).toContain(`${total} · ${active}, ${inReview}`)
    })

    test("checklist rows run business info, FAQs, instructions, store", () => {
      setOverview("off")
      render()
      const keys = ["businessInfo", "faqs", "instructions", "storeConnection"]
      const titles = keys.map((key) =>
        textNode(`metaBusinessAgent.checklist.${key}.title`),
      )
      expect(titles.every((node) => node !== null)).toBe(true)
      expect(inOrder(titles)).toBe(true)
    })

    test("status card, checklist, note, then test chat", () => {
      setOverview("off")
      render()
      expect(
        inOrder([
          titleOf("metaBusinessAgent.title"),
          titleOf("metaBusinessAgent.checklist.title"),
          textNode("metaBusinessAgent.note"),
          titleOf("metaBusinessAgent.testChat.title"),
        ]),
      ).toBe(true)
    })
  })
})
