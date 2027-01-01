import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { FileUploadProps } from "../src/components/ui/file-upload"
import { DirectUploadButton } from "../src/components/uploader/direct-upload-button"

const mocks = vi.hoisted(() => ({
  fileUploadProps: { current: undefined as FileUploadProps | undefined },
}))

// The list of files is owned by `FileUpload`; its `onUpload` is what the button
// implements, so that is the boundary these tests drive.
vi.mock("../src/components/ui/file-upload", () => ({
  FileUpload: (props: FileUploadProps) => {
    mocks.fileUploadProps.current = props
    return <div>{props.children}</div>
  },
  FileUploadDropzone: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  FileUploadTrigger: ({ render }: { render: React.ReactElement }) => render,
}))

vi.mock("sonner", () => ({ toast: { error: vi.fn(), message: vi.fn() } }))

class FakeXhr {
  static instances: FakeXhr[] = []
  static status = 200
  readonly headers: Record<string, string> = {}
  readonly listeners: Record<string, () => void> = {}
  progressListener: ((event: ProgressEvent) => void) | undefined
  status = FakeXhr.status
  readonly upload = {
    addEventListener: (
      _name: string,
      listener: FakeXhr["progressListener"],
    ) => {
      this.progressListener = listener
    },
  }
  readonly open = vi.fn()
  readonly setRequestHeader = vi.fn((name: string, value: string) => {
    this.headers[name] = value
  })
  readonly send = vi.fn(() => {
    queueMicrotask(() => {
      this.progressListener?.({
        lengthComputable: true,
        loaded: 50,
        total: 100,
      } as ProgressEvent)
      this.listeners.load?.()
    })
  })

  constructor() {
    FakeXhr.instances.push(this)
  }

  addEventListener(name: string, listener: () => void) {
    this.listeners[name] = listener
  }
}

const fetchMock = vi.fn()

const presignResponse = (body: Record<string, unknown>) =>
  ({
    ok: true,
    json: () => Promise.resolve(body),
  }) as Response

const presigned = (headers?: Record<string, string>) =>
  presignResponse({
    fileId: "file-1",
    path: "uploads/stored",
    presignedPostUrl: "https://storage.example.test/put",
    publicUrl: "https://cdn.example.test/uploads/stored",
    ...(headers ? { headers } : {}),
  })

const chosen = new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" })
const prepared = new File(["png-bytes"], "logo.png", { type: "image/png" })

describe("DirectUploadButton", () => {
  let container: HTMLDivElement
  let root: Root
  const handlers = {
    onProgress: vi.fn(),
    onSuccess: vi.fn(),
    onError: vi.fn(),
  }
  const onUploadSuccess = vi.fn()
  const onUploadError = vi.fn()

  const render = (props: Partial<Parameters<typeof DirectUploadButton>[0]>) => {
    act(() => {
      root.render(
        <DirectUploadButton
          onUploadError={onUploadError}
          onUploadSuccess={onUploadSuccess}
          {...props}
        />,
      )
    })
  }

  const upload = async (file: File) => {
    await act(async () => {
      await mocks.fileUploadProps.current?.onUpload?.([file], handlers)
    })
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    FakeXhr.instances = []
    FakeXhr.status = 200
    vi.stubGlobal("XMLHttpRequest", FakeXhr)
    vi.stubGlobal("fetch", fetchMock)
    container = document.createElement("div")
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    fetchMock.mockReset()
  })

  test("sets every header the link returned on the PUT", async () => {
    fetchMock.mockResolvedValueOnce(
      presigned({
        "Content-Type": "application/octet-stream",
        "X-Other": "1",
      }),
    )
    render({})

    await upload(prepared)

    const [xhr] = FakeXhr.instances
    expect(xhr?.headers).toEqual({
      "Content-Type": "application/octet-stream",
      "X-Other": "1",
    })
    expect(xhr?.send).toHaveBeenCalledWith(prepared)
  })

  test("sets no header when the handler returns none", async () => {
    fetchMock.mockResolvedValueOnce(presigned())
    render({})

    await upload(prepared)

    expect(FakeXhr.instances[0]?.setRequestHeader).not.toHaveBeenCalled()
    expect(onUploadSuccess).toHaveBeenCalledTimes(1)
  })

  describe("with prepareFile", () => {
    test("uploads the prepared file and reports the chosen one to the list", async () => {
      fetchMock.mockResolvedValueOnce(
        presigned({ "Content-Type": "image/png" }),
      )
      const prepareFile = vi.fn(() => Promise.resolve(prepared))
      render({ prepareFile })

      await upload(chosen)

      expect(prepareFile).toHaveBeenCalledExactlyOnceWith(chosen)
      const request = JSON.parse(fetchMock.mock.calls[0]?.[1].body)
      expect(request).toMatchObject({
        fileName: "logo.png",
        mimeType: "image/png",
      })
      expect(FakeXhr.instances[0]?.send).toHaveBeenCalledWith(prepared)
      expect(handlers.onProgress).toHaveBeenCalledWith(chosen, 50)
      expect(handlers.onSuccess).toHaveBeenCalledExactlyOnceWith(chosen)
      expect(onUploadSuccess).toHaveBeenCalledExactlyOnceWith(
        "uploads/stored",
        prepared,
        "https://cdn.example.test/uploads/stored",
        { fileId: "file-1", mimeType: "image/png" },
      )
      expect(handlers.onError).not.toHaveBeenCalled()
    })

    test("uploads nothing and reports the chosen file when preparing fails", async () => {
      const failure = new Error("cannot prepare")
      render({ prepareFile: () => Promise.reject(failure) })

      await upload(chosen)

      expect(fetchMock).not.toHaveBeenCalled()
      expect(FakeXhr.instances).toHaveLength(0)
      expect(handlers.onError).toHaveBeenCalledExactlyOnceWith(chosen, failure)
      expect(onUploadError).toHaveBeenCalledExactlyOnceWith(failure, chosen)
      expect(handlers.onSuccess).not.toHaveBeenCalled()
      expect(onUploadSuccess).not.toHaveBeenCalled()
    })

    test("reports a failed PUT against the chosen file", async () => {
      fetchMock.mockResolvedValueOnce(presigned())
      FakeXhr.status = 403
      render({ prepareFile: () => Promise.resolve(prepared) })

      await upload(chosen)

      expect(handlers.onError).toHaveBeenCalledExactlyOnceWith(
        chosen,
        expect.objectContaining({ message: "Upload failed with status: 403" }),
      )
      expect(onUploadError).toHaveBeenCalledExactlyOnceWith(
        expect.any(Error),
        chosen,
      )
    })
  })
})
