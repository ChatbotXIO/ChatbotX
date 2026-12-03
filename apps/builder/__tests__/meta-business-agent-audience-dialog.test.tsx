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
vi.mock("@tanstack/react-query", async () =>
  (await import("./meta-business-agent-panel.mocks")).reactQueryMock(),
)
vi.mock("@/lib/orpc/query", async () =>
  (await import("./meta-business-agent-panel.mocks")).orpcQueryMock(),
)

const { AudienceDialog } = await import(
  "@/features/meta-business-agent/components/audience-dialog"
)

const LINKS = { billing: "https://billing.example" }

const NUMBERS = [
  { id: "n-1", phoneNumber: "+84964484839", bsuid: null },
  { id: "n-2", phoneNumber: null, bsuid: "US.123" },
]
const audienceData = (overrides: object = {}) => ({
  audience: "testNumbersOnly",
  testNumbers: NUMBERS,
  maxTestNumbers: 20,
  ...overrides,
})

describe("AudienceDialog", () => {
  const h = dialogHarness()
  const onOpenChange = vi.fn()
  const onCheckRouting = vi.fn()
  const renderDialog = (canManage = true, isEveryoneLocked = false) =>
    h.render(
      <AudienceDialog
        canManage={canManage}
        inboxId={IDS.inboxId}
        isEveryoneLocked={isEveryoneLocked}
        links={LINKS}
        onCheckRouting={onCheckRouting}
        onOpenChange={onOpenChange}
        open
        workspaceId={IDS.workspaceId}
      />,
    )
  const seed = (data: object = audienceData()) => {
    state.queries["mba.getAudience"] = { data }
  }
  const radio = (id: string) =>
    h.container.querySelector(`#mba-audience-${id}`) as HTMLElement

  test("shows only a skeleton while the audience loads", () => {
    state.queries["mba.getAudience"] = { isPending: true }

    renderDialog()

    expect(h.container.querySelector('[data-slot="skeleton"]')).not.toBeNull()
    expect(h.container.querySelector("form")).toBeNull()
    expect(h.text()).not.toContain("metaBusinessAgent.audience.testNumbers")
  })

  test("shows the translated message when the audience cannot be read", () => {
    state.queries["mba.getAudience"] = {
      isError: true,
      error: new ORPCError("metaBusinessAgentUnavailable"),
    }

    renderDialog()

    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.errors.unavailable",
    )
  })

  test("lists numbers by phone, and without one by a plain label", () => {
    seed()

    renderDialog()

    expect(h.text()).toContain("+84 964 484 839")
    expect(h.text()).toContain("metaBusinessAgent.audience.noPhoneNumber")
    expect(h.text().toLowerCase()).not.toContain("bsuid")
    expect(h.text()).not.toContain("US.123")
    expect(h.text()).toContain(
      'metaBusinessAgent.audience.count:{"count":2,"max":20}',
    )
  })

  test("shows the add form directly when the list is empty", () => {
    seed(audienceData({ testNumbers: [] }))

    renderDialog()

    expect(h.container.querySelector("#mba-audience-phone")).not.toBeNull()
    expect(h.container.querySelectorAll("li")).toHaveLength(0)
  })

  test("keeps the audience choice staged until Save", () => {
    seed()
    const update = mutationSpy("mba.updateAudience")
    renderDialog()
    expect(h.button("actions.save").disabled).toBe(true)

    h.click(radio("everyone"))

    expect(update).not.toHaveBeenCalled()
    expect(h.button("actions.save").disabled).toBe(false)
    h.click(h.button("actions.save"))
    expect(update).toHaveBeenCalledWith({ ...IDS, audience: "everyone" })
  })

  test("answering everyone is locked until the routing was checked, with a way to check it", () => {
    seed()
    renderDialog(true, true)

    expect(radio("everyone").hasAttribute("disabled")).toBe(true)
    expect(h.text()).toContain("metaBusinessAgent.audience.everyoneLocked")
    h.click(h.button("metaBusinessAgent.goLive.next.checkRouting"))

    expect(onCheckRouting).toHaveBeenCalledOnce()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test("a lock never hides the current choice when it already is everyone", () => {
    seed(audienceData({ audience: "everyone" }))

    renderDialog(true, true)

    expect(radio("everyone").hasAttribute("disabled")).toBe(false)
    expect(h.text()).not.toContain("metaBusinessAgent.audience.everyoneLocked")
  })

  test("Meta refusing everyone for a missing payment method links to billing", async () => {
    seed()
    mutationSpy("mba.updateAudience")
    renderDialog()

    await act(async () => {
      await mutationCallbacks("mba.updateAudience").onError(
        new ORPCError("metaBusinessAgentPaymentRequired"),
      )
    })

    expect(h.container.querySelector('[role="alert"]')?.textContent).toContain(
      "metaBusinessAgent.errors.paymentRequired",
    )
    expect(
      h.container.querySelector(`a[href="${LINKS.billing}"]`),
    ).not.toBeNull()
  })

  test("saving the audience refreshes the audience, toasts and closes", async () => {
    seed()
    mutationSpy("mba.updateAudience")
    renderDialog()

    await act(async () => {
      await mutationCallbacks("mba.updateAudience").onSuccess({})
    })

    expect(invalidatedProcedures()).toContain("getAudience")
    expect(toast.success).toHaveBeenCalledWith("messages.savedSuccessfully")
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test("adds the typed phone number and trims it", () => {
    seed()
    const add = mutationSpy("mba.addTestNumber")
    renderDialog()

    h.type("#mba-audience-phone", "  +84 901 234 567 ")
    h.submit("#mba-audience-phone")

    expect(add).toHaveBeenCalledWith({ ...IDS, phoneNumber: "+84 901 234 567" })
  })

  test("an added number clears the input and refreshes the audience", async () => {
    seed()
    mutationSpy("mba.addTestNumber")
    renderDialog()
    h.type("#mba-audience-phone", "+84901234567")

    await act(async () => {
      await mutationCallbacks("mba.addTestNumber").onSuccess({
        testNumber: NUMBERS[0],
        alreadyPresent: false,
      })
    })

    expect(
      (h.container.querySelector("#mba-audience-phone") as HTMLInputElement)
        .value,
    ).toBe("")
    expect(invalidatedProcedures()).toContain("getAudience")
    expect(h.container.querySelector('[role="status"]')).toBeNull()
  })

  test("a number already on the list is information, not an error", async () => {
    seed()
    mutationSpy("mba.addTestNumber")
    renderDialog()

    await act(async () => {
      await mutationCallbacks("mba.addTestNumber").onSuccess({
        testNumber: NUMBERS[0],
        alreadyPresent: true,
      })
    })

    expect(h.container.querySelector('[role="status"]')?.textContent).toBe(
      'metaBusinessAgent.audience.alreadyPresent:{"phone":"+84 964 484 839"}',
    )
    expect(h.container.querySelector('[role="alert"]')).toBeNull()
  })

  test("a full list disables adding and says why", () => {
    seed(audienceData({ maxTestNumbers: 2 }))

    renderDialog()

    expect(
      (h.container.querySelector("#mba-audience-phone") as HTMLInputElement)
        .disabled,
    ).toBe(true)
    expect(h.button("actions.add").disabled).toBe(true)
    expect(h.text()).toContain("metaBusinessAgent.audience.full")
  })

  test("a full-list error from the server shows its mapped message and refreshes", async () => {
    seed()
    mutationSpy("mba.addTestNumber")
    renderDialog()

    await act(async () => {
      await mutationCallbacks("mba.addTestNumber").onError(
        new ORPCError("metaBusinessAgentTestNumbersFull"),
      )
    })

    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.errors.testNumbersFull",
    )
    expect(invalidatedProcedures()).toContain("getAudience")
  })

  test("removes a number by its id and refreshes the audience", async () => {
    seed()
    const remove = mutationSpy("mba.removeTestNumber")
    renderDialog()

    h.click(
      h.labelled(
        'metaBusinessAgent.audience.remove:{"phone":"+84 964 484 839"}',
      ),
    )
    expect(remove).not.toHaveBeenCalled()
    h.click(h.button("confirmRemove.confirm"))
    await act(async () => {
      await mutationCallbacks("mba.removeTestNumber").onSuccess()
    })

    expect(remove).toHaveBeenCalledWith({ ...IDS, testNumberId: "n-1" })
    expect(invalidatedProcedures()).toContain("getAudience")
  })

  test("disables every control while a change is being saved", () => {
    seed()
    state.pending["mba.removeTestNumber"] = true

    renderDialog()

    expect(h.button("actions.add").disabled).toBe(true)
    expect(
      (h.container.querySelector("#mba-audience-phone") as HTMLInputElement)
        .disabled,
    ).toBe(true)
    expect(
      h.labelled(
        'metaBusinessAgent.audience.remove:{"phone":"+84 964 484 839"}',
      ).disabled,
    ).toBe(true)
  })

  test("shows a member the list read-only with the admin-only note", () => {
    seed()

    renderDialog(false)

    expect(h.text()).toContain("+84 964 484 839")
    expect(h.text()).toContain("metaBusinessAgent.adminOnly")
    expect(h.container.querySelector("input")).toBeNull()
    expect(h.container.querySelector('[role="radiogroup"]')).toBeNull()
    expect(h.button("actions.save")).toBeUndefined()
    expect(h.button("actions.add")).toBeUndefined()
    expect(h.container.querySelector("button[aria-label]")).toBeNull()
  })

  test("the title carries no Optional badge", () => {
    seed()

    renderDialog()

    expect(h.text()).not.toContain("metaBusinessAgent.optional")
  })
})
