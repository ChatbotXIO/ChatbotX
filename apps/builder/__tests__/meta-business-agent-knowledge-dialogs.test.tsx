// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act } from "react"
import { toast } from "sonner"
import { describe, expect, test, vi } from "vitest"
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

describe("Meta AI agent FAQ and instruction dialogs", () => {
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
    iconButton,
    invalidatedKeys,
    text,
    precedes,
  } = h
  const ids = IDS

  const DIALOGS = [
    {
      name: "FAQ",
      manageIndex: 0,
      listQuery: "mba.listFaqs",
      listKey: "listFaqs",
      listData: {
        faqs: [
          { id: "f-1", question: "Q1?", answer: "A1" },
          { id: "f-2", question: "Q2?", answer: "A2" },
        ],
      },
      itemIds: ["f-1", "f-2"],
      mutations: {
        create: "mba.createFaq",
        update: "mba.updateFaq",
        remove: "mba.deleteFaq",
      },
      removeVariables: (id: string) => ({ ...ids, faqId: id }),
      editButton: (index: number) =>
        iconButton("metaBusinessAgent.faqs.editQuestion", index),
      deleteButton: (index: number) =>
        iconButton("metaBusinessAgent.faqs.deleteQuestion", index),
      addLabel: "metaBusinessAgent.faqs.add",
      fieldSelectors: ["#mba-faq-question", "#mba-faq-answer"],
      typedSelector: "#mba-faq-answer",
      newDraft: [
        ["#mba-faq-question", "Q?"],
        ["#mba-faq-answer", "A."],
      ],
    },
    {
      name: "instructions",
      manageIndex: 1,
      listQuery: "mba.listInstructions",
      listKey: "listInstructions",
      listData: {
        instructions: [
          {
            id: "i-a",
            name: "Returns",
            whenToUse: "Asked about returns",
            instructions: "Explain",
            reviewStatus: "active",
          },
          {
            id: "i-b",
            name: "Sizes",
            whenToUse: "Asked about sizes",
            instructions: "Show chart",
            reviewStatus: "inReview",
          },
          {
            id: "i-c",
            name: "Promo",
            whenToUse: "Asked about promos",
            instructions: "Offer",
            reviewStatus: "blocked",
          },
        ],
      },
      itemIds: ["i-a", "i-b", "i-c"],
      mutations: {
        create: "mba.createInstruction",
        update: "mba.updateInstruction",
        remove: "mba.deleteInstruction",
      },
      removeVariables: (id: string) => ({ ...ids, instructionId: id }),
      editButton: (index: number) => iconButton("actions.edit", index),
      deleteButton: (index: number) => iconButton("actions.delete", index),
      addLabel: "metaBusinessAgent.instructions.add",
      fieldSelectors: [
        "#mba-instruction-name",
        "#mba-instruction-when",
        "#mba-instruction-body",
      ],
      typedSelector: "#mba-instruction-body",
      newDraft: [
        ["#mba-instruction-name", "N"],
        ["#mba-instruction-when", "W"],
        ["#mba-instruction-body", "B"],
      ],
    },
  ]

  const openFaqs = () => {
    setOverview("off")
    state.queries["mba.listFaqs"] = {
      data: { faqs: [{ id: "f-1", question: "Q1?", answer: "A1" }] },
    }
    render()
    click(buttonsByText("actions.manage")[0])
  }
  const instructionsData = DIALOGS[1].listData
  const openInstructions = () => {
    setOverview("off")
    state.queries["mba.listInstructions"] = { data: instructionsData }
    render()
    click(buttonsByText("actions.manage")[1])
  }
  const alert = () => container.querySelector('p[role="alert"]')

  // The draft/save rules are shared by both dialogs (one hook), so they are
  // asserted once for each of them.
  describe.each(DIALOGS)("$name dialog draft handling", (dialog) => {
    const { mutations } = dialog
    const open = () => {
      setOverview("off")
      state.queries[dialog.listQuery] = { data: dialog.listData }
      render()
      click(buttonsByText("actions.manage")[dialog.manageIndex])
    }
    const typed = () => field(dialog.typedSelector)
    const submitDraft = () => submit(typed())
    const fire = {
      success: async (name: string, variables?: unknown) =>
        act(async () => {
          await state.mutations[name].options.onSuccess(undefined, variables)
        }),
      // What a started request carries to its failure (TanStack `onMutate` context).
      started: (name: string) => state.mutations[name].options.onMutate?.(),
      error: async (
        name: string,
        error: Error = new Error("boom"),
        context?: unknown,
      ) =>
        act(async () => {
          await state.mutations[name].options.onError(error, undefined, context)
        }),
    }

    test("a finished save keeps a newer draft the user opened meanwhile", async () => {
      open()
      click(dialog.editButton(0))
      await submitDraft()
      click(dialog.editButton(1))
      await act(async () => setValue(typed(), "Typed B"))
      await fire.success(mutations.update)
      expect(typed().value).toBe("Typed B")
    })

    test("the draft's fields are disabled while its save is pending, and cleared after it succeeds", async () => {
      open()
      click(dialog.editButton(0))
      await submitDraft()
      state.pending[mutations.update] = true
      await render()
      for (const selector of dialog.fieldSelectors) {
        expect(field(selector).disabled).toBe(true)
      }
      expect(buttonByText("actions.save").disabled).toBe(true)
      // A delete during the save would leave its error or result without a draft.
      for (let index = 0; index < 2; index++) {
        expect(dialog.deleteButton(index).disabled).toBe(true)
      }
      state.pending[mutations.update] = false
      await fire.success(mutations.update)
      expect(typed()).toBeNull()
    })

    test("Save and the fields are disabled while a delete is pending", async () => {
      open()
      click(dialog.editButton(0))
      state.pending[mutations.remove] = true
      await render()
      for (const selector of dialog.fieldSelectors) {
        expect(field(selector).disabled).toBe(true)
      }
      expect(buttonByText("actions.save").disabled).toBe(true)
      expect(dialog.deleteButton(1).disabled).toBe(true)
    })

    test("Add and every Edit are disabled while a save is pending", async () => {
      open()
      click(dialog.editButton(0))
      await submitDraft()
      state.pending[mutations.update] = true
      await render()
      expect(buttonByText(dialog.addLabel).disabled).toBe(true)
      for (const index of [0, 1]) {
        expect(dialog.editButton(index).disabled).toBe(true)
      }
      expect(buttonByText("actions.cancel").disabled).toBe(false)
    })

    test("a failed save shows no alert under another draft, only a toast", async () => {
      open()
      click(dialog.editButton(0))
      await submitDraft()
      click(dialog.editButton(1))
      await fire.error(mutations.update)
      expect(alert()).toBeNull()
      expect(toast.error).toHaveBeenCalledTimes(1)
    })

    test("a failed save keeps its alert under the draft it came from", async () => {
      open()
      click(dialog.editButton(0))
      await submitDraft()
      await fire.error(mutations.update)
      expect(alert()).not.toBeNull()
      expect(toast.error).not.toHaveBeenCalled()
    })

    test("a failed save after close and reopen shows no stale alert", async () => {
      open()
      click(dialog.editButton(0))
      await submitDraft()
      click(container.querySelector('[data-testid="dialog-x"]') as Element)
      click(buttonsByText("actions.manage")[dialog.manageIndex])
      await fire.error(mutations.update)
      expect(alert()).toBeNull()
      expect(toast.error).toHaveBeenCalledTimes(1)
    })

    test("closing through the dialog's X discards the draft and the error", async () => {
      open()
      click(buttonByText(dialog.addLabel))
      for (const [selector, value] of dialog.newDraft) {
        await act(async () => setValue(field(selector), value))
      }
      await submit(field(dialog.newDraft[0][0]))
      await fire.error(mutations.create)
      expect(alert()).not.toBeNull()
      click(container.querySelector('[data-testid="dialog-x"]') as Element)
      click(buttonsByText("actions.manage")[dialog.manageIndex])
      expect(container.querySelector(dialog.newDraft[0][0])).toBeNull()
      expect(alert()).toBeNull()
    })

    test("deleting the item being edited clears its draft", async () => {
      open()
      click(dialog.editButton(1))
      await fire.success(
        mutations.remove,
        dialog.removeVariables(dialog.itemIds[1]),
      )
      expect(typed()).toBeNull()
    })

    test("deleting another item keeps the open draft", async () => {
      open()
      click(dialog.editButton(1))
      await act(async () => setValue(typed(), "Edited"))
      await fire.success(
        mutations.remove,
        dialog.removeVariables(dialog.itemIds[0]),
      )
      expect(typed().value).toBe("Edited")
    })

    test("deleting another item keeps the open draft's save error", async () => {
      open()
      click(dialog.editButton(1))
      await submitDraft()
      await fire.error(mutations.update)
      expect(alert()).not.toBeNull()
      await fire.success(
        mutations.remove,
        dialog.removeVariables(dialog.itemIds[0]),
      )
      expect(alert()).not.toBeNull()
    })

    test.each([
      "create",
      "update",
      "remove",
    ] as const)("a failed %s still refreshes the list and the overview", async (kind) => {
      open()
      await fire.error(mutations[kind])
      expect(invalidatedKeys()).toEqual(
        expect.arrayContaining([dialog.listKey, "get"]),
      )
    })

    test("a failed delete shows its message under the dialog", async () => {
      open()
      const context = fire.started(mutations.remove)
      await fire.error(mutations.remove, new ORPCError("conflict"), context)
      expect(text()).toContain("metaBusinessAgent.errors.conflict")
      expect(toast.error).not.toHaveBeenCalled()
    })

    test("a delete that fails after the dialog was closed shows no stale alert, only a toast", async () => {
      open()
      const context = fire.started(mutations.remove)
      click(container.querySelector('[data-testid="dialog-x"]') as Element)
      click(buttonsByText("actions.manage")[dialog.manageIndex])
      await fire.error(mutations.remove, new ORPCError("conflict"), context)
      expect(alert()).toBeNull()
      expect(toast.error).toHaveBeenCalledTimes(1)
      expect(invalidatedKeys()).toEqual(
        expect.arrayContaining([dialog.listKey, "get"]),
      )
    })
  })

  describe("FAQ dialog", () => {
    test("FAQ dialog creates a question with the typed inputs", async () => {
      setOverview("off")
      state.queries["mba.listFaqs"] = { data: { faqs: [] } }
      render()
      // the checklist "Manage" button of the FAQs row
      click(buttonByText("actions.manage"))
      click(buttonByText("metaBusinessAgent.faqs.add"))
      const question = container.querySelector(
        "#mba-faq-question",
      ) as HTMLInputElement
      const answer = container.querySelector(
        "#mba-faq-answer",
      ) as HTMLTextAreaElement
      await act(async () => setValue(question, " Q? "))
      await act(async () => setValue(answer, "A."))
      await act(() => {
        question
          .closest("form")
          ?.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          )
      })
      expect(state.mutations["mba.createFaq"].mutate).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        question: "Q?",
        answer: "A.",
      })
      await act(async () => {
        await state.mutations["mba.createFaq"].options.onSuccess()
      })
      expect(state.invalidate).toHaveBeenCalledWith({
        queryKey: ["mba", "listFaqs"],
      })
      // A second save, so the rejection below belongs to the open draft.
      click(buttonByText("metaBusinessAgent.faqs.add"))
      await act(async () => setValue(field("#mba-faq-question"), "Q2?"))
      await act(async () => setValue(field("#mba-faq-answer"), "A2."))
      await submit(field("#mba-faq-answer"))
      await act(() => {
        state.mutations["mba.createFaq"].options.onError(
          new ORPCError("metaBusinessAgentContentRejected"),
        )
      })
      expect(container.textContent).toContain(
        "metaBusinessAgent.faqs.contentRejected",
      )
      expect(container.textContent).not.toContain(
        "metaBusinessAgent.errors.contentRejected",
      )
    })

    test("editing a question updates it and invalidates the list", async () => {
      openFaqs()
      click(iconButton("metaBusinessAgent.faqs.editQuestion"))
      await act(async () => setValue(field("#mba-faq-answer"), "A2"))
      await submit(field("#mba-faq-answer"))
      expect(state.mutations["mba.updateFaq"].mutate).toHaveBeenCalledWith({
        ...ids,
        faqId: "f-1",
        question: "Q1?",
        answer: "A2",
      })
      await act(async () => {
        await state.mutations["mba.updateFaq"].options.onSuccess()
      })
      expect(invalidatedKeys()).toContain("listFaqs")
    })

    test("deleting a question invalidates the list", async () => {
      openFaqs()
      click(iconButton("metaBusinessAgent.faqs.deleteQuestion"))
      expect(state.mutations["mba.deleteFaq"].mutate).not.toHaveBeenCalled()
      click(buttonByText("confirmRemove.confirm"))
      expect(state.mutations["mba.deleteFaq"].mutate).toHaveBeenCalledWith({
        ...ids,
        faqId: "f-1",
      })
      await act(async () => {
        await state.mutations["mba.deleteFaq"].options.onSuccess(undefined, {
          ...ids,
          faqId: "f-1",
        })
      })
      expect(invalidatedKeys()).toContain("listFaqs")
      expect(toast.success).toHaveBeenCalledWith("messages.savedSuccessfully")
    })

    test("the FAQ draft form comes before the list", () => {
      setOverview("off")
      state.queries["mba.listFaqs"] = {
        data: { faqs: [{ id: "f-1", question: "Q1?", answer: "A1" }] },
      }
      render()
      click(buttonsByText("actions.manage")[0])
      click(buttonByText("metaBusinessAgent.faqs.add"))
      expect(
        precedes(
          container.querySelector("#mba-faq-question")?.closest("form") ?? null,
          container.querySelector('[data-testid="dialog"] ul'),
        ),
      ).toBe(true)
    })

    test("the header Add question button opens the draft form", () => {
      openFaqs()
      expect(container.querySelector("#mba-faq-question")).toBeNull()
      const add = buttonByText("metaBusinessAgent.faqs.add")
      expect(
        precedes(add, container.querySelector('[data-testid="dialog"] ul')),
      ).toBe(true)
      click(add)
      expect(container.querySelector("#mba-faq-question")).not.toBeNull()
    })

    test("Add question resets a draft that was being edited", () => {
      openFaqs()
      click(iconButton("metaBusinessAgent.faqs.editQuestion"))
      expect(field("#mba-faq-question").value).toBe("Q1?")
      click(buttonByText("metaBusinessAgent.faqs.add"))
      expect(field("#mba-faq-question").value).toBe("")
    })

    test("form buttons are right-aligned: Cancel then Save, Cancel always shown", () => {
      openFaqs()
      click(buttonByText("metaBusinessAgent.faqs.add"))
      const row = container.querySelector("form > div.justify-end")
      const labels = Array.from(row?.querySelectorAll("button") ?? []).map(
        (button) => button.textContent,
      )
      expect(labels).toEqual(["actions.cancel", "actions.save"])
      click(buttonByText("actions.cancel"))
      expect(container.querySelector("#mba-faq-question")).toBeNull()
    })

    test("the footer keeps the saved note and Done", () => {
      openFaqs()
      expect(text()).toContain("metaBusinessAgent.faqs.savedNote")
      expect(buttonByText("metaBusinessAgent.done")).toBeDefined()
    })

    test("closing with Done discards the draft and the error", async () => {
      openFaqs()
      click(buttonByText("metaBusinessAgent.faqs.add"))
      await act(async () => setValue(field("#mba-faq-question"), "Q?"))
      await act(async () => setValue(field("#mba-faq-answer"), "A."))
      await submit(field("#mba-faq-answer"))
      await act(() => {
        state.mutations["mba.createFaq"].options.onError(new Error("boom"))
      })
      expect(container.querySelector('p[role="alert"]')).not.toBeNull()
      click(buttonByText("metaBusinessAgent.done"))
      click(buttonsByText("actions.manage")[0])
      expect(container.querySelector("#mba-faq-question")).toBeNull()
      expect(container.querySelector('p[role="alert"]')).toBeNull()
    })
  })

  describe("instructions dialog", () => {
    test("lists each instruction with its review pill", () => {
      openInstructions()
      expect(container.textContent).toContain("instructions.status.active")
      expect(container.textContent).toContain("instructions.status.inReview")
      expect(container.textContent).toContain("instructions.status.blocked")
    })

    test("creates an instruction and invalidates the list", async () => {
      openInstructions()
      click(buttonByText("metaBusinessAgent.instructions.add"))
      await act(async () => setValue(field("#mba-instruction-name"), " Gifts "))
      await act(async () =>
        setValue(field("#mba-instruction-when"), "Asked about gifts"),
      )
      await act(async () => setValue(field("#mba-instruction-body"), "Wrap"))
      await submit(field("#mba-instruction-name"))
      expect(
        state.mutations["mba.createInstruction"].mutate,
      ).toHaveBeenCalledWith({
        ...ids,
        name: "Gifts",
        whenToUse: "Asked about gifts",
        instructions: "Wrap",
      })
      await act(async () => {
        await state.mutations["mba.createInstruction"].options.onSuccess()
      })
      expect(invalidatedKeys()).toContain("listInstructions")
      expect(field("#mba-instruction-name")).toBeNull()
    })

    test("updates an instruction and invalidates the list", async () => {
      openInstructions()
      click(iconButton("actions.edit", 0))
      await act(async () => setValue(field("#mba-instruction-body"), "New"))
      await submit(field("#mba-instruction-name"))
      expect(
        state.mutations["mba.updateInstruction"].mutate,
      ).toHaveBeenCalledWith({
        ...ids,
        instructionId: "i-a",
        name: "Returns",
        whenToUse: "Asked about returns",
        instructions: "New",
      })
      await act(async () => {
        await state.mutations["mba.updateInstruction"].options.onSuccess()
      })
      expect(invalidatedKeys()).toContain("listInstructions")
    })

    test("deleting invalidates the list and shows the failure of a rejected delete", async () => {
      openInstructions()
      click(iconButton("actions.delete", 2))
      click(buttonByText("confirmRemove.confirm"))
      expect(
        state.mutations["mba.deleteInstruction"].mutate,
      ).toHaveBeenCalledWith({ ...ids, instructionId: "i-c" })
      await act(async () => {
        await state.mutations["mba.deleteInstruction"].options.onSuccess(
          undefined,
          { ...ids, instructionId: "i-c" },
        )
      })
      expect(invalidatedKeys()).toContain("listInstructions")
      const context =
        state.mutations["mba.deleteInstruction"].options.onMutate?.()
      await act(() => {
        state.mutations["mba.deleteInstruction"].options.onError(
          new ORPCError("conflict"),
          undefined,
          context,
        )
      })
      expect(container.textContent).toContain(
        "metaBusinessAgent.errors.conflict",
      )
    })

    test("Add instruction is in the header and the editor follows the list", () => {
      openInstructions()
      const add = buttonByText("metaBusinessAgent.instructions.add")
      expect(
        precedes(add, container.querySelector('[data-testid="dialog"] ul')),
      ).toBe(true)
      click(iconButton("actions.edit", 1))
      expect(
        precedes(
          container.querySelector('[data-testid="dialog"] ul'),
          field("#mba-instruction-name").closest("form"),
        ),
      ).toBe(true)
    })

    test("the editor Delete is a ghost destructive button and there is no Done footer", () => {
      openInstructions()
      click(iconButton("actions.edit", 0))
      const remove = buttonsByText("actions.delete").find(
        (button) => button.textContent === "actions.delete",
      )
      expect(remove?.className).toContain("text-destructive")
      expect(remove?.className).not.toContain("bg-destructive")
      expect(buttonByText("metaBusinessAgent.done")).toBeUndefined()
    })
  })
})
