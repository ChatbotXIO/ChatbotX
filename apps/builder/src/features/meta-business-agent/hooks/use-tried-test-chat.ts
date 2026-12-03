import { useEffect, useState } from "react"

const storageKey = (inboxId: string) => `mba-tried-test-chat:${inboxId}`

const readStored = (inboxId: string): boolean => {
  try {
    return window.localStorage.getItem(storageKey(inboxId)) === "1"
  } catch {
    // Private windows and blocked site data: the panel still works without it.
    return false
  }
}

/**
 * Whether the owner got a reply in the test chat on this number, remembered in
 * this browser so the card does not fall back to "Ready to try" on a reload.
 * Read after mount, so the server and first client render agree.
 */
export const useTriedTestChat = (inboxId: string) => {
  const [hasTried, setHasTried] = useState(false)

  useEffect(() => {
    setHasTried(readStored(inboxId))
  }, [inboxId])

  const markTried = () => {
    setHasTried(true)
    try {
      window.localStorage.setItem(storageKey(inboxId), "1")
    } catch {
      // Not remembered across reloads; the state above still holds for now.
    }
  }

  return { hasTried, markTried }
}
