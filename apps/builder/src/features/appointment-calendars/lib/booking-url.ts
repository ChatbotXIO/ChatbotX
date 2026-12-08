import { buildShortLinkUrl } from "@/lib/short-link"

/**
 * The short personal booking link (`shortUrl`, "Copy short link"):
 * `<short origin>/ap/{{appointment_code:<id>}}`. Filled with a short code per
 * contact when a flow sends it; opening it redirects to the full link with a
 * freshly signed booking token.
 */
export const buildCalendarShortUrl = (calendarId: string): string =>
  buildShortLinkUrl("appointment", calendarId)

/**
 * The full personal booking link (`fullUrl`, "Copy full link"):
 * `<app>/booking/picker?token={{appointment_token:<id>}}`, the token signed
 * per contact at send time. Needed where the token must end the URL (a
 * Messenger template URL button).
 */
export const buildCalendarFullUrl = (appUrl: string, calendarId: string) =>
  `${new URL("/booking/picker", appUrl).toString()}?token={{appointment_token:${calendarId}}}`
