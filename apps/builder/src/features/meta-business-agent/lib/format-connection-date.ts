/** A short local date (and time when asked) for a connection's certificate or last refresh. */
export const formatConnectionDate = (date: Date, withTime = false): string =>
  new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    ...(withTime ? { timeStyle: "short" } : {}),
  }).format(date)
