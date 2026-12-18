// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  type ComposerRecovery,
  type DraftAttachment,
  LOCAL_ATTACHMENT_STATUSES,
} from "../../lib/composer-draft"
import { ComposerRecoveryNotice } from "../composer-recovery-notice"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/components/confirm-dialog", () => ({
  ConfirmDialog: () => null,
}))

const local = (
  id: string,
  name: string,
  mimeType: string,
): DraftAttachment => ({
  kind: "local",
  id,
  file: new File(["x"], name, { type: mimeType }),
  name,
  mimeType,
  size: 1,
  status: LOCAL_ATTACHMENT_STATUSES.uploaded,
  percent: 100,
  uploadId: "up-1",
  failure: null,
})

const recoveryOf = (attachments: DraftAttachment[]): ComposerRecovery => ({
  text: "hello",
  attachments,
  target: {} as any,
})

describe("ComposerRecoveryNotice attachments", () => {
  let container: HTMLDivElement
  let root: Root
  const revoke = vi.fn()

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    URL.createObjectURL = vi.fn((file: Blob) => `blob:${(file as File).name}`)
    URL.revokeObjectURL = revoke
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    revoke.mockClear()
  })

  const render = (attachments: DraftAttachment[]) =>
    act(() => {
      root.render(
        <ComposerRecoveryNotice
          onDiscard={vi.fn()}
          onSendAgain={vi.fn()}
          recovery={recoveryOf(attachments)}
        />,
      )
    })
  const tiles = () =>
    container.querySelectorAll('[data-testid="composer-recovery-attachment"]')

  test("shows each image with its name", () => {
    render([
      local("a", "one.png", "image/png"),
      {
        kind: "library",
        id: "m1",
        url: "https://cdn.test/two.jpg",
        name: "two.jpg",
        mimeType: "image/jpeg",
        size: 1,
      },
    ])
    expect(tiles()).toHaveLength(2)
    const imgs = Array.from(container.querySelectorAll("img"))
    expect(imgs.map((img) => img.alt)).toEqual(["one.png", "two.jpg"])
    expect(imgs[1]?.src).toBe("https://cdn.test/two.jpg")
    expect(imgs[0]?.src).toBe("blob:one.png")
  })

  test("shows the name of a non-image file", () => {
    render([local("p", "invoice.pdf", "application/pdf")])
    expect(tiles()).toHaveLength(1)
    expect(container.querySelector("img")).toBeNull()
    expect(tiles()[0]?.textContent).toContain("invoice.pdf")
  })

  test("shows no row without files and revokes previews on unmount", () => {
    render([])
    expect(tiles()).toHaveLength(0)
    render([local("a", "one.png", "image/png")])
    act(() => root.unmount())
    expect(revoke).toHaveBeenCalledWith("blob:one.png")
    root = createRoot(container)
  })
})
