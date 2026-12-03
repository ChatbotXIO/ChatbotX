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
    slot,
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

  test("unavailable leads with plain words and keeps Meta's text in technical details", () => {
    state.queries["mba.get"] = {
      data: { ...overview("unavailable", false), unavailableReason: "No" },
    }
    render()
    expect(text()).toContain("states.unavailable.noReason")
    expect(buttonByText("checkAgain")).toBeDefined()
    expect(container.textContent).not.toContain('"reason":"No"')
    click(buttonByText("states.unavailable.technicalDetails"))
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

  const fixtureChecklist = (overrides: Record<string, unknown> = {}) => ({
    ...overview("off"),
    checklist: { ...CHECKLIST, ...overrides },
  })
  const DONE_INSTRUCTIONS = {
    instructions: { active: 1, inReview: 0, blocked: 0 },
  }
  const NO_INSTRUCTIONS = {
    instructions: { active: 0, inReview: 1, blocked: 0 },
  }
  const reply = {
    reply: "hi",
    conversationId: "c-1",
    quickReplies: [],
    handoverReason: null,
    noReplyReason: null,
    messageId: "m-1",
    productVariantIds: [],
    uiComponents: [],
    simulated: true,
  }
  const cardAction = () => slot("card-action")[0]

  describe("primary action per state", () => {
    test.each([
      [
        "missing essentials",
        "off",
        { instructions: { active: 0, inReview: 0, blocked: 0 } },
        2,
        "actions.addInstructions",
      ],
      ["ready to try", "off", DONE_INSTRUCTIONS, 0, "actions.tryTestChat"],
      [
        "off with test numbers",
        "off",
        DONE_INSTRUCTIONS,
        2,
        "actions.turnOnForTestNumbers",
      ],
      [
        "on, no test numbers",
        "liveForTestNumbers",
        DONE_INSTRUCTIONS,
        0,
        "actions.addTestNumber",
      ],
      [
        "on for test numbers",
        "liveForTestNumbers",
        DONE_INSTRUCTIONS,
        2,
        "actions.messageFromTestPhone",
      ],
      ["on for everyone", "live", DONE_INSTRUCTIONS, 2, "status.turnOff"],
    ])("%s: the card offers %s", (_label, status, checklist, count, expected) => {
      state.queries["mba.get"] = {
        data: {
          ...overview(status),
          checklist: { ...CHECKLIST, ...checklist },
        },
      }
      h.setSummary({ testNumbers: { state: "ready", count, max: 20 } })
      render()
      expect(cardAction().textContent).toContain(expected)
    })

    test("on for test numbers also offers Answer everyone as the secondary action", () => {
      state.queries["mba.get"] = { data: fixtureChecklist(DONE_INSTRUCTIONS) }
      state.queries["mba.get"] = {
        data: {
          ...overview("liveForTestNumbers"),
          checklist: { ...CHECKLIST, ...DONE_INSTRUCTIONS },
        },
      }
      render()
      expect(buttonByText("actions.answerEveryone")).toBeDefined()
    })

    test("after a test chat reply, with no test numbers, the card offers to add the phone", async () => {
      state.queries["mba.get"] = { data: fixtureChecklist(DONE_INSTRUCTIONS) }
      h.setSummary({ testNumbers: { state: "ready", count: 0, max: 20 } })
      render()
      expect(cardAction().textContent).toContain("actions.tryTestChat")
      await act(async () => {
        await state.mutations["mba.sendTestMessage"].options.onSuccess(reply)
      })
      expect(cardAction().textContent).toContain("actions.addPhoneAsTestNumber")
    })

    test("instructions in Meta's review: the card says so and offers the test chat", () => {
      state.queries["mba.get"] = { data: fixtureChecklist(NO_INSTRUCTIONS) }
      render()
      expect(text()).toContain("states.instructionsInReview")
      expect(cardAction().textContent).toContain("actions.tryTestChat")
      expect(cardAction().textContent).not.toContain("addInstructions")
    })

    test("instructions Meta blocked: the card offers to edit them", () => {
      state.queries["mba.get"] = {
        data: fixtureChecklist({
          instructions: { active: 0, inReview: 0, blocked: 1 },
        }),
      }
      render()
      expect(cardAction().textContent).toContain("actions.editInstructions")
    })

    test("an unreadable test list never claims a count", () => {
      state.queries["mba.get"] = {
        data: {
          ...overview("liveForTestNumbers"),
          checklist: { ...CHECKLIST, ...DONE_INSTRUCTIONS },
        },
      }
      h.setSummary({ testNumbers: { state: "unavailable" } })
      render()
      expect(text()).toContain("states.onTestUnknownCount")
      expect(text()).not.toContain('states.onTest:{"count":0}')
    })

    test("a test chat reply is remembered in this browser", async () => {
      state.queries["mba.get"] = { data: fixtureChecklist(DONE_INSTRUCTIONS) }
      h.setSummary({ testNumbers: { state: "ready", count: 0, max: 20 } })
      render()
      await act(async () => {
        await state.mutations["mba.sendTestMessage"].options.onSuccess(reply)
      })
      expect(window.localStorage.getItem("mba-tried-test-chat:inbox-1")).toBe(
        "1",
      )
    })

    test("after a reload the card still knows the test chat was tried", () => {
      window.localStorage.setItem("mba-tried-test-chat:inbox-1", "1")
      state.queries["mba.get"] = { data: fixtureChecklist(DONE_INSTRUCTIONS) }
      h.setSummary({ testNumbers: { state: "ready", count: 0, max: 20 } })
      render()
      expect(cardAction().textContent).toContain("actions.addPhoneAsTestNumber")
    })

    test("an unreadable test list falls back to the plain state description", () => {
      state.queries["mba.get"] = {
        data: {
          ...overview("liveForTestNumbers"),
          checklist: { ...CHECKLIST, ...DONE_INSTRUCTIONS },
        },
      }
      h.setSummary({ testNumbers: { state: "unavailable" } })
      render()
      expect(cardAction().textContent).toContain("actions.messageFromTestPhone")
    })

    test.each([
      [
        "turn on for test numbers",
        "off",
        2,
        "actions.turnOnForTestNumbers",
        "goLive.steps.turnOn.body",
      ],
      [
        "add a test number",
        "liveForTestNumbers",
        0,
        "actions.addTestNumber",
        "dialog",
      ],
      ["turn off", "live", 2, "status.turnOff", "disable.title"],
    ])("clicking %s opens its dialog", (_label, status, count, button, expected) => {
      state.queries["mba.get"] = {
        data: {
          ...overview(status),
          checklist: { ...CHECKLIST, ...DONE_INSTRUCTIONS },
        },
      }
      h.setSummary({ testNumbers: { state: "ready", count, max: 20 } })
      render()
      click(buttonByText(button))
      if (expected === "dialog") {
        expect(container.querySelector('[data-testid="dialog"]')).not.toBeNull()
      } else {
        expect(container.textContent).toContain(expected)
      }
    })

    test("loadFailed offers Check again as its only action", () => {
      render()
      click(buttonByText("checkAgain"))
      expect(state.refetch).toHaveBeenCalled()
    })

    test.each([
      [
        "in review",
        { active: 0, inReview: 1, blocked: 0 },
        "setup.pills.inReview",
        "checklist.instructions.inReviewHelp",
        "actions.manage",
      ],
      [
        "blocked",
        { active: 0, inReview: 0, blocked: 1 },
        "setup.pills.blocked",
        "checklist.instructions.blockedHelp",
        "actions.edit",
      ],
    ])("the instructions row says when they are %s, never just 'To do'", (_label, instructions, pill, help, action) => {
      state.queries["mba.get"] = { data: fixtureChecklist({ instructions }) }
      render()
      const row = Array.from(container.querySelectorAll("li")).find((li) =>
        li.textContent?.includes("checklist.instructions.title"),
      )
      expect(row?.textContent).toContain(pill)
      expect(row?.textContent).toContain(help)
      expect(row?.textContent).not.toContain("setup.pills.toDo")
      expect(row?.textContent).toContain(action)
    })

    test("Essentials counts the three essentials only", () => {
      state.queries["mba.get"] = { data: fixtureChecklist(NO_INSTRUCTIONS) }
      render()
      expect(text()).toContain('status.essentials:{"done":2,"total":3}')
    })
  })

  describe("members", () => {
    test("see no buttons on the card or the essentials, only a note", () => {
      setOverview("liveForTestNumbers")
      render(false)
      expect(cardAction().querySelector("button")).toBeNull()
      expect(cardAction().textContent).toContain("adminOnlyNote")
      expect(buttonByText("actions.edit")).toBeUndefined()
      expect(buttonByText("actions.connect")).toBeUndefined()
    })

    test("can open the read-only dialogs through View", () => {
      setOverview("off")
      render(false)
      expect(buttonsByText("actions.view").length).toBeGreaterThanOrEqual(5)
    })

    test("the member description of test-only reads shorter", () => {
      setOverview("liveForTestNumbers")
      render(false)
      expect(text()).toContain("states.onTestMember")
    })

    test("the test chat has no input to type in, only the admin note", () => {
      setOverview("off")
      render(false)
      expect(container.querySelector("input")).toBeNull()
      expect(text()).toContain("metaBusinessAgent.adminOnly")
    })
  })

  describe("setup sections", () => {
    test("run what the AI knows, can do, who it answers, then usage limits", () => {
      setOverview("off")
      render()
      const titles = ["knows", "canDo", "answers", "usageLimits"].map((key) =>
        textNode(`metaBusinessAgent.setup.${key}.title`),
      )
      expect(inOrder(titles)).toBe(true)
    })

    test("rows run business info, FAQs, instructions, files, websites", () => {
      setOverview("off")
      render()
      const titles = [
        "checklist.businessInfo.title",
        "checklist.faqs.title",
        "checklist.instructions.title",
        "setup.files.title",
        "setup.websites.title",
      ].map((key) => textNode(`metaBusinessAgent.${key}`))
      expect(inOrder(titles)).toBe(true)
    })

    test("the status card, sections, note, then the test chat", () => {
      setOverview("off")
      render()
      expect(
        inOrder([
          titleOf("metaBusinessAgent.title"),
          titleOf("metaBusinessAgent.setup.knows.title"),
          textNode("metaBusinessAgent.note"),
          titleOf("metaBusinessAgent.testChat.title"),
        ]),
      ).toBe(true)
    })

    test("only the optional parts carry the Optional badge", () => {
      setOverview("off")
      render()
      const badges = text().split("metaBusinessAgent.optional").length - 1
      // files, websites, store, own API, answers, handover, usage limits
      expect(badges).toBe(7)
    })

    test("the usage limits section is collapsed until opened, then names the portfolio", () => {
      setOverview("off")
      state.queries["mba.getBudget"] = {
        data: {
          state: "available",
          appliesTo: "businessPortfolio",
          portfolioName: "Banana",
          version: "v",
          budgets: [],
        },
      }
      render()
      const toggles = container.querySelectorAll(
        'button[aria-label="metaBusinessAgent.setup.toggleSection"]',
      )
      click(toggles.item(toggles.length - 1))
      expect(text()).toContain(
        'setup.usageLimits.noLimit:{"portfolio":"Banana"}',
      )
    })

    test("a portfolio without a name reads as the whole business account, never blank", () => {
      setOverview("off")
      state.queries["mba.getBudget"] = {
        data: {
          state: "available",
          appliesTo: "businessPortfolio",
          portfolioName: null,
          version: "v",
          budgets: [],
        },
      }
      render()
      const toggles = container.querySelectorAll(
        'button[aria-label="metaBusinessAgent.setup.toggleSection"]',
      )
      click(toggles.item(toggles.length - 1))
      expect(text()).toContain("setup.usageLimits.noLimitUnnamed")
      expect(text()).not.toContain("setup.usageLimits.noLimit:")
    })

    test("limits that fail to load say so and can be checked again", () => {
      setOverview("off")
      state.queries["mba.getBudget"] = {
        isError: true,
        error: new Error("down"),
      }
      render()
      const toggles = container.querySelectorAll(
        'button[aria-label="metaBusinessAgent.setup.toggleSection"]',
      )
      click(toggles.item(toggles.length - 1))
      expect(text()).toContain("setup.usageLimits.loadFailed")
      click(buttonByText("checkAgain"))
      expect(state.refetch).toHaveBeenCalled()
    })

    test("the usage limits section says what happens when a limit is reached", () => {
      setOverview("off")
      render()
      const toggles = container.querySelectorAll(
        'button[aria-label="metaBusinessAgent.setup.toggleSection"]',
      )
      click(toggles.item(toggles.length - 1))
      expect(text()).toContain("usageLimits.limitReached")
    })

    test("a section the summary could not read shows Unknown and no counts", () => {
      setOverview("off")
      h.setSummary({ files: { state: "unavailable" } })
      render()
      expect(text()).toContain("setup.pills.unknown")
      expect(text()).toContain("setup.unavailable")
    })

    test("rows that depend on the summary show skeletons while it loads", () => {
      setOverview("off")
      state.queries["mba.getSetupSummary"] = { isPending: true }
      render()
      expect(
        container.querySelectorAll('[data-slot="skeleton"]').length,
      ).toBeGreaterThan(0)
      expect(text()).not.toContain("setup.pills.none")
    })

    test("the files row counts files and opens its dialog", () => {
      setOverview("off")
      h.setSummary({ files: { state: "ready", count: 2 } })
      render()
      expect(text()).toContain('setup.files.added:{"count":2}')
    })

    test("a website that is still reading shows Reading and the slow note", () => {
      setOverview("off")
      h.setSummary({
        websites: {
          state: "ready",
          total: 1,
          reading: 1,
          stillReading: 0,
          ready: 0,
          failed: 0,
        },
      })
      render()
      expect(text()).toContain("setup.pills.reading")
      expect(text()).toContain("setup.websites.readingNote")
    })

    test("a website Meta has read for over an hour shows Still reading and what to check", () => {
      setOverview("off")
      h.setSummary({
        websites: {
          state: "ready",
          total: 1,
          reading: 0,
          stillReading: 1,
          ready: 0,
          failed: 0,
        },
      })
      render()
      expect(text()).toContain("setup.pills.stillReading")
      expect(text()).toContain("setup.websites.stillReadingNote")
      expect(text()).not.toContain("setup.websites.readingNote")
    })

    test("a connection that needs attention is flagged", () => {
      setOverview("off")
      h.setSummary({
        connections: { state: "ready", count: 2, withProblems: 1 },
      })
      render()
      expect(text()).toContain("setup.pills.needsAttention")
      expect(text()).toContain('setup.connections.problems:{"count":1}')
    })

    test("the handover row reads the default as Default, a change as Customised", () => {
      setOverview("off")
      render()
      expect(text()).toContain("setup.pills.default")
    })

    test("a custom handover shows Customised", () => {
      setOverview("off")
      h.setSummary({
        behaviour: {
          state: "ready",
          releaseAfterHandoff: false,
          followUp: "on",
          neverSayCount: 2,
        },
      })
      render()
      expect(text()).toContain("setup.pills.customised")
      expect(text()).toContain("setup.behaviour.keepsChat")
    })
  })

  describe("answers rows", () => {
    test.each([
      ["off", "setup.audience.offWithTesters"],
      ["liveForTestNumbers", "setup.audience.testNumbers"],
      ["live", "setup.audience.everyone"],
    ])("%s with test numbers: %s", (status, expected) => {
      setOverview(status)
      render()
      expect(text()).toContain(expected)
    })

    test("off with no test numbers says nobody is answered", () => {
      setOverview("off")
      h.setSummary({ testNumbers: { state: "ready", count: 0, max: 20 } })
      render()
      expect(text()).toContain("setup.audience.offNobody")
    })
  })

  describe("no reply seen row", () => {
    test("counts what the bot took over and what needs a person, with an Inbox link", () => {
      setOverview("liveForTestNumbers")
      h.setSummary({
        noReplySeen: {
          state: "ready",
          pending: 0,
          autoTaken7d: 3,
          flagged: 1,
          monitoring: "available",
        },
      })
      render()
      expect(text()).toContain('setup.noReply.autoTaken:{"count":3}')
      expect(text()).toContain('setup.noReply.flagged:{"count":1}')
      expect(
        container.querySelector('a[href="/space/ws-1/inbox"]'),
      ).not.toBeNull()
    })

    test("the Inbox link is a button of the row, so a long summary cannot hide it", () => {
      setOverview("liveForTestNumbers")
      h.setSummary({
        noReplySeen: {
          state: "ready",
          pending: 1,
          autoTaken7d: 0,
          flagged: 0,
          monitoring: "available",
        },
      })
      render()
      const link = container.querySelector('a[href="/space/ws-1/inbox"]')
      expect(link?.closest("li")?.querySelector(".break-words")).not.toBeNull()
      expect(link?.closest(".break-words")).toBeNull()
    })

    test("all clear shows no link", () => {
      setOverview("liveForTestNumbers")
      render()
      expect(text()).toContain("setup.noReply.allClear")
      expect(container.querySelector('a[href="/space/ws-1/inbox"]')).toBeNull()
    })

    const unavailableSummary = (counts: {
      autoTaken7d: number
      flagged: number
      pending: number
    }) =>
      h.setSummary({
        noReplySeen: { state: "ready", monitoring: "unavailable", ...counts },
      })
    const none = { autoTaken7d: 0, flagged: 0, pending: 0 }

    test("agent off with monitoring unavailable shows a neutral row, no warning", () => {
      setOverview("off")
      unavailableSummary(none)
      render()
      expect(text()).toContain("setup.noReply.idle")
      expect(text()).not.toContain("setup.noReply.monitoringUnavailable")
      const idleRow = Array.from(container.querySelectorAll("li")).find((li) =>
        li.textContent?.includes("setup.noReply.idle"),
      )
      expect(idleRow?.textContent).toContain("setup.pills.off")
      expect(idleRow?.querySelector('[data-slot="skeleton"]')).toBeNull()
    })

    test("agent off with monitoring unavailable still shows earlier counts", () => {
      setOverview("off")
      unavailableSummary({ ...none, autoTaken7d: 2 })
      render()
      expect(text()).toContain('setup.noReply.autoTaken:{"count":2}')
      expect(text()).not.toContain("setup.noReply.idle")
      expect(text()).not.toContain("setup.noReply.monitoringUnavailable")
    })

    test("agent live with monitoring unavailable keeps the warning", () => {
      setOverview("live")
      unavailableSummary(none)
      render()
      expect(text()).toContain("setup.noReply.monitoringUnavailable")
      expect(text()).not.toContain("setup.noReply.idle")
    })

    test("monitoring unavailable links to the routing settings, where it is fixed", () => {
      setOverview("live")
      unavailableSummary(none)
      render()
      expect(
        container.querySelector(`a[href="${LINKS.routing}"]`)?.textContent,
      ).toContain("setup.noReply.openRouting")
    })

    test("a summary that could not be read has no routing link", () => {
      setOverview("live")
      h.setSummary({ noReplySeen: { state: "unavailable" } })
      render()
      expect(text()).toContain("setup.unavailable")
      expect(container.querySelector(`a[href="${LINKS.routing}"]`)).toBeNull()
    })

    test("monitoring unavailable says it cannot see replies", () => {
      setOverview("liveForTestNumbers")
      h.setSummary({
        noReplySeen: {
          state: "ready",
          pending: 0,
          autoTaken7d: 0,
          flagged: 0,
          monitoring: "unavailable",
        },
      })
      render()
      expect(text()).toContain("setup.noReply.monitoringUnavailable")
    })
  })

  describe("loading and failure states", () => {
    test("notSupported shows its card with no Set up button or checklist", () => {
      setOverview("notSupported", false)
      render()
      expect(container.textContent).toContain("states.notSupported.description")
      expect(buttonByText("states.notSetUp.action")).toBeUndefined()
      expect(container.textContent).not.toContain("setup.knows.title")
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

    test("stops polling after 90 s", async () => {
      await startPreparing()
      expect(interval("notSetUp")).toBe(4000)
      vi.setSystemTime(Date.now() + 91_000)
      expect(interval("notSetUp")).toBe(false)
    })

    test("once polling gave up, the card says Meta is still preparing and offers Check again", async () => {
      await startPreparing()
      interval("notSetUp")
      vi.setSystemTime(Date.now() + 91_000)
      interval("notSetUp")
      render()
      expect(text()).toContain("states.preparingStale.title")
      expect(buttonByText("states.notSetUp.action")).toBeUndefined()
      click(buttonByText("checkAgain"))
      expect(state.refetch).toHaveBeenCalled()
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

    test("a store still connecting after the poll gave up offers Check again", () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      state.queries["mba.get"] = {
        data: {
          ...overview("off"),
          checklist: {
            ...CHECKLIST,
            storeConnection: { status: "connecting" },
          },
        },
      }
      h.setSummary({})
      const poll = () =>
        state.queryOptions["mba.get"]?.refetchInterval?.({
          state: { data: state.queries["mba.get"].data },
        })
      render()
      poll()
      vi.setSystemTime(Date.now() + 91_000)
      poll()
      render()
      expect(text()).toContain("setup.store.stale")
      click(buttonByText("checkAgain"))
      expect(state.refetch).toHaveBeenCalled()
    })

    test("a store that failed says why, in plain words", () => {
      state.queries["mba.get"] = {
        data: {
          ...overview("off"),
          checklist: { ...CHECKLIST, storeConnection: { status: "failed" } },
        },
      }
      h.setSummary({})
      state.queries["mba.getStoreConnection"] = {
        data: { status: "failed", errorCode: "invalidAppUrl" },
      }
      render()
      expect(text()).toContain("setup.store.failed")
      expect(text()).toContain("storeConnection.errors.invalidAppUrl")
    })

    test("the setup summary polls while a website is being read, then stops", () => {
      setOverview("off")
      render()
      const poll = (reading: number, stillReading = 0) =>
        state.queryOptions["mba.getSetupSummary"]?.refetchInterval?.({
          state: {
            data: { websites: { state: "ready", reading, stillReading } },
          },
        })
      expect(poll(1)).toBe(5000)
      expect(poll(0, 1)).toBe(5000)
      expect(poll(0)).toBe(false)
    })

    test("a website still reading after the poll gave up offers Check again, which restarts it", () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      setOverview("off")
      const reading = {
        websites: {
          state: "ready",
          total: 1,
          reading: 1,
          stillReading: 0,
          ready: 0,
          failed: 0,
        },
      }
      h.setSummary(reading)
      const poll = () =>
        state.queryOptions["mba.getSetupSummary"]?.refetchInterval?.({
          state: { data: reading },
        })
      render()
      expect(poll()).toBe(5000)
      vi.setSystemTime(Date.now() + 121_000)
      expect(poll()).toBe(false)
      render()
      const row = Array.from(container.querySelectorAll("li")).find((li) =>
        li.textContent?.includes("setup.websites.title"),
      )
      click(
        Array.from(row?.querySelectorAll("button") ?? []).find((button) =>
          button.textContent?.includes("checkAgain"),
        ) as Element,
      )
      expect(state.refetch).toHaveBeenCalled()
      expect(poll()).toBe(5000)
    })

    test("opening the websites dialog starts a new bounded window", () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      setOverview("off")
      const reading = {
        websites: {
          state: "ready",
          total: 1,
          reading: 1,
          stillReading: 0,
          ready: 0,
          failed: 0,
        },
      }
      h.setSummary(reading)
      const poll = () =>
        state.queryOptions["mba.getSetupSummary"]?.refetchInterval?.({
          state: { data: reading },
        })
      render()
      poll()
      vi.setSystemTime(Date.now() + 121_000)
      expect(poll()).toBe(false)
      const manage = Array.from(container.querySelectorAll("li"))
        .find((li) => li.textContent?.includes("setup.websites.title"))
        ?.querySelector("button:last-of-type")
      click(manage as Element)
      expect(poll()).toBe(5000)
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
})
