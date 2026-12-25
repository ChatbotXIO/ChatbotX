"use client"

import { usePathname, useSearchParams } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import {
  type ContactFilterCriteria,
  contactFilterCriteriaSchema,
} from "../schema"

export const EMPTY_CONTACT_FILTER: ContactFilterCriteria = {
  operator: "and",
  conditions: [],
}

const parseContactFilterQueryParam = (
  value: string | null,
): ContactFilterCriteria | null => {
  if (!value) {
    return null
  }

  try {
    const parsed = contactFilterCriteriaSchema.safeParse(JSON.parse(value))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

const cleanContactFilterUrl = (
  pathname: string,
  searchParams: URLSearchParams,
) => {
  const params = new URLSearchParams(searchParams)
  params.delete("contactFilter")
  const query = params.toString()
  return query ? `${pathname}?${query}` : pathname
}

/** A `?contactFilter=` param that is present but cannot be read as a filter. */
const isInvalidContactFilterQueryParam = (value: string | null): boolean =>
  Boolean(value) && parseContactFilterQueryParam(value) === null

/**
 * Local contact-filter state, seeded once from a `?contactFilter=` deep link
 * (read during the first render so the first list request is already
 * filtered). The param is then stripped from the URL; afterwards the filter
 * lives only in component state.
 *
 * A link whose filter cannot be read (e.g. a malformed clicked-ad selector) is
 * never dropped silently, which would list every contact: it is kept as
 * `invalidQueryFilter`, which matches nobody (as the server treats a malformed
 * selector) until the user removes it.
 */
export function useContactFilterQueryState() {
  const consumedQueryFilterRef = useRef<string | null>(null)
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const searchParamsKey = searchParams.toString()
  const [filter, setFilter] = useState<ContactFilterCriteria>(
    () =>
      parseContactFilterQueryParam(searchParams.get("contactFilter")) ??
      EMPTY_CONTACT_FILTER,
  )
  const [invalidQueryFilter, setInvalidQueryFilter] = useState<boolean>(() =>
    isInvalidContactFilterQueryParam(searchParams.get("contactFilter")),
  )

  useEffect(() => {
    const params = new URLSearchParams(searchParamsKey)
    const queryFilterValue = params.get("contactFilter")
    if (
      !queryFilterValue ||
      consumedQueryFilterRef.current === queryFilterValue
    ) {
      return
    }

    consumedQueryFilterRef.current = queryFilterValue
    const queryFilter = parseContactFilterQueryParam(queryFilterValue)
    setInvalidQueryFilter(queryFilter === null)
    setFilter(queryFilter ?? EMPTY_CONTACT_FILTER)
    window.history.replaceState(
      window.history.state,
      "",
      `${cleanContactFilterUrl(pathname, params)}${window.location.hash}`,
    )
  }, [pathname, searchParamsKey])

  return {
    filter,
    setFilter,
    invalidQueryFilter,
    removeInvalidQueryFilter: () => setInvalidQueryFilter(false),
    isActive: filter.conditions.length > 0 || invalidQueryFilter,
  }
}
