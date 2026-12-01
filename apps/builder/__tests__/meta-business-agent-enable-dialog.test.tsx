// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act } from "react"
import { toast } from "sonner"
import { describe, expect, test, vi } from "vitest"
import { state } from "./meta-business-agent-panel.mocks"
import {
  LINKS,
  PHONE_NUMBER,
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

describe("Meta AI agent enable and disable dialogs", () => {
  const h = panelHarness()
  const {
    container,
    render,
    setOverview,
    buttonByText,
    click,
    invalidatedKeys,
    text,
    hasIcon,
    inOrder,
    textNode,
  } = h

  test("live: Turn off opens the dialog and confirming disables the agent", async () => {
    setOverview("live")
    render()
    click(buttonByText("status.turnOff"))
    expect(container.textContent).toContain("disable.title")
    click(buttonByText("disable.confirm"))
    expect(state.mutations["mba.disable"].mutate).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
    })
    await act(async () => {
      await state.mutations["mba.disable"].options.onSuccess()
    })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ["mba", "get"] })
    expect(toast.success).toHaveBeenCalledWith("messages.savedSuccessfully")
  })

  test("the confirm button is disabled while the mutation is pending", () => {
    setOverview("live")
    state.pending["mba.disable"] = true
    render()
    click(buttonByText("status.turnOff"))
    expect(buttonByText("disable.confirm").disabled).toBe(true)
  })

  test("Go live shows the Meta blocker (payment) and keeps the dialog open", async () => {
    setOverview("off")
    render()
    click(buttonByText("status.goLive"))
    click(
      Array.from(container.querySelectorAll("button")).filter((button) =>
        button.textContent?.includes("status.goLive"),
      )[1],
    )
    expect(state.mutations["mba.enable"].mutate).toHaveBeenCalled()
    await act(() => {
      state.mutations["mba.enable"].options.onError(
        new ORPCError("metaBusinessAgentPaymentRequired"),
      )
    })
    expect(container.textContent).toContain("enable.payment")
    expect(container.querySelector(`a[href="${LINKS.billing}"]`)).not.toBeNull()
  })

  test("Go live success invalidates and closes", async () => {
    setOverview("off")
    render()
    click(buttonByText("status.goLive"))
    await act(async () => {
      await state.mutations["mba.enable"].options.onSuccess()
    })
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ["mba", "get"] })
  })

  describe("enable dialog visibility line", () => {
    const open = () => {
      setOverview("off")
      render()
      click(buttonByText("status.goLive"))
    }

    test("renders nothing about visibility while the roles load", () => {
      state.queries["wa.getWhatsappRoutingRolesAPI"] = { isPending: true }
      open()
      expect(container.textContent).toContain("enable.takeOver")
      expect(container.textContent).not.toContain("enable.visible")
      expect(container.textContent).not.toContain("enable.notVisible")
    })

    test("renders nothing when the roles failed to load", () => {
      state.queries["wa.getWhatsappRoutingRolesAPI"] = {
        isError: true,
        error: new Error("boom"),
      }
      open()
      expect(container.textContent).not.toContain("enable.visible")
      expect(container.textContent).not.toContain("enable.notVisible")
    })

    test("renders nothing for a null snapshot", () => {
      state.queries["wa.getWhatsappRoutingRolesAPI"] = { data: null }
      open()
      expect(container.textContent).not.toContain("enable.visible")
      expect(container.textContent).not.toContain("enable.notVisible")
    })

    test("isStandby true says conversations are visible", () => {
      state.queries["wa.getWhatsappRoutingRolesAPI"] = {
        data: { isStandby: true },
      }
      open()
      expect(container.textContent).toContain("enable.visible")
      expect(container.textContent).not.toContain("enable.notVisible")
    })

    test("isStandby false warns, spells out the Business Suite path and links to it", () => {
      state.queries["wa.getWhatsappRoutingRolesAPI"] = {
        data: { isStandby: false },
      }
      open()
      expect(container.textContent).toContain("enable.notVisible")
      expect(container.textContent).toContain("enable.routingPath")
      expect(
        container.querySelector(`a[href="${LINKS.routing}"]`),
      ).not.toBeNull()
    })

    test("the review blocker has no link; the routing blocker has the path and link", async () => {
      open()
      await act(() => {
        state.mutations["mba.enable"].options.onError(
          new ORPCError("metaBusinessAgentReviewRequired"),
        )
      })
      expect(container.textContent).toContain("enable.review")
      expect(container.querySelector(`a[href="${LINKS.routing}"]`)).toBeNull()
      await act(() => {
        state.mutations["mba.enable"].options.onError(
          new ORPCError("metaBusinessAgentRoutingSetupRequired"),
        )
      })
      expect(container.textContent).toContain("enable.routingPath")
      expect(
        container.querySelector(`a[href="${LINKS.routing}"]`),
      ).not.toBeNull()
    })
  })

  describe("mockup conformance", () => {
    test("go-live lines run take over, visibility, pauses, billing", () => {
      setOverview("off")
      state.queries["wa.getWhatsappRoutingRolesAPI"] = {
        data: { isStandby: false },
      }
      render()
      click(buttonByText("status.goLive"))
      expect(
        inOrder([
          textNode("enable.takeOver"),
          textNode("enable.notVisible"),
          textNode("enable.pauses"),
          textNode("enable.billing"),
        ]),
      ).toBe(true)
    })

    test("the description names the number, in rich text", () => {
      setOverview("off")
      render()
      click(buttonByText("status.goLive"))
      expect(text()).toContain(`enable.descriptionForNumber:${PHONE_NUMBER}`)
    })

    test("without a number it falls back to the generic wording", () => {
      setOverview("off")
      render(true, "")
      click(buttonByText("status.goLive"))
      expect(text()).toContain("metaBusinessAgent.enable.description")
      expect(text()).not.toContain("descriptionForNumber")
    })

    test("fix links are plain text links with a trailing icon, inline with the message", async () => {
      setOverview("off")
      state.queries["wa.getWhatsappRoutingRolesAPI"] = {
        data: { isStandby: false },
      }
      render()
      click(buttonByText("status.goLive"))
      const visibility = container.querySelector(
        `a[href="${LINKS.routing}"]`,
      ) as HTMLAnchorElement
      expect(visibility.className).toContain("text-primary")
      expect(visibility.className).not.toContain("border")
      expect(hasIcon(visibility)).toBe(true)
      expect(visibility.parentElement?.textContent).toContain(
        "enable.notVisible",
      )
      await act(() => {
        state.mutations["mba.enable"].options.onError(
          new ORPCError("metaBusinessAgentPaymentRequired"),
        )
      })
      const billing = container.querySelector(`a[href="${LINKS.billing}"]`)
      expect(hasIcon(billing)).toBe(true)
      expect(billing?.parentElement?.textContent).toContain("enable.payment")
    })

    test("a failed enable still refreshes the overview", async () => {
      setOverview("off")
      render()
      click(buttonByText("status.goLive"))
      state.invalidate.mockClear()
      await act(async () => {
        await state.mutations["mba.enable"].options.onError(
          new ORPCError("metaBusinessAgentPaymentRequired"),
        )
      })
      expect(invalidatedKeys()).toContain("get")
      state.invalidate.mockClear()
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

    test("a failed disable still refreshes the overview", async () => {
      setOverview("live")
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
