import type { useFormatter } from "next-intl"

/** "2 hours ago"; a clock a little behind the server never reads "in 1 minute". */
export const relativeToNow = (
  format: ReturnType<typeof useFormatter>,
  iso: string,
): string => {
  const at = Date.parse(iso)
  return format.relativeTime(new Date(at), new Date(Math.max(Date.now(), at)))
}
