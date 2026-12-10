"use client"

import { detectRequestedLanguage } from "@chatbotx.io/utils/post-language"
import { useEffect, useRef } from "react"

/**
 * Preselects the language chip when the seller's own words ask for one ("in
 * English", "bằng tiếng Thái"). It acts only when the language the words ask
 * for changes, so a chip the seller then picks by hand stays while they keep
 * typing.
 */
export const useAutoPickLanguage = (
  text: string,
  onPick: (language: string) => void,
) => {
  const last = useRef<string | null>(null)
  const pick = useRef(onPick)
  pick.current = onPick
  useEffect(() => {
    const code = detectRequestedLanguage(text)
    if (code === last.current) {
      return
    }
    last.current = code
    if (code) {
      pick.current(code)
    }
  }, [text])
}
