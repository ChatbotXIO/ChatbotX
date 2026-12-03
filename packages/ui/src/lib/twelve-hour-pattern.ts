/**
 * The 12-hour twin of a date-fns pattern that uses the 24-hour `HH` token:
 * `yyyy-MM-dd HH:mm` becomes `yyyy-MM-dd h:mm a`. A pattern without `HH` is
 * returned unchanged.
 */
export function toTwelveHourPattern(pattern: string) {
  return pattern.includes("HH") ? `${pattern.replace("HH", "h")} a` : pattern
}
