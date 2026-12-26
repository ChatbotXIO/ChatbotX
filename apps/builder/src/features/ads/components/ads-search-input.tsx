"use client"

import { Input } from "@chatbotx.io/ui/components/ui/input"
import { useDebouncedCallback } from "@chatbotx.io/ui/hooks/use-debounced-callback"
import { SearchIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

const SEARCH_DEBOUNCE_MS = 300

/** The search box of an Ads page: typed text commits after a pause; a URL change from elsewhere (back, a link) replaces it. */
export function AdsSearchInput({
  label,
  maxLength,
  onCommit,
  value,
}: {
  label: string
  maxLength: number
  onCommit: (value: string | null) => void
  /** The committed search (the URL's). */
  value: string | null
}) {
  const [search, setSearch] = useState(value ?? "")
  const lastCommitted = useRef(value)
  const commit = useDebouncedCallback((text: string) => {
    const next = text.trim() || null
    lastCommitted.current = next
    onCommit(next)
  }, SEARCH_DEBOUNCE_MS)

  useEffect(() => {
    if (value !== lastCommitted.current) {
      commit.cancel()
      lastCommitted.current = value
      setSearch(value ?? "")
    }
  }, [value, commit])

  return (
    <div className="relative min-w-0 flex-1 basis-48">
      <SearchIcon
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        aria-label={label}
        className="h-9 pl-9"
        maxLength={maxLength}
        onChange={(event) => {
          setSearch(event.target.value)
          commit(event.target.value)
        }}
        placeholder={label}
        type="search"
        value={search}
      />
    </div>
  )
}
