// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { OptionSelect } from "@/features/pipelines/components/shared/option-select"

const options = [
  { value: "USD", label: "US Dollar (USD)" },
  { value: "VND", label: "Vietnamese Dong (VND)" },
]

describe("OptionSelect", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (props: Partial<Parameters<typeof OptionSelect>[0]>) => {
    act(() => {
      root.render(
        <OptionSelect
          onValueChange={() => undefined}
          options={options}
          value=""
          {...props}
        />,
      )
    })
  }

  test("the empty choice shows its label through a custom renderer, never its internal sentinel", () => {
    render({ emptyLabel: "Default", renderValue: (code) => code })

    expect(container.textContent).toBe("Default")
  })

  test("without an empty choice nothing chosen shows the placeholder", () => {
    render({ placeholder: "Choose currency" })

    expect(container.textContent).toContain("Choose currency")
  })

  test("a chosen value shows through the custom renderer", () => {
    render({ value: "VND", renderValue: (code) => code })

    expect(container.textContent).toBe("VND")
  })
})
