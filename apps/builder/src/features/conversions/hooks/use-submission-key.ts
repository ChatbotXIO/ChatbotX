"use client"

import { useRef } from "react"
import { type SendEventDraft, submissionContentOf } from "../lib/send-event"

/**
 * The submission (idempotency) key of the send dialog. It belongs to the event's
 * content, not to a step or an edit: the same content always reads the same key
 * (Back and Next, a lost response, or editing and reverting), so a repeat is one
 * send; different content gets a different one. Keys are minted per dialog, so a
 * reopened dialog never reuses one.
 */
export function useSubmissionKey(
  draft: SendEventDraft,
  destinationKey: string | null,
): string {
  const keyByContent = useRef(new Map<string, string>())
  const content = JSON.stringify(submissionContentOf(draft, destinationKey))
  const known = keyByContent.current.get(content)
  if (known) {
    return known
  }
  const minted = crypto.randomUUID()
  keyByContent.current.set(content, minted)
  return minted
}
