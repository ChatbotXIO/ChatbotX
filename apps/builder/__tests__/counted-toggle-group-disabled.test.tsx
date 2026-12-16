// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { CountedToggleGroup } from "../src/features/social-posts/components/counted-toggle-group"

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

test("a disabled toggle group ignores a click on another segment", () => {
  const onChange = vi.fn()
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <CountedToggleGroup<"a" | "b">
          disabled
          label="Cover"
          onChange={onChange}
          options={[
            { count: undefined, label: "A", value: "a" },
            { count: undefined, label: "B", value: "b" },
          ]}
          value="a"
        />
      </NextIntlClientProvider>,
    )
  })
  const buttons = Array.from(container.querySelectorAll("button"))
  expect(buttons.every((button) => button.disabled)).toBe(true)
  act(() => {
    buttons[1]?.click()
  })
  expect(onChange).not.toHaveBeenCalled()
  act(() => root.unmount())
})
