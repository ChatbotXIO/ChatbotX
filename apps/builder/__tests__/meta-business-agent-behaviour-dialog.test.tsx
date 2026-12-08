// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act } from "react"
import { toast } from "sonner"
import { describe, expect, test, vi } from "vitest"
import { state } from "./meta-business-agent-panel.mocks"
import {
  dialogHarness,
  IDS,
  invalidatedProcedures,
  mutationCallbacks,
  mutationSpy,
} from "./meta-business-agent-unit-a.helpers"

vi.mock("next-intl", async () =>
  (await import("./meta-business-agent-panel.mocks")).nextIntlMock(),
)
vi.mock("sonner", async () =>
  (await import("./meta-business-agent-panel.mocks")).sonnerMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/dialog", async () =>
  (await import("./meta-business-agent-panel.mocks")).dialogMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/select", async () =>
  (await import("./meta-business-agent-unit-a.helpers")).selectMock(),
)
vi.mock("@tanstack/react-query", async () =>
  (await import("./meta-business-agent-panel.mocks")).reactQueryMock(),
)
vi.mock("@/lib/orpc/query", async () =>
  (await import("./meta-business-agent-panel.mocks")).orpcQueryMock(),
)

const { BehaviourDialog } = await import(
  "@/features/meta-business-agent/components/behaviour-dialog"
)

const FOLLOW_UP_OFF = { state: "off" }
const followUpOn = (overrides: object = {}) => ({
  state: "on",
  delay: "2h",
  intervalSeconds: 7200,
  message: "Still there?",
  ...overrides,
})
const behaviourData = (overrides: object = {}) => ({
  releaseAfterHandoff: true,
  handoffMessage: { mode: "default", text: null },
  followUp: FOLLOW_UP_OFF,
  neverSayPhrases: ["free shipping"],
  ...overrides,
})

describe("BehaviourDialog", () => {
  const h = dialogHarness()
  const onOpenChange = vi.fn()
  const renderDialog = (canManage = true) =>
    h.render(
      <BehaviourDialog
        canManage={canManage}
        inboxId={IDS.inboxId}
        onOpenChange={onOpenChange}
        open
        workspaceId={IDS.workspaceId}
      />,
    )
  const seed = (overrides: object = {}) => {
    state.queries["mba.getBehaviour"] = { data: behaviourData(overrides) }
  }
  const save = () => h.button("actions.save")
  const field = (id: string) => h.container.querySelector(`#${id}`)
  const chips = () =>
    Array.from(h.container.querySelectorAll("ul li")).map(
      (item) => item.textContent,
    )

  test("shows only a skeleton while the behaviour loads", () => {
    state.queries["mba.getBehaviour"] = { isPending: true }

    renderDialog()

    expect(h.container.querySelector('[data-slot="skeleton"]')).not.toBeNull()
    expect(field("mba-behaviour-release")).toBeNull()
  })

  test("shows the translated message when the behaviour cannot be read", () => {
    state.queries["mba.getBehaviour"] = {
      isError: true,
      error: new ORPCError("metaBusinessAgentNoAccess"),
    }

    renderDialog()

    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.errors.noAccess",
    )
  })

  test("marks the title Optional and starts with Save disabled", () => {
    seed()

    renderDialog()

    expect(h.text()).toContain("metaBusinessAgent.optional")
    expect(save().disabled).toBe(true)
  })

  test("labels the switch as letting go after the handoff, not a team takeover", () => {
    seed()
    renderDialog()
    expect(h.text()).toContain("metaBusinessAgent.behaviour.letGo")
    expect(h.text()).toContain("metaBusinessAgent.behaviour.letGoHint")
    expect(h.text()).not.toContain("behaviour.takeover")
  })

  test("turning let-go off warns and sends only that field", () => {
    seed()
    const update = mutationSpy("mba.updateBehaviour")
    renderDialog()
    expect(h.text()).not.toContain("letGoOffWarning")

    h.click(field("mba-behaviour-release"))

    expect(h.text()).toContain("metaBusinessAgent.behaviour.letGoOffWarning")
    h.click(save())
    expect(update).toHaveBeenCalledWith({ ...IDS, releaseAfterHandoff: false })
  })

  test("while let-go is off the handoff message cannot be chosen and says why; turning it on again sends only that field", () => {
    seed({
      releaseAfterHandoff: false,
      handoffMessage: { mode: "default", text: null },
    })
    const update = mutationSpy("mba.updateBehaviour")
    renderDialog()

    expect(h.text()).toContain(
      "metaBusinessAgent.behaviour.handoffMessageOffNote",
    )
    expect(
      (field("mba-behaviour-mode-custom") as HTMLButtonElement).disabled,
    ).toBe(true)

    h.click(field("mba-behaviour-release"))
    expect(h.text()).not.toContain(
      "metaBusinessAgent.behaviour.handoffMessageOffNote",
    )
    h.click(save())
    expect(update).toHaveBeenCalledWith({ ...IDS, releaseAfterHandoff: true })
  })

  test("a handoff mode picked before turning let-go off is not sent", () => {
    seed()
    const update = mutationSpy("mba.updateBehaviour")
    renderDialog()

    h.click(field("mba-behaviour-mode-aiWritten"))
    h.click(field("mba-behaviour-release"))
    h.click(save())

    expect(update).toHaveBeenCalledWith({ ...IDS, releaseAfterHandoff: false })
  })

  test("a custom handoff message needs text before it can be saved", () => {
    seed()
    const update = mutationSpy("mba.updateBehaviour")
    renderDialog()

    h.click(field("mba-behaviour-mode-custom"))
    expect(save().disabled).toBe(true)
    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.behaviour.customMessageRequired",
    )
    h.type("#mba-behaviour-handoff-text", "  A teammate will reply.  ")
    h.click(save())

    expect(update).toHaveBeenCalledWith({
      ...IDS,
      handoffMessage: { mode: "custom", text: "A teammate will reply." },
    })
  })

  test("switching back to a written mode sends no text", () => {
    seed({ handoffMessage: { mode: "custom", text: "Hi" } })
    const update = mutationSpy("mba.updateBehaviour")
    renderDialog()

    h.click(field("mba-behaviour-mode-aiWritten"))
    h.click(save())

    expect(update).toHaveBeenCalledWith({
      ...IDS,
      handoffMessage: { mode: "aiWritten", text: null },
    })
  })

  test("turning follow-up on starts at 1 hour, warns, and sends delay and message", () => {
    seed()
    const update = mutationSpy("mba.updateBehaviour")
    renderDialog()

    h.click(field("mba-behaviour-follow-up"))
    expect(h.selectValue(0)).toBe("1h")
    expect(h.text()).toContain("metaBusinessAgent.behaviour.followUpOffWarning")
    h.selectOption(0, "8h")
    h.type("#mba-behaviour-follow-up-message", "  Need help?  ")
    h.click(save())

    expect(update).toHaveBeenCalledWith({
      ...IDS,
      followUp: { state: "on", delay: "8h", message: "Need help?" },
    })
  })

  test("turning follow-up off sends only the off state", () => {
    seed({ followUp: followUpOn() })
    const update = mutationSpy("mba.updateBehaviour")
    renderDialog()
    expect(h.selectValue(0)).toBe("2h")

    h.click(field("mba-behaviour-follow-up"))
    h.click(save())

    expect(update).toHaveBeenCalledWith({ ...IDS, followUp: { state: "off" } })
  })

  test("an interval without a label renders as a plain duration and is kept unless edited", () => {
    seed({ followUp: followUpOn({ delay: null, intervalSeconds: 5400 }) })
    const update = mutationSpy("mba.updateBehaviour")
    renderDialog()

    expect(h.text()).toContain('interval.minutes:{\\"count\\":90}')
    expect(save().disabled).toBe(true)

    h.type("#mba-behaviour-follow-up-message", "Hello again")
    expect(save().disabled).toBe(true)
    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.behaviour.followUpDelayRequired",
    )
    h.selectOption(0, "30m")
    h.click(save())

    expect(update).toHaveBeenCalledWith({
      ...IDS,
      followUp: { state: "on", delay: "30m", message: "Hello again" },
    })
  })

  test("adds a phrase with Enter, ignores a repeat, and sends the whole list", () => {
    seed()
    const update = mutationSpy("mba.updateBehaviour")
    renderDialog()

    h.type("#mba-behaviour-phrase", "  guaranteed refund ")
    h.submit("#mba-behaviour-phrase")
    h.type("#mba-behaviour-phrase", "free shipping")
    h.submit("#mba-behaviour-phrase")

    expect(chips()).toHaveLength(2)
    expect((field("mba-behaviour-phrase") as HTMLInputElement).value).toBe("")
    h.click(save())
    expect(update).toHaveBeenCalledWith({
      ...IDS,
      neverSayPhrases: ["free shipping", "guaranteed refund"],
    })
  })

  test("removes a phrase and can clear the list", () => {
    seed()
    const update = mutationSpy("mba.updateBehaviour")
    renderDialog()

    h.click(
      h.labelled(
        'metaBusinessAgent.behaviour.removePhrase:{"phrase":"free shipping"}',
      ),
    )
    h.click(save())

    expect(chips()).toHaveLength(0)
    expect(update).toHaveBeenCalledWith({ ...IDS, neverSayPhrases: [] })
  })

  test("does not add an empty phrase", () => {
    seed()
    renderDialog()

    h.type("#mba-behaviour-phrase", "   ")

    expect(h.button("actions.add").disabled).toBe(true)
  })

  test("a saved change refreshes the behaviour, toasts and closes", async () => {
    seed()
    mutationSpy("mba.updateBehaviour")
    renderDialog()

    await act(async () => {
      await mutationCallbacks("mba.updateBehaviour").onSuccess({})
    })

    expect(invalidatedProcedures()).toContain("getBehaviour")
    expect(toast.success).toHaveBeenCalledWith("messages.savedSuccessfully")
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test("a failed save shows the mapped message and refreshes the behaviour", async () => {
    seed()
    mutationSpy("mba.updateBehaviour")
    renderDialog()

    await act(async () => {
      await mutationCallbacks("mba.updateBehaviour").onError(
        new ORPCError("metaBusinessAgentOutcomeUnknown"),
      )
    })

    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.errors.outcomeUnknown",
    )
    expect(invalidatedProcedures()).toContain("getBehaviour")
  })

  test("disables the form and Save while saving", () => {
    seed()
    state.pending["mba.updateBehaviour"] = true
    renderDialog()

    expect(save().disabled).toBe(true)
    expect((field("mba-behaviour-phrase") as HTMLInputElement).disabled).toBe(
      true,
    )
  })

  test("shows a member the values without controls and the admin-only note", () => {
    seed({
      followUp: followUpOn(),
      handoffMessage: { mode: "custom", text: "A teammate will reply." },
    })

    renderDialog(false)

    expect(h.text()).toContain("A teammate will reply.")
    expect(h.text()).toContain("free shipping")
    expect(h.text()).toContain("metaBusinessAgent.behaviour.delays.2h")
    expect(h.text()).toContain("metaBusinessAgent.adminOnly")
    expect(
      h.container.querySelector("input, textarea, [role=switch]"),
    ).toBeNull()
    expect(save()).toBeUndefined()
  })
})
