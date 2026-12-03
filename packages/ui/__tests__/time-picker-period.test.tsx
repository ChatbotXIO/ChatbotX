import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { TimePicker } from "../src/components/ui/date-picker"

describe("TimePicker 12-hour period", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (date: Date, onChange: (date?: Date) => void) =>
    act(() => {
      root.render(
        <TimePicker
          date={date}
          granularity="minute"
          hourCycle={12}
          onChange={onChange}
        />,
      )
    })

  const pressArrowUpOnHour = () =>
    act(() => {
      container
        .querySelector<HTMLInputElement>("input#datetime-picker-hour-input")
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
        )
    })

  test("editing the hour after the date moves across noon stays in the new half", async () => {
    const onChange = vi.fn()
    await render(new Date(2026, 4, 20, 9, 30), onChange)
    await render(new Date(2026, 4, 20, 15, 30), onChange)

    await pressArrowUpOnHour()

    expect(onChange.mock.calls[0]?.[0]?.getHours()).toBe(16)
  })

  test("the period select follows the date", async () => {
    await render(new Date(2026, 4, 20, 9, 30), vi.fn())
    await render(new Date(2026, 4, 20, 15, 30), vi.fn())

    expect(
      container.querySelector('[data-slot="select-trigger"]')?.textContent,
    ).toContain("PM")
  })
})
