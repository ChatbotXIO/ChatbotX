// @vitest-environment jsdom

import { Dialog, DialogContent } from "@chatbotx.io/ui/components/ui/dialog"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { DisconnectIntegrationDialog } from "@/features/common/components/disconnect-integration-dialog"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const overlays = () =>
  document.body.querySelectorAll('[data-slot="dialog-overlay"]')

describe("a confirm opened over a drawer or editor", () => {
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

  const renderOver = (confirm: React.ReactNode) =>
    act(() => {
      root.render(
        <Dialog open>
          <DialogContent>{confirm}</DialogContent>
        </Dialog>,
      )
    })

  test("ConfirmDialog brings its own backdrop, so the dialog underneath is dimmed too", () => {
    renderOver(
      <ConfirmDialog
        confirmLabel="Go"
        onConfirm={vi.fn()}
        onOpenChange={vi.fn()}
        open
        title="Sure?"
      />,
    )

    // The one under it and the confirm's own.
    expect(overlays()).toHaveLength(2)
  })

  test("the disconnect confirm does too", () => {
    renderOver(
      <DisconnectIntegrationDialog
        featureLabel="Shop"
        isPending={false}
        onConfirm={vi.fn()}
        onOpenChange={vi.fn()}
        open
        showTrigger={false}
      />,
    )

    expect(overlays()).toHaveLength(2)
  })
})
