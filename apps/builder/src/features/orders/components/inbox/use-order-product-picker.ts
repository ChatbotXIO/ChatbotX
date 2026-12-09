"use client"

import { useDebouncedCallback } from "@chatbotx.io/ui/hooks/use-debounced-callback"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { orpc } from "@/lib/orpc/query"

const SEARCH_DEBOUNCE_MS = 300
const PAGE_SIZE = 20

/** The workspace's products matching what the member types, while the picker is open. */
export function useOrderProductSearch({
  workspaceId,
  open,
}: {
  workspaceId: string
  open: boolean
}) {
  const [keyword, setKeyword] = useState("")
  const [debouncedKeyword, setDebouncedKeyword] = useState("")
  const applyKeyword = useDebouncedCallback(
    (next: string) => setDebouncedKeyword(next),
    SEARCH_DEBOUNCE_MS,
  )
  const search = useQuery(
    orpc.productsAPI.listProductsAuthorizedAPI.queryOptions({
      input: {
        workspaceId,
        name: debouncedKeyword.trim() || undefined,
        page: 1,
        perPage: PAGE_SIZE,
      },
      enabled: open,
      placeholderData: keepPreviousData,
      refetchOnWindowFocus: false,
    }),
  )
  return {
    keyword,
    setKeyword: (next: string) => {
      setKeyword(next)
      applyKeyword(next)
    },
    search,
  }
}
