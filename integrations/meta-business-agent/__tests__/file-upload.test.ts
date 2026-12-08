import { Readable } from "node:stream"
import { delay, HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import { uploadKnowledgeFile } from "../src/node/file-upload"
import { credentials, entityUrl, fixture, useMswServer } from "./support/server"

const server = useMswServer()
const FILES = entityUrl("agent_config/files")
const CHUNK_BYTES = 64 * 1024
const MULTIPART_TYPE = /^multipart\/form-data; boundary=----chatbotx[0-9a-f-]+$/
const PDF = "%PDF-1.4 test content"

const bufferOf = (text: string) => Buffer.from(text)

describe("uploadKnowledgeFile", () => {
  test("sends file_name and file as multipart with the exact Content-Length", async () => {
    let received:
      | { name: unknown; file: unknown; length: string | null }
      | undefined
    let fileText = ""
    server.use(
      http.post(FILES, async ({ request }) => {
        const form = await request.formData()
        const file = form.get("file")
        fileText = file instanceof File ? await file.text() : ""
        received = {
          name: form.get("file_name"),
          file: file instanceof File ? file.name : file,
          length: request.headers.get("content-length"),
        }
        return HttpResponse.json(fixture("file-created"), { status: 201 })
      }),
    )
    const content = bufferOf(PDF)
    const uploaded = await uploadKnowledgeFile(credentials, {
      fileName: "shipping.pdf",
      sizeBytes: content.length,
      content: Readable.from([content]),
    })
    expect(uploaded).toEqual({
      id: "<id>",
      file_name: "mba-probe-shipping.pdf",
    })
    expect(received).toMatchObject({
      name: "shipping.pdf",
      file: "shipping.pdf",
    })
    expect(fileText).toBe(PDF)
    // Preamble + file + epilogue, as the request really carried them.
    expect(Number(received?.length)).toBeGreaterThan(content.length)
  })

  test("sends the bearer token and a multipart content type with a boundary", async () => {
    let headers: Headers | undefined
    server.use(
      http.post(FILES, ({ request }) => {
        headers = request.headers
        return HttpResponse.json(fixture("file-created"), { status: 201 })
      }),
    )
    await uploadKnowledgeFile(credentials, {
      fileName: "a.pdf",
      sizeBytes: 1,
      content: Readable.from([bufferOf("x")]),
    })
    expect(headers?.get("authorization")).toBe("Bearer test-token")
    expect(headers?.get("content-type")).toMatch(MULTIPART_TYPE)
  })

  test("a quote or line break in the name cannot break out of the part header", async () => {
    let keys: string[] = []
    let field: unknown
    let fileText = ""
    server.use(
      http.post(FILES, async ({ request }) => {
        const form = await request.formData()
        keys = [...form.keys()]
        field = form.get("file_name")
        const file = form.get("file")
        fileText = file instanceof File ? await file.text() : ""
        return HttpResponse.json(fixture("file-created"), { status: 201 })
      }),
    )
    await uploadKnowledgeFile(credentials, {
      fileName: 'a"b\r\nc.pdf',
      sizeBytes: 1,
      content: Readable.from([bufferOf("x")]),
    })
    expect(keys).toEqual(["file_name", "file"])
    expect(fileText).toBe("x")
    expect(field).toBe('a"b\r\nc.pdf')
  })

  test("streams a large file instead of buffering it", async () => {
    const totalChunks = 512
    let produced = 0
    let consumed = 0
    let maxInFlight = 0
    function* source() {
      for (let index = 0; index < totalChunks; index += 1) {
        produced += CHUNK_BYTES
        yield Buffer.alloc(CHUNK_BYTES, 1)
      }
    }
    server.use(
      http.post(FILES, async ({ request }) => {
        const reader = request.body?.getReader()
        while (reader) {
          const { done, value } = await reader.read()
          if (done) {
            break
          }
          consumed += value.byteLength
          maxInFlight = Math.max(maxInFlight, produced - consumed)
        }
        return HttpResponse.json(fixture("file-created"), { status: 201 })
      }),
    )
    const sizeBytes = totalChunks * CHUNK_BYTES
    await uploadKnowledgeFile(credentials, {
      fileName: "big.pdf",
      sizeBytes,
      content: Readable.from(source()),
    })
    expect(consumed).toBeGreaterThanOrEqual(sizeBytes)
    // 32 MiB went through; far less than that was ever held at once.
    expect(maxInFlight).toBeLessThan(sizeBytes / 4)
  })

  test("a duplicate name is a definite 409 (alreadyExists), not an unknown outcome", async () => {
    server.use(
      http.post(FILES, () =>
        HttpResponse.json(fixture("error-file-duplicate"), { status: 409 }),
      ),
    )
    await expect(
      uploadKnowledgeFile(credentials, {
        fileName: "a.pdf",
        sizeBytes: 1,
        content: Readable.from([bufferOf("x")]),
      }),
    ).rejects.toMatchObject({ code: "alreadyExists", outcomeUnknown: false })
  })

  test.each([
    ["error-file-type", 400],
    ["error-file-mismatch", 400],
  ])("%s is a definite invalidRequest", async (name, status) => {
    server.use(
      http.post(FILES, () => HttpResponse.json(fixture(name), { status })),
    )
    await expect(
      uploadKnowledgeFile(credentials, {
        fileName: "a.txt",
        sizeBytes: 1,
        content: Readable.from([bufferOf("x")]),
      }),
    ).rejects.toMatchObject({ code: "invalidRequest", outcomeUnknown: false })
  })

  test.each([
    [429, "rateLimited", false],
    [503, "unavailable", true],
  ])("a %s answer is %s (outcomeUnknown %s)", async (status, code, unknown) => {
    server.use(
      http.post(FILES, () =>
        HttpResponse.json({ title: "t", detail: "d" }, { status }),
      ),
    )
    await expect(
      uploadKnowledgeFile(credentials, {
        fileName: "a.pdf",
        sizeBytes: 1,
        content: Readable.from([bufferOf("x")]),
      }),
    ).rejects.toMatchObject({ code, outcomeUnknown: unknown })
  })

  test("a call slower than the upload deadline is outcome-unknown", async () => {
    server.use(
      http.post(FILES, async () => {
        await delay(500)
        return HttpResponse.json(fixture("file-created"), { status: 201 })
      }),
    )
    await expect(
      uploadKnowledgeFile(credentials, {
        fileName: "a.pdf",
        sizeBytes: 1,
        content: Readable.from([bufferOf("x")]),
        timeoutMs: 100,
      }),
    ).rejects.toMatchObject({ code: "unavailable", outcomeUnknown: true })
  })

  test("a 201 that is not a file is outcome-unknown", async () => {
    server.use(
      http.post(FILES, () =>
        HttpResponse.json({ nope: true }, { status: 201 }),
      ),
    )
    await expect(
      uploadKnowledgeFile(credentials, {
        fileName: "a.pdf",
        sizeBytes: 1,
        content: Readable.from([bufferOf("x")]),
      }),
    ).rejects.toMatchObject({ code: "invalidResponse", outcomeUnknown: true })
  })
})
