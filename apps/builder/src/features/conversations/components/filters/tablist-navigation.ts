const STEP_KEYS = {
  horizontal: { ArrowRight: 1, ArrowLeft: -1 },
  vertical: { ArrowDown: 1, ArrowUp: -1 },
} as const

/**
 * The tab a key moves to in a tablist, wrapping at both ends (arrows along the
 * list's axis, Home and End), or `undefined` for any other key.
 */
export const tabAfterKey = <T>(
  key: string,
  tabs: readonly T[],
  current: T,
  orientation: keyof typeof STEP_KEYS,
): T | undefined => {
  const index = tabs.indexOf(current)
  const step =
    (STEP_KEYS[orientation] as Record<string, number>)[key] ??
    { Home: -index, End: tabs.length - 1 - index }[key]
  return step === undefined
    ? undefined
    : tabs[(index + step + tabs.length) % tabs.length]
}
