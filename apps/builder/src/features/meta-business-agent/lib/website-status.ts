import type { WebsiteRow } from "./website-form"

type WebsiteStatus = WebsiteRow["status"]

/** The row's status line: its copy and tone (plan B, "Slow things say they are slow"). */
export const WEBSITE_STATUS_DISPLAY = {
  waitingToStart: {
    labelKey: "metaBusinessAgent.websites.status.waitingToStart",
    toneClass: "text-amber-700 dark:text-amber-400",
  },
  reading: {
    labelKey: "metaBusinessAgent.websites.status.reading",
    toneClass: "text-amber-700 dark:text-amber-400",
  },
  stillReading: {
    labelKey: "metaBusinessAgent.websites.status.stillReading",
    toneClass: "text-amber-700 dark:text-amber-400",
  },
  ready: {
    labelKey: "metaBusinessAgent.websites.status.ready",
    toneClass: "text-emerald-700 dark:text-emerald-400",
  },
  readyNoData: {
    labelKey: "metaBusinessAgent.websites.status.readyNoData",
    toneClass: "text-amber-700 dark:text-amber-400",
  },
  failed: {
    labelKey: "metaBusinessAgent.websites.status.failed",
    toneClass: "text-destructive",
  },
  unknown: {
    labelKey: "metaBusinessAgent.websites.status.unknown",
    toneClass: "text-muted-foreground",
  },
} as const satisfies Record<
  WebsiteStatus,
  { labelKey: string; toneClass: string }
>

/** Still being read at Meta: polled for a while, then "Check again" (a slow read can still finish). */
const BUSY_STATUSES: readonly WebsiteStatus[] = [
  "waitingToStart",
  "reading",
  "stillReading",
]

export const isWebsiteBusy = (status: WebsiteStatus): boolean =>
  BUSY_STATUSES.includes(status)
