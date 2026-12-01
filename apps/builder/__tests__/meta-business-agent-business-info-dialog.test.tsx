// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act } from "react"
import { describe, expect, test, vi } from "vitest"
import { buildBusinessInfoPatch } from "@/features/meta-business-agent/components/business-info-dialog"
import { state } from "./meta-business-agent-panel.mocks"
import {
  IDS,
  panelHarness,
  setValue,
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

describe("Meta AI agent business info dialog", () => {
  const h = panelHarness()
  const {
    container,
    render,
    setOverview,
    buttonsByText,
    buttonByText,
    click,
    field,
    submit,
    invalidatedKeys,
  } = h
  const ids = IDS

  describe("business info dialog", () => {
    const saved = {
      description: "Shop",
      openingHours: null,
      address: null,
      email: null,
      paymentMethods: null,
      deliveryAndShipping: null,
      returnPolicy: null,
      howToOrder: null,
    }
    const open = () => {
      setOverview("off")
      state.queries["mba.getBusinessInfo"] = { data: saved }
      render()
      click(buttonByText("actions.edit"))
    }

    test("submits only the changed fields, then invalidates and closes", async () => {
      open()
      await act(async () =>
        setValue(field('input[name="address"]'), " 1 Main "),
      )
      await submit(field('input[name="address"]'))
      expect(
        state.mutations["mba.updateBusinessInfo"].mutate,
      ).toHaveBeenCalledWith({ ...ids, address: "1 Main" })
      await act(async () => {
        await state.mutations["mba.updateBusinessInfo"].options.onSuccess()
      })
      expect(invalidatedKeys()).toContain("getBusinessInfo")
      expect(invalidatedKeys()).toContain("get")
      expect(container.textContent).not.toContain(
        "metaBusinessAgent.businessInfo.title",
      )
    })

    test("a failed save refreshes the business info so the next diff starts from Meta's value", async () => {
      open()
      await act(async () => {
        await state.mutations["mba.updateBusinessInfo"].options.onError(
          new ORPCError("metaBusinessAgentBusinessInfoReset"),
        )
      })
      expect(invalidatedKeys()).toContain("getBusinessInfo")
    })

    test("every field is locked while a save is pending", async () => {
      open()
      state.pending["mba.updateBusinessInfo"] = true
      await render()
      const fields = Object.keys(saved).map((name) => field(`[name="${name}"]`))
      expect(fields.every((element) => element !== null)).toBe(true)
      expect(fields.every((element) => element.disabled)).toBe(true)
      state.pending["mba.updateBusinessInfo"] = false
    })

    test("fields are disabled until the saved value has loaded", async () => {
      setOverview("off")
      state.queries["mba.getBusinessInfo"] = { isPending: true }
      render()
      click(buttonByText("actions.edit"))
      expect(field('[name="description"]').disabled).toBe(true)
      expect(buttonByText("actions.save").disabled).toBe(true)
      state.queries["mba.getBusinessInfo"] = { data: saved }
      await render()
      expect(field('[name="description"]').disabled).toBe(false)
      expect(field('[name="description"]').value).toBe("Shop")
    })

    test("a refetch while the dialog is open keeps what the user typed and diffs against the new data", async () => {
      open()
      await act(async () => setValue(field('input[name="address"]'), "1 Main"))
      state.queries["mba.getBusinessInfo"] = {
        data: { ...saved, description: "New shop", address: "Old road" },
      }
      await render()
      expect(field('input[name="address"]').value).toBe("1 Main")
      expect(field('[name="description"]').value).toBe("Shop")
      await submit(field('input[name="address"]'))
      // Only the edited field is sent; the untouched description keeps Meta's value.
      expect(
        state.mutations["mba.updateBusinessInfo"].mutate,
      ).toHaveBeenCalledWith({ ...ids, address: "1 Main" })
    })

    test("after a failed save the form on screen is saved in full, even untouched fields", async () => {
      setOverview("off")
      const withEmail = { ...saved, description: "D", email: "e" }
      state.queries["mba.getBusinessInfo"] = { data: withEmail }
      render()
      click(buttonByText("actions.edit"))
      await act(async () => setValue(field('input[name="email"]'), ""))
      await submit(field('input[name="email"]'))
      await act(async () => {
        await state.mutations["mba.updateBusinessInfo"].options.onError(
          new ORPCError("metaBusinessAgentBusinessInfoReset"),
        )
      })
      state.mutations["mba.updateBusinessInfo"].mutate.mockClear()
      // The refetch finds Meta's data wiped; the form still shows the old values.
      state.queries["mba.getBusinessInfo"] = {
        data: { ...saved, description: null },
        dataUpdatedAt: Date.now() + 1000,
      }
      await render()
      expect(field('[name="description"]').value).toBe("D")
      await submit(field('input[name="email"]'))
      const [sent] =
        state.mutations["mba.updateBusinessInfo"].mutate.mock.calls[0]
      expect(sent.description).toBe("D")
      expect(sent.email).toBeUndefined()
    })

    test("after a failed save and a failed refetch, Save stays locked and Enter does not submit", async () => {
      open()
      await act(async () => setValue(field('input[name="address"]'), "1 Main"))
      await act(async () => {
        await state.mutations["mba.updateBusinessInfo"].options.onError(
          new ORPCError("metaBusinessAgentBusinessInfoReset"),
        )
      })
      state.queries["mba.getBusinessInfo"] = {
        data: saved,
        dataUpdatedAt: 0,
        isError: true,
        error: new Error("read failed"),
      }
      await render()
      expect(buttonByText("actions.save").disabled).toBe(true)
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        "messages.unknownError",
      )
      expect(field('input[name="address"]').value).toBe("1 Main")
      await submit(field('input[name="address"]'))
      expect(
        state.mutations["mba.updateBusinessInfo"].mutate,
      ).not.toHaveBeenCalled()
      click(buttonByText("checkAgain"))
      expect(state.refetch).toHaveBeenCalled()
    })

    test("once the retry read succeeds with wiped data, Save sends the displayed values", async () => {
      setOverview("off")
      state.queries["mba.getBusinessInfo"] = {
        data: { ...saved, description: "D" },
      }
      render()
      click(buttonByText("actions.edit"))
      await act(async () => setValue(field('input[name="email"]'), "e"))
      await act(async () => {
        await state.mutations["mba.updateBusinessInfo"].options.onError(
          new ORPCError("metaBusinessAgentBusinessInfoReset"),
        )
      })
      state.queries["mba.getBusinessInfo"] = {
        data: saved,
        dataUpdatedAt: 0,
        isError: true,
        error: new Error("read failed"),
      }
      await render()
      expect(buttonByText("actions.save").disabled).toBe(true)
      state.queries["mba.getBusinessInfo"] = {
        data: { ...saved, description: null },
        dataUpdatedAt: Date.now() + 1000,
      }
      await render()
      expect(buttonByText("actions.save").disabled).toBe(false)
      await submit(field('input[name="email"]'))
      const [sent] =
        state.mutations["mba.updateBusinessInfo"].mutate.mock.calls[0]
      expect(sent.description).toBe("D")
      expect(sent.email).toBe("e")
    })

    test("Save is disabled while the refetch after a failed save runs", async () => {
      open()
      await act(async () => {
        await state.mutations["mba.updateBusinessInfo"].options.onError(
          new Error("boom"),
        )
      })
      state.queries["mba.getBusinessInfo"] = { data: saved, isFetching: true }
      await render()
      expect(buttonByText("actions.save").disabled).toBe(true)
    })

    const mutate = () => state.mutations["mba.updateBusinessInfo"].mutate
    const failSave = async (error: Error) => {
      await act(async () => {
        await state.mutations["mba.updateBusinessInfo"].options.onError(error)
      })
    }
    const openWithDescription = () => {
      setOverview("off")
      state.queries["mba.getBusinessInfo"] = {
        data: { ...saved, description: "D" },
      }
      render()
      click(buttonByText("actions.edit"))
    }
    // The retry read after a failure: Meta's description is now wiped.
    const readAfterFailure = async () => {
      state.queries["mba.getBusinessInfo"] = {
        data: { ...saved, description: null },
        dataUpdatedAt: Date.now() + 1000,
      }
      await render()
    }

    test("after an ordinary failure a retry sends only the fields edited since filling", async () => {
      openWithDescription()
      await act(async () => setValue(field('input[name="email"]'), "e"))
      await failSave(new ORPCError("metaBusinessAgentBusy"))
      state.queries["mba.getBusinessInfo"] = {
        data: { ...saved, description: "Newer" },
        dataUpdatedAt: Date.now() + 1000,
      }
      await render()
      expect(buttonByText("actions.save").disabled).toBe(false)
      await submit(field('input[name="email"]'))
      expect(mutate()).toHaveBeenCalledWith({ ...ids, email: "e" })
    })

    test("after an unknown outcome a retry sends every displayed field", async () => {
      openWithDescription()
      await act(async () => setValue(field('input[name="email"]'), "e"))
      await failSave(new ORPCError("metaBusinessAgentOutcomeUnknown"))
      await readAfterFailure()
      await submit(field('input[name="email"]'))
      expect(mutate()).toHaveBeenCalledWith({
        ...ids,
        description: "D",
        email: "e",
      })
    })

    test("a reset keeps full restoration through a later ordinary failure", async () => {
      openWithDescription()
      await act(async () => setValue(field('input[name="email"]'), "e"))
      await failSave(new ORPCError("metaBusinessAgentBusinessInfoReset"))
      await failSave(new ORPCError("metaBusinessAgentBusy"))
      await readAfterFailure()
      await submit(field('input[name="email"]'))
      expect(mutate()).toHaveBeenCalledWith({
        ...ids,
        description: "D",
        email: "e",
      })
    })

    test("cancelling discards the edits: reopening shows the saved value", async () => {
      open()
      await act(async () =>
        setValue(field('input[name="address"]'), "Typed then cancelled"),
      )
      click(buttonByText("actions.cancel"))
      expect(field('input[name="address"]')).toBeNull()
      click(buttonByText("actions.edit"))
      expect(field('input[name="address"]').value).toBe("")
    })

    test("an unchanged form closes without calling the API", async () => {
      open()
      await submit(field('input[name="address"]'))
      expect(
        state.mutations["mba.updateBusinessInfo"].mutate,
      ).not.toHaveBeenCalled()
      expect(container.textContent).not.toContain(
        "metaBusinessAgent.businessInfo.title",
      )
    })
  })

  describe("mockup conformance", () => {
    test("business info fields follow the mockup order", () => {
      setOverview("off")
      state.queries["mba.getBusinessInfo"] = { data: {} }
      render()
      click(buttonsByText("actions.edit")[0])
      const names = Array.from(
        container.querySelectorAll("form input[name], form textarea[name]"),
      ).map((node) => node.getAttribute("name"))
      expect(names).toEqual([
        "description",
        "openingHours",
        "email",
        "address",
        "paymentMethods",
        "deliveryAndShipping",
        "returnPolicy",
        "howToOrder",
      ])
    })

    test("payment methods and how to order are single-line inputs, Cancel is outlined", () => {
      setOverview("off")
      state.queries["mba.getBusinessInfo"] = { data: {} }
      render()
      click(buttonsByText("actions.edit")[0])
      for (const name of ["paymentMethods", "howToOrder"]) {
        expect(container.querySelector(`input[name="${name}"]`)).not.toBeNull()
        expect(container.querySelector(`textarea[name="${name}"]`)).toBeNull()
      }
      expect(
        container.querySelector('textarea[name="returnPolicy"]'),
      ).not.toBeNull()
      expect(buttonByText("actions.cancel").className).toContain("border")
    })
  })
})

describe("buildBusinessInfoPatch", () => {
  const saved = {
    description: "Shop",
    openingHours: null,
    address: null,
    email: null,
    paymentMethods: null,
    deliveryAndShipping: null,
    returnPolicy: null,
    howToOrder: null,
  }
  const form = {
    description: "Shop",
    openingHours: "",
    address: "",
    email: "",
    paymentMethods: "",
    deliveryAndShipping: "",
    returnPolicy: "",
    howToOrder: "",
  }

  test("sends nothing when nothing changed", () => {
    expect(buildBusinessInfoPatch(saved, form)).toEqual({})
  })

  test("sends changed fields only and clears emptied ones with null", () => {
    expect(
      buildBusinessInfoPatch(saved, {
        ...form,
        description: "",
        openingHours: " 9-5 ",
      }),
    ).toEqual({ description: null, openingHours: "9-5" })
  })
})
