interface AdAccountItem {
  label: string
  value: string
}

/** Select items of ad accounts. Meta allows several accounts of one name: those also show their id. */
export function adAccountItems(
  accounts: readonly { id: string; name?: string | null }[],
): AdAccountItem[] {
  const nameCounts = new Map<string, number>()
  for (const { name } of accounts) {
    if (name) {
      nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
    }
  }
  return accounts.map(({ id, name }) => {
    if (!name) {
      return { value: id, label: id }
    }
    const isShared = (nameCounts.get(name) ?? 0) > 1
    return { value: id, label: isShared ? `${name} (${id})` : name }
  })
}
