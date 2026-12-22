"use client"

import { useEffect } from "react"
import type { UseFormReturn } from "react-hook-form"
import {
  loadPartnershipDraft,
  type PartnershipDraft,
  savePartnershipDraft,
} from "../lib/partnership-draft-storage"

/**
 * Keeps the partnership ad form in `sessionStorage` while the dialog is open
 * (restored when it opens, so a reconnect does not lose it). The draft's
 * idempotency key names one request: any edit of another field makes a new
 * key, so a changed request is never sent under the key of an earlier one.
 */
export function usePartnershipDraft(input: {
  form: UseFormReturn<PartnershipDraft>
  open: boolean
  workspaceId: string
  integrationId: string
}): void {
  const { form, open, workspaceId, integrationId } = input

  // biome-ignore lint/correctness/useExhaustiveDependencies: `form` is stable; restore and subscribe once per open
  useEffect(() => {
    if (!open) {
      return
    }
    const identity = { workspaceId, integrationId }
    const draft = loadPartnershipDraft(identity)
    form.reset(draft)
    savePartnershipDraft(identity, draft)
    const subscription = form.watch((_values, { name }) => {
      if (name && name !== "idempotencyKey") {
        form.setValue("idempotencyKey", crypto.randomUUID())
      }
      savePartnershipDraft(identity, form.getValues())
    })
    return () => subscription.unsubscribe()
  }, [open, workspaceId, integrationId])
}
