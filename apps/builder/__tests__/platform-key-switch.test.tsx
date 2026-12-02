import { NextIntlClientProvider } from "next-intl"
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

// The test DOM has no PointerEvent, which Base UI's Switch constructs on click.
if (!("PointerEvent" in window)) {
  Object.defineProperty(window, "PointerEvent", { value: MouseEvent })
}

const { PlatformKeySwitch } = await import(
  "../src/features/integration-ai/components/platform-key-switch"
)

const t = messages.integrations.platformSource

function Harness({ onChange }: { onChange: (checked: boolean) => void }) {
  const [checked, setChecked] = useState(false)
  return (
    <PlatformKeySwitch
      checked={checked}
      onCheckedChange={(next) => {
        setChecked(next)
        onChange(next)
      }}
    />
  )
}

describe("PlatformKeySwitch", () => {
  let container: HTMLDivElement
  let root: Root
  const onChange = vi.fn()

  const toggle = () =>
    document.querySelector<HTMLElement>('[data-slot="switch"]') as HTMLElement
  const dialogButton = (text: string) =>
    Array.from(document.querySelectorAll("button")).find(
      (element) => element.textContent?.trim() === text,
    ) as HTMLButtonElement | undefined

  beforeEach(() => {
    vi.clearAllMocks()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <Harness onChange={onChange} />
        </NextIntlClientProvider>,
      )
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ""
  })

  test("turning it on asks first and stays off until confirmed", async () => {
    expect(toggle().getAttribute("aria-checked")).toBe("false")
    await act(() => {
      toggle().click()
    })
    expect(document.body.textContent).toContain(t.confirmTitle)
    expect(onChange).not.toHaveBeenCalled()
    expect(toggle().getAttribute("aria-checked")).toBe("false")

    await act(() => {
      dialogButton(t.confirmAction)?.click()
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(true)
    expect(toggle().getAttribute("aria-checked")).toBe("true")
    expect(document.body.textContent).not.toContain(t.confirmTitle)
  })

  test("cancelling the question keeps it off", async () => {
    await act(() => {
      toggle().click()
    })
    await act(() => {
      dialogButton(t.confirmCancel)?.click()
    })
    expect(onChange).not.toHaveBeenCalled()
    expect(toggle().getAttribute("aria-checked")).toBe("false")
    expect(document.body.textContent).not.toContain(t.confirmTitle)
  })

  test("turning it off needs no question", async () => {
    await act(() => {
      toggle().click()
    })
    await act(() => {
      dialogButton(t.confirmAction)?.click()
    })
    onChange.mockClear()

    await act(() => {
      toggle().click()
    })
    expect(document.body.textContent).not.toContain(t.confirmTitle)
    expect(onChange).toHaveBeenCalledWith(false)
    expect(toggle().getAttribute("aria-checked")).toBe("false")
  })
})
