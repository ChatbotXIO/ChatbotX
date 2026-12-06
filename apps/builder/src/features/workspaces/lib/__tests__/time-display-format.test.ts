// @vitest-environment node

import type { TimeDisplayFormat } from "@chatbotx.io/database/partials"
import type { DateTimeFormatOptions } from "next-intl"
import { describe, expect, test } from "vitest"
import { applyTimeDisplayFormat } from "../time-display-format"

const MIDNIGHT_12H = /^12:05\s/
const TWO_OH_FIVE = /^2:05\s/
const SECONDS_PM = /^2:05:09\sPM$/
const TWO_PM = /^2:05\sPM$/
const at = (hours: number, minutes = 5, seconds = 9) =>
  new Date(Date.UTC(2026, 11, 3, hours, minutes, seconds))

const render = (
  locale: string,
  format: TimeDisplayFormat,
  date: Date,
  options: DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" },
) =>
  new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    ...applyTimeDisplayFormat(options, format),
  }).format(date)

describe("applyTimeDisplayFormat", () => {
  describe.each(["en", "vi"])("locale %s", (locale) => {
    test.each([
      [0, "00:05"],
      [12, "12:05"],
      [23, "23:05"],
    ])("24-hour prints %i:05 as %s with no day period", (hours, expected) => {
      expect(render(locale, "24-hour", at(hours))).toBe(expected)
    })

    test("12-hour uses the localized day period without a leading zero", () => {
      const midnight = render(locale, "12-hour", at(0))
      const afternoon = render(locale, "12-hour", at(14))
      expect(midnight).toMatch(MIDNIGHT_12H)
      expect(afternoon).toMatch(TWO_OH_FIVE)
      expect(afternoon).not.toBe(render(locale, "12-hour", at(2)))
    })

    test("12-hour day period follows the viewer locale", () => {
      const marker = (hours: number) =>
        render(locale, "12-hour", at(hours)).replace(/[\d:\s]/g, "")
      expect(marker(14)).toBe(
        new Intl.DateTimeFormat(locale, {
          timeZone: "UTC",
          hour: "numeric",
          hourCycle: "h12",
        })
          .formatToParts(at(14))
          .find((part) => part.type === "dayPeriod")?.value,
      )
    })
  })

  test("seconds are kept in both formats", () => {
    const options = {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    } as const
    expect(render("en", "24-hour", at(14), options)).toBe("14:05:09")
    expect(render("en", "12-hour", at(14), options)).toMatch(SECONDS_PM)
  })

  test("keeps an explicit timeZone", () => {
    const applied = applyTimeDisplayFormat(
      { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Ho_Chi_Minh" },
      "24-hour",
    )
    expect(applied.timeZone).toBe("Asia/Ho_Chi_Minh")
    expect(new Intl.DateTimeFormat("en", applied).format(at(17, 30))).toBe(
      "00:30",
    )
  })

  test("ignores a caller's hour12 and hourCycle", () => {
    expect(
      render("en", "24-hour", at(14), {
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      }),
    ).toBe("14:05")
    expect(
      render("en", "12-hour", at(14), {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }),
    ).toMatch(TWO_PM)
    const applied = applyTimeDisplayFormat(
      { hour12: false, hourCycle: "h24" },
      "12-hour",
    )
    expect(applied).not.toHaveProperty("hour12")
    expect(applied.hourCycle).toBe("h12")
  })

  test("does not add an hour when the caller did not ask for one", () => {
    expect(
      applyTimeDisplayFormat({ dateStyle: "medium" }, "12-hour"),
    ).not.toHaveProperty("hour")
    expect(render("en", "12-hour", at(14), { year: "numeric" })).toBe("2026")
  })

  test("timeStyle only gets an hourCycle and does not throw", () => {
    const applied = applyTimeDisplayFormat({ timeStyle: "short" }, "12-hour")
    expect(applied).not.toHaveProperty("hour")
    expect(() =>
      render("en", "12-hour", at(14), { timeStyle: "short" }),
    ).not.toThrow()
    expect(render("en", "24-hour", at(14), { timeStyle: "short" })).toBe(
      "14:05",
    )
  })

  test("returns a new object and leaves the input untouched", () => {
    const input: DateTimeFormatOptions = { hour: "2-digit", hour12: true }
    const applied = applyTimeDisplayFormat(input, "24-hour")
    expect(applied).not.toBe(input)
    expect(input).toEqual({ hour: "2-digit", hour12: true })
  })
})
