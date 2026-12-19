import { typingStepDefaultFn } from "@chatbotx.io/flow-config"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"

/** Echoes the key back so assertions never depend on the English copy. */
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}))

import TypingStepViewer from "@/features/flows/react-flow/steps/typing/viewer"

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

describe("TypingStepViewer", () => {
  let container: HTMLDivElement | undefined

  afterEach(() => {
    container?.remove()
    container = undefined
  })

  test("renders the translated label with the step seconds", () => {
    container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)

    act(() => {
      root.render(
        <TypingStepViewer data={typingStepDefaultFn({ seconds: 7 })} />,
      )
    })

    expect(container.textContent).toBe(
      'flows.viewer.typingForSeconds:{"seconds":7}',
    )
    act(() => root.unmount())
  })
})
