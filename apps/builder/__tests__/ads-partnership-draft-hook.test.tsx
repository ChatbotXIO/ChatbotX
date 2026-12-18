// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { type UseFormReturn, useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { usePartnershipDraft } from "@/features/ads-campaign/hooks/use-partnership-draft"
import {
  loadPartnershipDraft,
  newPartnershipDraft,
  type PartnershipDraft,
  savePartnershipDraft,
} from "@/features/ads-campaign/lib/partnership-draft-storage"

const identity = { workspaceId: "ws_1", integrationId: "ig_1" }

let container: HTMLDivElement
let root: Root
let form: UseFormReturn<PartnershipDraft>

function Harness({ open }: { open: boolean }) {
  form = useForm<PartnershipDraft>({ defaultValues: newPartnershipDraft() })
  usePartnershipDraft({ form, open, ...identity })
  return null
}

const render = (open: boolean) =>
  act(() => {
    root.render(<Harness open={open} />)
  })

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  window.sessionStorage.clear()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("usePartnershipDraft", () => {
  test("restores the saved draft with its key when the dialog opens", () => {
    const saved = {
      ...newPartnershipDraft(),
      name: "Creator ad",
      contentId: "m_1",
    }
    savePartnershipDraft(identity, saved)

    render(true)

    expect(form.getValues()).toEqual(saved)
  })

  test("an edit makes a new idempotency key and the draft is saved with it", () => {
    render(true)
    const before = form.getValues("idempotencyKey")

    act(() => form.setValue("name", "Edited"))

    const after = form.getValues("idempotencyKey")
    expect(after).not.toBe(before)
    expect(loadPartnershipDraft(identity)).toMatchObject({
      name: "Edited",
      idempotencyKey: after,
    })
  })

  test("saves nothing while the dialog is closed", () => {
    render(false)

    act(() => form.setValue("name", "Edited"))

    expect(window.sessionStorage.length).toBe(0)
  })
})
