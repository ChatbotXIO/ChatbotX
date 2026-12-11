/**
 * Dates a page may post about, in three layers: the international days, the
 * days of the workspace's country (a list exists only for Vietnam), and the
 * shop's own dates. Fixed-date days are listed by month and day; the lunar ones
 * (Tết, Mid-Autumn) by year, from a static table: extend
 * {@link LUNAR_OCCASION_DATES} before its last year comes within a year.
 * Nothing here names a channel.
 */

export type Occasion = { date: string; id: string; name: string }

/**
 * A date the seller added. `year` is set for a date that happens once; a date
 * that `repeatsYearly` happens every year on its month and day (29 February
 * only in a leap year).
 */
export type OwnDate = {
  day: number
  id: string
  month: number
  name: string
  repeatsYearly: boolean
  year: number | null
}

/** Own dates a workspace may keep. */
export const MAX_OWN_DATES = 50

type FixedOccasion = {
  day: number
  id: string
  month: number
  name: string
  /** Kept when no list exists for the workspace's country. */
  international: boolean
}

const fixed = (
  month: number,
  day: number,
  id: string,
  name: string,
  international: boolean,
): FixedOccasion => ({ day, id, international, month, name })

const FIXED_OCCASIONS: readonly FixedOccasion[] = [
  fixed(1, 1, "new-year", "Tết Dương lịch", true),
  fixed(2, 14, "valentine", "Valentine", true),
  fixed(3, 8, "womens-day", "Quốc tế Phụ nữ 8/3", true),
  fixed(4, 30, "reunification-day", "Giải phóng miền Nam 30/4", false),
  fixed(5, 1, "labour-day", "Quốc tế Lao động 1/5", true),
  fixed(6, 1, "childrens-day", "Quốc tế Thiếu nhi 1/6", true),
  fixed(10, 20, "vn-womens-day", "Phụ nữ Việt Nam 20/10", false),
  fixed(11, 11, "singles-day", "Ngày độc thân 11/11", true),
  fixed(11, 20, "teachers-day", "Nhà giáo Việt Nam 20/11", false),
  fixed(12, 12, "double-twelve", "Sale 12/12", true),
  fixed(12, 24, "christmas", "Giáng sinh", true),
]

/**
 * Gregorian dates of the lunar days, by year, in the Vietnamese calendar (UTC+7),
 * which can differ by a day from the Chinese one (UTC+8: Tết 2030 is 2 Feb here, 3 Feb there).
 * Tết is the first day of the lunar new year; Mid-Autumn is the 15th of the 8th lunar month.
 */
const LUNAR_OCCASION_DATES: Record<number, { midAutumn: string; tet: string }> =
  {
    2026: { midAutumn: "2026-09-25", tet: "2026-02-17" },
    2027: { midAutumn: "2027-09-15", tet: "2027-02-06" },
    2028: { midAutumn: "2028-10-03", tet: "2028-01-26" },
    2029: { midAutumn: "2029-09-22", tet: "2029-02-13" },
    2030: { midAutumn: "2030-09-12", tet: "2030-02-02" },
    2031: { midAutumn: "2031-10-01", tet: "2031-01-23" },
  }

/** Countries with their own list: it holds the lunar and national days above. */
const COUNTRIES_WITH_OWN_LIST: readonly string[] = ["VN"]

/** The last year the lunar table covers; a test fails when it ends within 12 months. */
export const LUNAR_OCCASION_LAST_YEAR = Math.max(
  ...Object.keys(LUNAR_OCCASION_DATES).map(Number),
)

const THURSDAY = 4
const FOURTH = 4
const MS_PER_DAY = 86_400_000

const isoDate = (year: number, month: number, day: number): string =>
  new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10)

/** Whether `month`/`day` is a real calendar day in `year` (31 April and 29 February of a common year are not). */
export const isCalendarDay = (
  year: number,
  month: number,
  day: number,
): boolean =>
  new Date(Date.UTC(year, month - 1, day)).getUTCMonth() === month - 1

/** The calendar day (`YYYY-MM-DD`) an instant falls on in a time zone. */
const localIsoDate = (instant: Date, timezone: string): string =>
  new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: timezone,
    year: "numeric",
  }).format(instant)

/** The day after the fourth Thursday of November. */
const blackFriday = (year: number): string => {
  const firstDay = new Date(Date.UTC(year, 10, 1)).getUTCDay()
  const firstThursday = 1 + ((THURSDAY - firstDay + 7) % 7)
  return isoDate(year, 11, firstThursday + (FOURTH - 1) * 7 + 1)
}

const occasionsOfYear = (
  year: number,
  ownList: boolean,
  ownDates: readonly OwnDate[],
): Occasion[] => {
  const lunar = LUNAR_OCCASION_DATES[year]
  return [
    ...FIXED_OCCASIONS.filter((o) => ownList || o.international).map((o) => ({
      date: isoDate(year, o.month, o.day),
      id: `${o.id}-${year}`,
      name: o.name,
    })),
    {
      date: blackFriday(year),
      id: `black-friday-${year}`,
      name: "Black Friday",
    },
    ...(ownList && lunar
      ? [
          { date: lunar.tet, id: `tet-${year}`, name: "Tết Nguyên đán" },
          {
            date: lunar.midAutumn,
            id: `mid-autumn-${year}`,
            name: "Tết Trung thu",
          },
        ]
      : []),
    ...ownDates
      .filter(
        (o) =>
          (o.repeatsYearly || o.year === year) &&
          isCalendarDay(year, o.month, o.day),
      )
      .map((o) => ({
        date: isoDate(year, o.month, o.day),
        id: `own-${o.id}-${year}`,
        name: o.name,
      })),
  ]
}

/**
 * The days a page may post about in `[from, from + days]` (calendar days in
 * `timezone`, both ends included), earliest first. `from` falls on its day in
 * the zone, so 00:30 local time is never the day before. `country` is the
 * workspace's target country; with no list for it only the international days
 * and the shop's own dates are returned.
 */
export const upcomingOccasions = (props: {
  country: string | null
  days: number
  from: Date
  ownDates: readonly OwnDate[]
  timezone: string
}): Occasion[] => {
  const start = localIsoDate(props.from, props.timezone)
  const end = new Date(Date.parse(start) + props.days * MS_PER_DAY)
    .toISOString()
    .slice(0, 10)
  const ownList =
    props.country !== null &&
    COUNTRIES_WITH_OWN_LIST.includes(props.country.toUpperCase())
  const years = [
    ...new Set([Number(start.slice(0, 4)), Number(end.slice(0, 4))]),
  ]
  return years
    .flatMap((year) => occasionsOfYear(year, ownList, props.ownDates))
    .filter((o) => o.date >= start && o.date <= end)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
}
