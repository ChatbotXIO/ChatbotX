import type { Editor } from "@tiptap/react"
import { act } from "react"
import { expect, vi } from "vitest"

/** Lets tiptap's async editor creation and ProseMirror's mutation observer settle. */
export const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })

/**
 * Types into a ProseMirror `contenteditable` by mutating its DOM, which is the
 * path ProseMirror reads real input through (jsdom has no `beforeinput`).
 */
export const typeInto = async (editable: HTMLElement, text: string) => {
  const paragraph = editable.querySelector("p")
  if (!paragraph) {
    throw new Error("editor paragraph not found")
  }
  await act(async () => {
    paragraph.textContent = text
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
}

/**
 * `useEditor` destroys its editor on a timer after unmount. A file that ends
 * first runs `editor.destroy()` with jsdom's `window` already gone, which fails
 * the run, so teardown waits for the editors on the page to be destroyed.
 */
export const unmountEditors = async (unmount: () => void) => {
  const editors = Array.from(
    document.querySelectorAll<HTMLElement & { editor?: Editor }>(".tiptap"),
    (dom) => dom.editor,
  )
  unmount()
  await vi.waitFor(() =>
    expect(editors.every((editor) => editor?.isDestroyed)).toBe(true),
  )
}
