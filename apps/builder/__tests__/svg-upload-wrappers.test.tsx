// @vitest-environment jsdom

import type { DirectUploadButtonProps } from "@chatbotx.io/ui/components/uploader/direct-upload-button"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { FormProvider, useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AvatarUploadField } from "@/components/avatar-upload-field"
import { DirectUploadOrInsertLink } from "@/components/direct-upload"
import { messagesByLocale } from "@/i18n/messages"
import { SvgConversionError, svgToPng } from "@/lib/upload/svg-to-png"

const mocks = vi.hoisted(() => ({
  buttons: [] as DirectUploadButtonProps[],
  toastError: vi.fn(),
}))

vi.mock("@chatbotx.io/ui/components/uploader/direct-upload-button", () => ({
  DirectUploadButton: (props: DirectUploadButtonProps) => {
    mocks.buttons.push(props)
    return null
  },
}))

vi.mock("sonner", () => ({
  toast: { error: mocks.toastError },
}))

vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "1" }))
vi.mock("@/components/tiptap/use-prompt-variable-options", () => ({
  usePromptVariableOptions: () => [],
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: () => null,
}))

const messages = messagesByLocale.en
const translated = (messages.errors as Record<string, string>)
  .svgConversionFailed
const chosen = new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" })

const FormHarness = ({ children }: { children: React.ReactNode }) => {
  const form = useForm({
    defaultValues: { image: { mode: "file", url: "" } },
  })
  return <FormProvider {...form}>{children}</FormProvider>
}

describe("upload wrappers that convert SVG files", () => {
  let container: HTMLDivElement
  let root: Root

  const render = (node: React.ReactNode) => {
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          {node}
        </NextIntlClientProvider>,
      )
    })
  }

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    mocks.buttons.length = 0
    container = document.createElement("div")
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    vi.clearAllMocks()
  })

  describe("AvatarUploadField", () => {
    const renderAvatar = () =>
      render(
        <AvatarUploadField
          alt="Avatar"
          fallbackText="A"
          onUploaded={vi.fn()}
          previewUrl={undefined}
          shape="circle"
          uploadLabel="Upload"
          uploadPath="avatar/1"
        />,
      )

    test("converts SVG files before uploading", () => {
      renderAvatar()

      expect(mocks.buttons.at(-1)?.prepareFile).toBe(svgToPng)
    })

    test("shows the translated message when the conversion fails", () => {
      renderAvatar()

      mocks.buttons
        .at(-1)
        ?.onUploadError?.(new SvgConversionError("internal detail"), chosen)

      expect(translated).not.toBe("errors.svgConversionFailed")
      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(translated)
    })

    test("still shows the message of any other error", () => {
      renderAvatar()

      mocks.buttons.at(-1)?.onUploadError?.(new Error("Upload failed"), chosen)

      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith("Upload failed")
    })
  })

  describe("DirectUploadOrInsertLink", () => {
    const renderField = (fileType: "image" | "video") =>
      render(
        <FormHarness>
          <DirectUploadOrInsertLink
            fileType={fileType}
            parentName="image"
            uploadPath="public/space/1/images"
          />
        </FormHarness>,
      )

    test("converts SVG files and offers files without a type, for images", () => {
      renderField("image")

      expect(mocks.buttons).not.toHaveLength(0)
      for (const button of mocks.buttons) {
        expect(button.accept).toBe("image/*,.svg")
        expect(button.prepareFile).toBe(svgToPng)
      }
    })

    test("leaves other kinds of file alone", () => {
      renderField("video")

      expect(mocks.buttons).not.toHaveLength(0)
      for (const button of mocks.buttons) {
        expect(button.accept).toBe("video/*")
        expect(button.prepareFile).toBeUndefined()
      }
    })

    test("shows the translated message when the conversion fails, on both buttons", () => {
      renderField("image")

      for (const button of mocks.buttons) {
        mocks.toastError.mockClear()
        button.onUploadError?.(
          new SvgConversionError("internal detail"),
          chosen,
        )
        expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(translated)
      }
    })

    test("keeps the existing message for any other error", () => {
      renderField("image")

      for (const button of mocks.buttons) {
        mocks.toastError.mockClear()
        button.onUploadError?.(
          new Error("Upload failed with status: 403"),
          chosen,
        )
        expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
          "Failed to upload logo.svg",
          { description: "Upload failed with status: 403" },
        )
      }
    })
  })
})
