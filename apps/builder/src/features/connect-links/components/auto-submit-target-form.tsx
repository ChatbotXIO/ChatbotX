"use client"

import { useEffect, useRef } from "react"

type AutoSubmitTargetFormProps = {
  action: (formData: FormData) => Promise<void>
  targetId: string
  label: string
  /** The standing link's attempt this page was rendered for; omitted for a one-off link. */
  linkId?: string
}

/**
 * The only account the person can connect: submit it as soon as the page
 * loads, so they are not asked to pick from a list of one. The button stays
 * as the fallback when scripts are off or the submit is blocked.
 */
export function AutoSubmitTargetForm({
  action,
  targetId,
  label,
  linkId,
}: AutoSubmitTargetFormProps) {
  const formRef = useRef<HTMLFormElement>(null)
  const submittedRef = useRef(false)

  useEffect(() => {
    if (submittedRef.current) {
      return
    }
    submittedRef.current = true
    formRef.current?.requestSubmit()
  }, [])

  return (
    <form action={action} ref={formRef}>
      <input name="targetId" type="hidden" value={targetId} />
      {linkId ? <input name="linkId" type="hidden" value={linkId} /> : null}
      <button
        className="w-full rounded-md border px-4 py-3 text-left font-medium hover:bg-accent"
        type="submit"
      >
        {label}
      </button>
    </form>
  )
}
