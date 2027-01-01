import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { FileUpload } from "../src/components/ui/file-upload"

describe("FileUpload accept", () => {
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

  const choose = (file: File) => {
    const onFileAccept = vi.fn()
    const onFileReject = vi.fn()
    act(() =>
      root.render(
        <FileUpload
          accept="image/*,.svg"
          onFileAccept={onFileAccept}
          onFileReject={onFileReject}
        />,
      ),
    )
    const input = container.querySelector<HTMLInputElement>("input[type=file]")
    Object.defineProperty(input, "files", { value: [file] })
    act(() => {
      input?.dispatchEvent(new Event("change", { bubbles: true }))
    })
    return { onFileAccept, onFileReject }
  }

  test.each([
    "logo.svg",
    "Logo.SVG",
  ])("takes %s without a type by its extension", (name) => {
    const { onFileAccept, onFileReject } = choose(new File(["<svg/>"], name))

    expect(onFileAccept).toHaveBeenCalledTimes(1)
    expect(onFileReject).not.toHaveBeenCalled()
  })

  test("refuses a file with another extension and no type", () => {
    const { onFileReject } = choose(new File(["x"], "notes.txt"))

    expect(onFileReject).toHaveBeenCalledTimes(1)
  })
})
