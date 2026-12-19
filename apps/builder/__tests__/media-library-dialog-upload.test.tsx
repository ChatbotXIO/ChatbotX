// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const h = vi.hoisted(() => ({
  createFile: vi.fn(),
  toastError: vi.fn(),
  upload: null as null | ((file: File) => Promise<void>),
}))

vi.mock("sonner", () => ({
  toast: { error: h.toastError, success: vi.fn() },
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({
    execute: vi.fn(),
    executeAsync: h.createFile,
    isPending: false,
  }),
}))
vi.mock("@chatbotx.io/ui/components/uploader/direct-upload-button", () => ({
  DirectUploadButton: ({
    onUploadSuccess,
  }: {
    onUploadSuccess: (
      path: string,
      file: File,
      publicUrl: string,
    ) => Promise<void>
  }) => {
    h.upload = (file) => onUploadSuccess("public/x", file, "https://x/y")
    return null
  },
}))
vi.mock("@/features/media-library/actions/create-file.action", () => ({
  createMediaLibraryFileAction: { bind: () => "action" },
}))
vi.mock("@/features/media-library/actions/create-folder.action", () => ({
  createMediaLibraryFolderAction: { bind: () => "action" },
}))
vi.mock("@/features/media-library/actions/delete-file.action", () => ({
  deleteMediaLibraryFileAction: { bind: () => "action" },
}))
vi.mock("@/features/media-library/actions/delete-folder.action", () => ({
  deleteMediaLibraryFolderAction: { bind: () => "action" },
}))
vi.mock("@/features/media-library/actions/move-files.action", () => ({
  moveMediaLibraryFilesAction: { bind: () => "action" },
}))
vi.mock("@/features/media-library/actions/record-access.action", () => ({
  recordMediaLibraryFileAccessAction: { bind: () => "action" },
}))
vi.mock("@/features/media-library/actions/rename-folder.action", () => ({
  renameMediaLibraryFolderAction: { bind: () => "action" },
}))
vi.mock("@/features/media-library/actions/toggle-favourite.action", () => ({
  toggleMediaLibraryFavouriteAction: { bind: () => "action" },
}))

const { MediaLibraryDialog } = await import(
  "../src/features/media-library/components/media-library-dialog"
)

describe("Media Library dialog upload refusals", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    h.toastError.mockClear()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test.each([
    ["tooLarge", "The file is over the 50 MB limit."],
    ["empty", "The file is empty."],
    ["notUploaded", "The file did not finish uploading. Try again."],
  ])("a %s refusal tells the member in words, not a translation key", async (reason, sentence) => {
    h.createFile.mockResolvedValue({
      data: { mediaLibraryFileInvalid: { reason } },
    })
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <MediaLibraryDialog
            files={[]}
            folders={[]}
            onOpenChange={vi.fn()}
            open
            workspaceId="1"
          />
        </NextIntlClientProvider>,
      )
    })

    await act(async () => {
      await h.upload?.(new File(["x"], "big.pdf"))
    })

    expect(h.toastError).toHaveBeenCalledTimes(1)
    const [, options] = h.toastError.mock.calls[0] ?? []
    expect(options).toEqual({ description: sentence })
    expect(String(options.description)).not.toContain("fileInvalid")
  })
})
