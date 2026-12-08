// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act } from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { FilesDialog } from "@/features/meta-business-agent/components/files-dialog"
import { FILE_ERROR_KEYS } from "@/features/meta-business-agent/lib/file-upload"
import { state } from "./meta-business-agent-panel.mocks"
import {
  asyncMutations,
  dialogHarness,
  IDS,
} from "./meta-business-agent-sources.helpers"

vi.mock("next-intl", async () =>
  (
    await import("./meta-business-agent-sources.helpers")
  ).nextIntlWithFormatterMock(),
)
vi.mock("sonner", async () =>
  (await import("./meta-business-agent-panel.mocks")).sonnerMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/dialog", async () =>
  (await import("./meta-business-agent-panel.mocks")).dialogMock(),
)
vi.mock("@tanstack/react-query", async () =>
  (
    await import("./meta-business-agent-sources.helpers")
  ).reactQueryWithAsyncMock(),
)
vi.mock("@/lib/orpc/query", async () =>
  (await import("./meta-business-agent-panel.mocks")).orpcQueryMock(),
)

class FakeXhr {
  static instances: FakeXhr[] = []
  method = ""
  url = ""
  body: unknown = null
  status = 200
  aborted = false
  headers: string[] = []
  upload: { onprogress: ((event: unknown) => void) | null } = {
    onprogress: null,
  }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  constructor() {
    FakeXhr.instances.push(this)
  }
  open(method: string, url: string) {
    this.method = method
    this.url = url
  }
  setRequestHeader(name: string) {
    this.headers.push(name)
  }
  send(body: unknown) {
    this.body = body
  }
  abort() {
    this.aborted = true
    this.onabort?.()
  }
}

const fileRow = (overrides: Record<string, unknown> = {}) => ({
  id: "meta-1",
  uploadId: "up-1",
  name: "price-list.pdf",
  source: "chatbotx",
  status: "added",
  errorCode: null,
  ...overrides,
})
const setFiles = (files: unknown[]) => {
  state.queries["mba.listFiles"] = { data: { files } }
}
const CREATED = {
  uploadId: "up-9",
  uploadUrl: "https://storage.example/put",
  expiresAt: new Date(),
  maxBytes: 100_000_000,
}
const pdf = (name = "guide.pdf", size = 1234) => {
  const file = new File(["x"], name, { type: "application/pdf" })
  Object.defineProperty(file, "size", { value: size })
  return file
}

describe("FilesDialog", () => {
  const h = dialogHarness()
  const open = (canManage = true, isOpen = true) =>
    h.render(
      <FilesDialog
        canManage={canManage}
        inboxId={IDS.inboxId}
        onOpenChange={vi.fn()}
        open={isOpen}
        workspaceId={IDS.workspaceId}
      />,
    )
  const choose = (file: File) => {
    const input = h.field("#mba-file-input") as HTMLInputElement
    Object.defineProperty(input, "files", { value: [file], configurable: true })
    act(() => {
      input.dispatchEvent(new Event("change", { bubbles: true }))
    })
  }
  const flush = () => act(async () => undefined)
  const mutate = (name: string) => state.mutations[name].mutate

  beforeEach(() => {
    FakeXhr.instances = []
    vi.stubGlobal("XMLHttpRequest", FakeXhr)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  test("shows only a skeleton while the list loads", () => {
    state.queries["mba.listFiles"] = { isPending: true }
    open()

    expect(h.container.querySelector('[data-slot="skeleton"]')).not.toBeNull()
    expect(h.container.querySelector("li")).toBeNull()
  })

  test("shows the drop zone and no rows for an empty list", () => {
    setFiles([])
    open()

    expect(h.text()).toContain("metaBusinessAgent.files.dropZone")
    expect(h.container.querySelector("li")).toBeNull()
  })

  test("shows the list error through the shared message map", () => {
    state.queries["mba.listFiles"] = {
      isError: true,
      error: new ORPCError("metaBusinessAgentUnavailable"),
    }
    open()

    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.errors.unavailable",
    )
  })

  test("shows an added file and one added outside ChatbotX, both removable", () => {
    setFiles([
      fileRow(),
      fileRow({
        id: "meta-2",
        uploadId: null,
        name: "wa.pdf",
        source: "other",
      }),
    ])
    open()

    expect(h.text()).toContain("metaBusinessAgent.files.added")
    expect(h.text()).toContain("metaBusinessAgent.files.addedOutside")
    expect(
      h.container.querySelectorAll(
        'button[aria-label="metaBusinessAgent.files.removeFile"]',
      ),
    ).toHaveLength(2)
  })

  test("removing a file calls removeFile and refreshes the list", async () => {
    setFiles([fileRow()])
    open()
    h.click(h.byLabel("metaBusinessAgent.files.removeFile"))
    expect(mutate("mba.removeFile")).not.toHaveBeenCalled()
    h.click(h.buttons("confirmRemove.confirm")[0])

    expect(mutate("mba.removeFile")).toHaveBeenCalledWith({
      ...IDS,
      fileId: "meta-1",
    })
    await act(() => state.mutations["mba.removeFile"].options.onSuccess())
    expect(h.invalidatedKeys()).toContain("listFiles")
  })

  test("a failed removal is a toast and still refreshes the list", async () => {
    setFiles([fileRow()])
    open()

    await act(() =>
      state.mutations["mba.removeFile"].options.onError(
        new ORPCError("metaBusinessAgentBusy"),
      ),
    )

    expect(h.invalidatedKeys()).toContain("listFiles")
  })

  test("a file Meta is still receiving says it is sending, without a remove button", () => {
    setFiles([fileRow({ id: null, status: "uploading" })])
    open()

    expect(h.text()).toContain("metaBusinessAgent.files.sending")
    expect(h.byLabel("metaBusinessAgent.files.removeFile")).toBeUndefined()
  })

  test("polls only while a file is being sent", () => {
    setFiles([fileRow({ id: null, status: "uploading" })])
    open()
    const poll = state.queryOptions["mba.listFiles"].refetchInterval
    const data = (status: string) => ({
      state: { data: { files: [fileRow({ status })] } },
    })

    expect(poll?.(data("uploading") as never)).toBe(3000)
    expect(poll?.(data("added") as never)).toBe(false)
  })

  test("says it is still processing and offers Check again once polling gave up", () => {
    vi.useFakeTimers()
    setFiles([fileRow({ id: null, status: "uploading" })])
    open()
    const poll = state.queryOptions["mba.listFiles"].refetchInterval
    poll?.({
      state: { data: { files: [fileRow({ status: "uploading" })] } },
    } as never)
    vi.advanceTimersByTime(15 * 60 * 1000)
    open()

    expect(h.text()).toContain("metaBusinessAgent.files.sendingStale")
    h.click(h.buttons("metaBusinessAgent.checkAgain")[0])
    expect(state.refetch).toHaveBeenCalledTimes(1)
  })

  test("an unsure upload offers Check status before Upload again, with the warning", () => {
    setFiles([fileRow({ id: null, status: "outcomeUnknown" })])
    open()
    const actions = h
      .buttons("metaBusinessAgent.files.")
      .map((b) => b.textContent)

    expect(actions.indexOf("metaBusinessAgent.files.checkStatus")).toBeLessThan(
      actions.indexOf("metaBusinessAgent.files.uploadAgain"),
    )
    expect(h.text()).toContain("metaBusinessAgent.files.secondCopyWarning")
    expect(h.text()).toContain("metaBusinessAgent.files.notSure")
  })

  test("Check status checks that upload and refreshes the list", async () => {
    setFiles([fileRow({ id: null, status: "outcomeUnknown" })])
    open()
    h.click(h.buttons("metaBusinessAgent.files.checkStatus")[0])

    expect(mutate("mba.checkFileUpload")).toHaveBeenCalledWith({
      ...IDS,
      uploadId: "up-1",
    })
    await act(() => state.mutations["mba.checkFileUpload"].options.onSuccess())
    expect(h.invalidatedKeys()).toContain("listFiles")
  })

  test("disables the buttons while a check or removal is pending", () => {
    setFiles([fileRow({ id: null, status: "outcomeUnknown" })])
    state.pending["mba.checkFileUpload"] = true
    open()

    expect(h.buttons("metaBusinessAgent.files.checkStatus")[0].disabled).toBe(
      true,
    )
  })

  test.each(
    Object.keys(FILE_ERROR_KEYS),
  )("a file that failed with %s shows its own message", (errorCode) => {
    setFiles([fileRow({ id: null, status: "failed", errorCode })])
    open()

    expect(h.text()).toContain(`metaBusinessAgent.files.errors.${errorCode}`)
  })

  test("a failed upload that never reached Meta can be dismissed, by its upload id", async () => {
    setFiles([
      fileRow({
        id: null,
        uploadId: "up-9",
        status: "failed",
        errorCode: "expired",
      }),
    ])
    open()
    h.click(h.byLabel("metaBusinessAgent.files.dismiss"))

    expect(mutate("mba.dismissFileUpload")).toHaveBeenCalledWith({
      ...IDS,
      uploadId: "up-9",
    })
    await act(() =>
      state.mutations["mba.dismissFileUpload"].options.onSuccess(),
    )
    expect(h.invalidatedKeys()).toContain("listFiles")
  })

  test.each([
    ["a file that reached Meta is removed, not dismissed", { id: "meta-1" }],
    ["an upload still being sent", { id: null, status: "uploading" }],
  ])("%s", (_label, overrides) => {
    setFiles([fileRow(overrides)])
    open()

    expect(h.byLabel("metaBusinessAgent.files.dismiss")).toBeUndefined()
  })

  test("a failed file with no reason shows a generic message", () => {
    setFiles([fileRow({ id: null, status: "failed", errorCode: null })])
    open()

    expect(h.text()).toContain("metaBusinessAgent.files.errors.unknown")
  })

  test("uploads a file: creates it, PUTs the bytes with progress, then completes it", async () => {
    setFiles([])
    asyncMutations["mba.createFileUpload"] = vi.fn().mockResolvedValue(CREATED)
    asyncMutations["mba.completeFileUpload"] = vi.fn().mockResolvedValue({})
    open()
    const file = pdf()
    choose(file)
    await flush()

    expect(asyncMutations["mba.createFileUpload"]).toHaveBeenCalledWith({
      ...IDS,
      fileName: "guide.pdf",
      sizeBytes: 1234,
    })
    const [put] = FakeXhr.instances
    expect(put).toMatchObject({
      method: "PUT",
      url: CREATED.uploadUrl,
      body: file,
      headers: [],
    })
    act(() =>
      put.upload.onprogress?.({
        lengthComputable: true,
        loaded: 64,
        total: 100,
      }),
    )
    expect(h.text()).toContain('"percent":64')

    act(() => put.onload?.())
    await flush()

    expect(asyncMutations["mba.completeFileUpload"]).toHaveBeenCalledWith({
      ...IDS,
      uploadId: "up-9",
    })
    expect(h.invalidatedKeys()).toContain("listFiles")
    expect(h.text()).not.toContain("guide.pdf")
  })

  test("a failed completion keeps the upload and retries only that step, then polls again", async () => {
    vi.useFakeTimers()
    setFiles([fileRow({ id: null, status: "uploading" })])
    asyncMutations["mba.createFileUpload"] = vi.fn().mockResolvedValue(CREATED)
    asyncMutations["mba.completeFileUpload"] = vi
      .fn()
      .mockRejectedValueOnce(new ORPCError("conflict"))
      .mockResolvedValue({})
    open()
    const poll = state.queryOptions["mba.listFiles"].refetchInterval
    const busy = {
      state: { data: { files: [fileRow({ status: "uploading" })] } },
    }
    poll?.(busy as never)
    vi.advanceTimersByTime(15 * 60 * 1000)
    expect(poll?.(busy as never)).toBe(false)
    choose(pdf())
    await flush()
    act(() => FakeXhr.instances[0].onload?.())
    await flush()

    expect(h.container.querySelector('[role="alert"]')?.textContent).toContain(
      "metaBusinessAgent.errors.conflict",
    )
    h.click(h.buttons("metaBusinessAgent.files.tryAgain")[0])
    await flush()

    expect(asyncMutations["mba.createFileUpload"]).toHaveBeenCalledTimes(1)
    expect(asyncMutations["mba.completeFileUpload"]).toHaveBeenCalledTimes(2)
    expect(asyncMutations["mba.completeFileUpload"]).toHaveBeenLastCalledWith({
      ...IDS,
      uploadId: "up-9",
    })
    expect(h.text()).not.toContain("guide.pdf")
    expect(poll?.(busy as never)).toBe(3000)
  })

  test.each([
    ["notes.txt", 10, "unsupportedType"],
    ["huge.pdf", 100_000_001, "tooLarge"],
  ])("refuses %s on the client without calling the server", async (name, size, key) => {
    setFiles([])
    open()
    choose(pdf(name, size))
    await flush()

    expect(h.container.querySelector('[role="alert"]')?.textContent).toContain(
      `metaBusinessAgent.files.errors.${key}`,
    )
    expect(asyncMutations["mba.createFileUpload"]).not.toHaveBeenCalled()
  })

  test("shows the server's reason when the upload cannot be created", async () => {
    setFiles([])
    asyncMutations["mba.createFileUpload"] = vi
      .fn()
      .mockRejectedValue(new ORPCError("metaBusinessAgentTooManyUploads"))
    open()
    choose(pdf())
    await flush()

    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.errors.tooManyUploads",
    )
    expect(h.invalidatedKeys()).toContain("listFiles")
  })

  test("a broken transfer says so and never completes the upload", async () => {
    setFiles([])
    asyncMutations["mba.createFileUpload"] = vi.fn().mockResolvedValue(CREATED)
    asyncMutations["mba.completeFileUpload"] = vi.fn()
    open()
    choose(pdf())
    await flush()
    act(() => FakeXhr.instances[0].onerror?.())
    await flush()

    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.files.errors.uploadFailed",
    )
    expect(asyncMutations["mba.completeFileUpload"]).not.toHaveBeenCalled()
  })

  test("closing the dialog aborts a transfer and drops it without an error", async () => {
    setFiles([])
    asyncMutations["mba.createFileUpload"] = vi.fn().mockResolvedValue(CREATED)
    asyncMutations["mba.completeFileUpload"] = vi.fn()
    open()
    choose(pdf())
    await flush()
    open(true, false)
    await flush()

    expect(FakeXhr.instances[0].aborted).toBe(true)
    expect(asyncMutations["mba.completeFileUpload"]).not.toHaveBeenCalled()
  })

  test("members see the list read-only with the admin-only note", () => {
    setFiles([
      fileRow(),
      fileRow({ id: null, uploadId: "up-2", status: "outcomeUnknown" }),
    ])
    open(false)

    expect(h.container.querySelector("#mba-file-input")).toBeNull()
    expect(h.byLabel("metaBusinessAgent.files.removeFile")).toBeUndefined()
    expect(h.byLabel("metaBusinessAgent.files.dismiss")).toBeUndefined()
    expect(h.buttons("metaBusinessAgent.files.checkStatus")).toHaveLength(0)
    expect(h.buttons("metaBusinessAgent.files.uploadAgain")).toHaveLength(0)
    expect(h.text()).toContain("metaBusinessAgent.adminOnly")
  })
})
