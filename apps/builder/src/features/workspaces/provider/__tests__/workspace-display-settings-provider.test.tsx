// @vitest-environment jsdom

import type { TimeDisplayFormat } from "@chatbotx.io/database/partials"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test } from "vitest"
import {
  useTimeDisplayFormat,
  WorkspaceDisplaySettingsProvider,
} from "../workspace-display-settings-provider"

const EN_AFTERNOON = /^2:05\sPM$/
const EN_AFTERNOON_SECONDS = /^2:05:09\sPM$/
const DATED_EN_AFTERNOON = /^2026\/12\/03 2:05\sPM$/
const DATED_EN_AFTERNOON_SECONDS = /^2026\/12\/03 2:05:09\sPM$/
const VI_AFTERNOON = /^2:05\sCH$/
const JA_AFTERNOON = /^午後2:05$/
const DATE = new Date(2026, 11, 3, 14, 5, 9)
// 14:05:09 in Ho Chi Minh, whatever zone the test host runs in.
const INSTANT = new Date(Date.UTC(2026, 11, 3, 7, 5, 9))
const VN_ZONE = "Asia/Ho_Chi_Minh"
// 23:30 UTC on the 22nd is already the 23rd in Tokyo.
const LATE_INSTANT = new Date(Date.UTC(2026, 6, 22, 23, 30, 0))
const TOKYO_ZONE = "Asia/Tokyo"
const TOKYO_MORNING = /^2026-07-23 8:30\sAM$/
const VI_AFTERNOON_SECONDS = /^2:05:09\sCH$/

const Probe = () => {
  const { timeDisplayFormat, formatDateTime, formatClock, datePickerProps } =
    useTimeDisplayFormat()
  return (
    <pre>
      {JSON.stringify({
        timeDisplayFormat,
        intl: formatDateTime(DATE, { hour: "2-digit", minute: "2-digit" }),
        clock: formatClock(DATE),
        clockSeconds: formatClock(DATE, { withSeconds: true }),
        datedClock: formatClock(DATE, { datePattern: "yyyy/MM/dd" }),
        datedClockSeconds: formatClock(DATE, {
          datePattern: "yyyy/MM/dd",
          withSeconds: true,
        }),
        zonedClockSeconds: formatClock(INSTANT, {
          withSeconds: true,
          timeZone: VN_ZONE,
        }),
        zonedDatedClock: formatClock(LATE_INSTANT, {
          datePattern: "yyyy-MM-dd",
          timeZone: TOKYO_ZONE,
        }),
        datePickerProps,
      })}
    </pre>
  )
}

const read = (locale: string, format: TimeDisplayFormat | null) => {
  const probe = (
    <NextIntlClientProvider locale={locale} messages={{}}>
      <Probe />
    </NextIntlClientProvider>
  )
  const html = renderToStaticMarkup(
    format ? (
      <WorkspaceDisplaySettingsProvider timeDisplayFormat={format}>
        {probe}
      </WorkspaceDisplaySettingsProvider>
    ) : (
      probe
    ),
  )
  const json = html.replace(/^<pre>|<\/pre>$/g, "").replaceAll("&quot;", '"')
  return JSON.parse(json) as {
    timeDisplayFormat: TimeDisplayFormat
    intl: string
    clock: string
    clockSeconds: string
    datedClock: string
    datedClockSeconds: string
    zonedClockSeconds: string
    zonedDatedClock: string
    datePickerProps: { hourCycle: number }
  }
}

describe("WorkspaceDisplaySettingsProvider", () => {
  test("24-hour formatClock keeps the date-fns layout", () => {
    expect(read("en", "24-hour")).toMatchObject({
      timeDisplayFormat: "24-hour",
      intl: "14:05",
      clock: "14:05",
      clockSeconds: "14:05:09",
      datedClock: "2026/12/03 14:05",
      datedClockSeconds: "2026/12/03 14:05:09",
    })
  })

  test("12-hour formatClock uses Intl with a single space after the date", () => {
    const result = read("en", "12-hour")
    expect(result.timeDisplayFormat).toBe("12-hour")
    expect(result.clock).toMatch(EN_AFTERNOON)
    expect(result.clockSeconds).toMatch(EN_AFTERNOON_SECONDS)
    expect(result.datedClock).toMatch(DATED_EN_AFTERNOON)
    expect(result.datedClockSeconds).toMatch(DATED_EN_AFTERNOON_SECONDS)
    expect(result.intl).toMatch(EN_AFTERNOON)
  })

  test("a new prop switches the mounted output", () => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement("div")
    const root = createRoot(container)
    const mount = (format: TimeDisplayFormat) =>
      act(() =>
        root.render(
          <NextIntlClientProvider locale="en" messages={{}}>
            <WorkspaceDisplaySettingsProvider timeDisplayFormat={format}>
              <Probe />
            </WorkspaceDisplaySettingsProvider>
          </NextIntlClientProvider>,
        ),
      )
    const clock = () =>
      (JSON.parse(container.textContent ?? "{}") as { clock: string }).clock

    mount("24-hour")
    expect(clock()).toBe("14:05")
    mount("12-hour")
    expect(clock()).toMatch(EN_AFTERNOON)
    act(() => root.unmount())
  })

  test("defaults to 24-hour outside the provider", () => {
    expect(read("en", null)).toMatchObject({
      timeDisplayFormat: "24-hour",
      intl: "14:05",
      clock: "14:05",
    })
  })

  test("24-hour formatClock is locale-invariant (da keeps the colon)", () => {
    expect(read("da", "24-hour").clock).toBe("14:05")
  })

  test("12-hour formatClock uses the viewer's localized day period", () => {
    expect(read("vi", "12-hour").clock).toMatch(VI_AFTERNOON)
    expect(read("ja", "12-hour").clock).toMatch(JA_AFTERNOON)
    expect(read("vi", "12-hour").intl).toMatch(VI_AFTERNOON)
  })

  test("datePickerProps follows the format", () => {
    expect(read("en", "24-hour").datePickerProps.hourCycle).toBe(24)
    expect(read("en", "12-hour").datePickerProps.hourCycle).toBe(12)
  })

  test("formatClock formats in the given timeZone for both formats", () => {
    expect(read("en", "24-hour").zonedClockSeconds).toBe("14:05:09")
    expect(read("en", "12-hour").zonedClockSeconds).toMatch(
      EN_AFTERNOON_SECONDS,
    )
    expect(read("vi", "12-hour").zonedClockSeconds).toMatch(
      VI_AFTERNOON_SECONDS,
    )
  })

  test("formatClock puts the date and the time in the same given timeZone", () => {
    expect(read("en", "24-hour").zonedDatedClock).toBe("2026-07-23 08:30")
    expect(read("en", "12-hour").zonedDatedClock).toMatch(TOKYO_MORNING)
  })
})
