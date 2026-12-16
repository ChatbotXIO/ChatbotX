"use client"

import { useEffect, useState } from "react"

/**
 * Whether `value` differs from what the person last saw saved: the value the
 * page loaded with, and after `markSaved()` the value as it is once that save
 * has been applied. Comparing with the refetched post would be wrong: the
 * server normalises fields, so a saved post would still look edited.
 */
export function useSavedBaseline(value: unknown): {
  isDirty: boolean
  markSaved: () => void
} {
  const key = JSON.stringify(value)
  const [baseline, setBaseline] = useState(key)
  const [isSaved, setIsSaved] = useState(false)

  // Taken after the render that applied the save's own changes (saved files).
  useEffect(() => {
    if (isSaved) {
      setBaseline(key)
      setIsSaved(false)
    }
  }, [isSaved, key])

  return { isDirty: key !== baseline, markSaved: () => setIsSaved(true) }
}
