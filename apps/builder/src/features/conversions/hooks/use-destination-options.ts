import { useEffect, useState } from "react"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { useConversionDestinations } from "./use-conversions"

const SEARCH_DEBOUNCE_MS = 300

type DestinationOptionsScope = {
  /** The Meta destinations only (the send and rule routes take no other); omitted: every platform. */
  platform?: "meta"
  /** Keeps the ones that can send now; rules of a disconnected destination are still listed, so the Auto send filter reads them all. */
  connectedOnly?: boolean
}

/**
 * The destinations a picker offers, searched on the server by what the member
 * types and read a page at a time, so a workspace with hundreds of Pages is
 * never loaded whole.
 */
export function useDestinationOptions({
  platform,
  connectedOnly,
}: DestinationOptionsScope) {
  const [keyword, setKeyword] = useState("")
  const search = useDebouncedValue(keyword.trim(), SEARCH_DEBOUNCE_MS)
  const list = useConversionDestinations({
    platform,
    connected: connectedOnly ? true : undefined,
    sort: "adCustomers",
    search: search || undefined,
  })
  const [highlighted, setHighlighted] = useState("")
  const firstKey = list.data?.pages[0]?.data[0]?.destinationKey ?? ""
  // cmdk only picks the first row when the typed text changes, before the
  // server's answer is in; highlight it again when the results change, so
  // Enter after a search chooses the top result.
  useEffect(() => {
    setHighlighted(firstKey)
  }, [firstKey])

  return {
    keyword,
    setKeyword,
    highlighted,
    setHighlighted,
    list,
    items: list.data?.pages.flatMap((page) => page.data) ?? [],
  }
}

export type DestinationOptions = ReturnType<typeof useDestinationOptions>
