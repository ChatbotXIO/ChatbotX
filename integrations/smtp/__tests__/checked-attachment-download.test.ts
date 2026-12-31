import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  pinnedGet: vi.fn(),
  sendMail: vi.fn(),
}))

vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: mocks.sendMail }) },
}))
vi.mock("@chatbotx.io/utils/net/ssrf-guard", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/net/ssrf-guard")
  >()),
  checkSsrfSafety: (url: string) => mocks.check(url),
}))
vi.mock("@chatbotx.io/utils/net/pinned-fetch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/utils/net/pinned-fetch")
  >()),
  pinnedGet: mocks.pinnedGet,
}))

const { checkSsrfSafety } = await vi.importActual<
  typeof import("@chatbotx.io/utils/net/ssrf-guard")
>("@chatbotx.io/utils/net/ssrf-guard")
const { sendMessage } = await import("../src/handlers/message/send-message")

const PUBLIC_IP = "93.184.216.34"
const OWN_STORAGE = "http://localhost:3123/storage/ws-1"
const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024
const SIZE_LIMIT_MESSAGE = /size limit/

const ctx = {
  auth: {
    authType: "custom",
    provider: "other",
    host: "smtp.test",
    port: 587,
    username: "u",
    password: "p",
  },
  integrationDetail: { fromAddress: "support@acme.test" },
} as never
const contact = { id: "c1", sourceId: "jane@example.com" }

const originalFetch = globalThis.fetch
const fetchMock = vi.fn()
const savedEnv = { ...process.env }

const file = (body: string, contentType: string | null = "application/pdf") =>
  new Response(body, {
    headers: contentType ? { "content-type": contentType } : {},
  })

const send = (attachments: { url: string; name: string | null }[]) =>
  sendMessage({
    ctx,
    data: {
      contact,
      message: { id: "m1", text: "see attached", attachments },
    },
  } as never)

const sentMail = () => mocks.sendMail.mock.calls[0]?.[0]

beforeEach(() => {
  Reflect.deleteProperty(process.env, "NEXT_PUBLIC_BUILDER_URL")
  mocks.check.mockReset()
  mocks.check.mockImplementation(async (url: string) =>
    new URL(url).hostname.endsWith(".example")
      ? { unsafe: false, resolvedIps: [PUBLIC_IP] }
      : await checkSsrfSafety(url),
  )
  mocks.pinnedGet.mockReset()
  mocks.pinnedGet.mockImplementation(async () => file("public"))
  mocks.sendMail.mockReset()
  mocks.sendMail.mockResolvedValue({ messageId: "<m@acme.test>" })
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => file("own"))
  globalThis.fetch = fetchMock as unknown as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  process.env = { ...savedEnv }
})

describe("smtp attachments", () => {
  test("sends the downloaded bytes and stops nodemailer from opening URLs or files", async () => {
    await send([{ url: `${OWN_STORAGE}/a.pdf`, name: "price-list.pdf" }])

    const mail = sentMail()
    expect(mail.disableUrlAccess).toBe(true)
    expect(mail.disableFileAccess).toBe(true)
    expect(mail.attachments).toEqual([
      {
        content: Buffer.from("own"),
        filename: "price-list.pdf",
      },
    ])
    expect(mail.attachments[0]).not.toHaveProperty("path")
  })

  test("names a file without a name after its URL", async () => {
    fetchMock.mockImplementation(async () => file("x", "image/png"))

    await send([
      { url: `${OWN_STORAGE}/report.pdf?v=2`, name: null },
      { url: `${OWN_STORAGE}/blob`, name: null },
    ])

    expect(
      sentMail().attachments.map((item: { filename: string }) => item.filename),
    ).toEqual(["report.pdf", "blob.png"])
  })

  test("numbers a file whose URL has no name", async () => {
    mocks.pinnedGet.mockImplementation(async () => file("x", "image/png"))

    await send([{ url: "https://files.example/", name: null }])

    expect(sentMail().attachments[0].filename).toBe("attachment-1.png")
  })

  test("downloads a normal public file through the checked path", async () => {
    await send([{ url: "https://files.example/a.pdf", name: "a.pdf" }])

    expect(mocks.pinnedGet).toHaveBeenCalledWith(
      expect.objectContaining({ address: PUBLIC_IP }),
    )
    expect(sentMail().attachments[0].content).toEqual(Buffer.from("public"))
  })

  test.each([
    "http://127.0.0.1/a.pdf",
    "http://10.0.0.5/a.pdf",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/a.pdf",
    "http://localhost:3123/other/a.pdf",
    "file:///etc/passwd",
  ])("refuses %s and sends no mail", async (url) => {
    await expect(send([{ url, name: "a.pdf" }])).rejects.toThrow()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.pinnedGet).not.toHaveBeenCalled()
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })

  test("refuses a redirect from own storage to a private address", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.redirect("http://127.0.0.1/secret", 302),
    )

    await expect(
      send([{ url: `${OWN_STORAGE}/a.pdf`, name: "a.pdf" }]),
    ).rejects.toThrow()
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })

  test("fails the send when a download is not answered with a file", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }))

    await expect(
      send([{ url: `${OWN_STORAGE}/a.pdf`, name: "a.pdf" }]),
    ).rejects.toThrow("404")
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })

  test("fails the send when a file is over 100 MiB", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("x", {
        headers: { "content-length": String(MAX_ATTACHMENT_BYTES + 1) },
      }),
    )

    await expect(
      send([{ url: `${OWN_STORAGE}/a.pdf`, name: "a.pdf" }]),
    ).rejects.toThrow(SIZE_LIMIT_MESSAGE)
    expect(mocks.sendMail).not.toHaveBeenCalled()
  })
})
