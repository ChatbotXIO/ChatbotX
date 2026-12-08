// @vitest-environment node
import { Readable } from "node:stream"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findFile: vi.fn(),
  getObjectStream: vi.fn(),
  headObject: vi.fn(),
  // Set by a test to make the XLSX readers fail; otherwise the real parsers run.
  xlsxReadError: undefined as Error | undefined,
  xlsxHeaders: undefined as string[] | undefined,
}))

const cache = vi.hoisted(() => new Map<string, unknown>())
vi.mock("@chatbotx.io/redis", () => ({
  withCache: async (key: string, fn: () => Promise<unknown>) => {
    if (cache.has(key)) {
      return cache.get(key)
    }
    const value = await fn()
    cache.set(key, value)
    return value
  },
}))
vi.mock("../src/import/service", () => ({
  importService: { findFile: mocks.findFile },
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))
vi.mock("@chatbotx.io/imports/parsers", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@chatbotx.io/imports/parsers")>()
  return {
    ...original,
    readXlsxHeaders: (...args: Parameters<typeof original.readXlsxHeaders>) => {
      if (mocks.xlsxReadError) {
        return Promise.reject(mocks.xlsxReadError)
      }
      return mocks.xlsxHeaders
        ? Promise.resolve(mocks.xlsxHeaders)
        : original.readXlsxHeaders(...args)
    },
    createImportRowParser: (
      ...args: Parameters<typeof original.createImportRowParser>
    ) => {
      if (!mocks.xlsxReadError) {
        return original.createImportRowParser(...args)
      }
      const error = mocks.xlsxReadError
      return (async function* () {
        yield* []
        throw error
      })()
    },
  }
})
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    getObjectStream: mocks.getObjectStream,
    headObject: mocks.headObject,
  },
}))

const { peekImportHeaders, importHeaderPeekErrorCodes } = await import(
  "../src/import/peek-headers"
)
const { XlsxLimitError } = await import("@chatbotx.io/imports/parsers")
const { CONVERSION_EVENT_IMPORT_LIMITS } = await import("@chatbotx.io/imports")

const input = { workspaceId: "ws-1", fileId: "f-1" }
const csvFile = {
  subType: "contacts",
  fileName: "people.csv",
  mimeType: "text/csv",
  path: "workspaces/ws-1/imports/contacts/a.csv",
  fileSize: 100,
}

const streamOf = (text: string, contentLength?: number) => ({
  stream: Readable.from([Buffer.from(text)]),
  contentLength,
})

beforeEach(() => {
  vi.clearAllMocks()
  cache.clear()
  mocks.xlsxReadError = undefined
  mocks.xlsxHeaders = undefined
  mocks.headObject.mockResolvedValue({ ETag: '"v1"' })
})

describe("peekImportHeaders cache", () => {
  test("a second call reuses the headers without reading the object again, scoped by workspace", async () => {
    mocks.findFile.mockResolvedValue(csvFile)
    mocks.getObjectStream.mockImplementation(async () =>
      streamOf("name,email\nA,a@x.io\n"),
    )

    await expect(peekImportHeaders(input)).resolves.toEqual(["name", "email"])
    await expect(peekImportHeaders(input)).resolves.toEqual(["name", "email"])
    expect(mocks.getObjectStream).toHaveBeenCalledTimes(1)

    await peekImportHeaders({ ...input, workspaceId: "ws-2" })
    expect(mocks.getObjectStream).toHaveBeenCalledTimes(2)
    expect([...cache.keys()].every((key) => key.includes("ws-"))).toBe(true)
  })

  test("a file replaced in storage after the peek (new ETag) is read again, never served stale headers", async () => {
    mocks.findFile.mockResolvedValue(csvFile)
    mocks.getObjectStream.mockImplementationOnce(async () =>
      streamOf("name\nA\n"),
    )
    await expect(peekImportHeaders(input)).resolves.toEqual(["name"])

    mocks.headObject.mockResolvedValue({ ETag: '"v2"' })
    mocks.getObjectStream.mockImplementationOnce(async () =>
      streamOf("phone\n1\n"),
    )
    await expect(peekImportHeaders(input)).resolves.toEqual(["phone"])
    expect(mocks.getObjectStream).toHaveBeenCalledTimes(2)
  })

  test("an object that is not uploaded yet is reported as unable to read and nothing is cached", async () => {
    mocks.findFile.mockResolvedValue(csvFile)
    mocks.headObject.mockRejectedValue(
      Object.assign(new Error("nf"), { name: "NotFound" }),
    )
    mocks.getObjectStream.mockRejectedValue(
      Object.assign(new Error("nf"), { name: "NoSuchKey" }),
    )

    await expect(peekImportHeaders(input)).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.unableToReadHeaders,
    })
    expect(cache.size).toBe(0)
  })

  test("a rejected HEAD falls back to the readable object without caching", async () => {
    mocks.findFile.mockResolvedValue(csvFile)
    mocks.headObject.mockRejectedValue(
      Object.assign(new Error("UnknownError"), {
        name: "Unknown",
        $metadata: { httpStatusCode: 403 },
      }),
    )
    mocks.getObjectStream.mockImplementation(async () => streamOf("name\nA\n"))

    await expect(peekImportHeaders(input)).resolves.toEqual(["name"])
    await expect(peekImportHeaders(input)).resolves.toEqual(["name"])
    expect(mocks.getObjectStream).toHaveBeenCalledTimes(2)
    expect(cache.size).toBe(0)
  })

  test("a failed peek is not cached", async () => {
    mocks.findFile.mockResolvedValue(csvFile)
    mocks.getObjectStream.mockImplementationOnce(async () => streamOf(""))
    await expect(peekImportHeaders(input)).rejects.toThrow()
    expect(cache.size).toBe(0)

    mocks.getObjectStream.mockImplementationOnce(async () =>
      streamOf("name\nA\n"),
    )
    await expect(peekImportHeaders(input)).resolves.toEqual(["name"])
  })
})

describe("peekImportHeaders", () => {
  describe.each([
    "contacts",
    "products",
    "coupons",
    "conversionEvents",
  ] as const)("%s shared header corpus", (type) => {
    test("reads BOM and quoted CSV headers from a header-only file", async () => {
      mocks.findFile.mockResolvedValue({
        ...csvFile,
        subType: type,
        fileName: `${type}.csv`,
      })
      mocks.getObjectStream.mockResolvedValue(
        streamOf('\uFEFF"First, field","Second field"\n'),
      )

      await expect(peekImportHeaders({ ...input, type })).resolves.toEqual([
        "First, field",
        "Second field",
      ])
    })

    test("lists a repeated CSV column name once", async () => {
      mocks.findFile.mockResolvedValue({
        ...csvFile,
        subType: type,
        fileName: `${type}.csv`,
      })
      mocks.getObjectStream.mockResolvedValue(
        streamOf("Phone,Email,Phone\n1,a@b.c,2\n"),
      )

      await expect(peekImportHeaders({ ...input, type })).resolves.toEqual([
        "Phone",
        "Email",
      ])
    })

    test("reads XLSX headers through the same file-type path", async () => {
      mocks.findFile.mockResolvedValue({
        ...csvFile,
        subType: type,
        fileName: `${type}.xlsx`,
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      })
      mocks.getObjectStream.mockResolvedValue(streamOf("workbook"))
      mocks.xlsxHeaders = ["First field", "Second field"]

      const result = peekImportHeaders({ ...input, type })
      if (type === "contacts" || type === "coupons") {
        await expect(result).rejects.toMatchObject({
          code: importHeaderPeekErrorCodes.unsupportedFileType,
        })
      } else {
        await expect(result).resolves.toEqual(["First field", "Second field"])
      }
    })

    test("rejects an empty CSV", async () => {
      mocks.findFile.mockResolvedValue({
        ...csvFile,
        subType: type,
        fileName: `${type}.csv`,
      })
      mocks.getObjectStream.mockResolvedValue(streamOf(""))

      await expect(peekImportHeaders({ ...input, type })).rejects.toMatchObject(
        {
          code: importHeaderPeekErrorCodes.unableToReadHeaders,
        },
      )
    })

    test("reads the header without validating malformed later CSV data", async () => {
      mocks.findFile.mockResolvedValue({
        ...csvFile,
        subType: type,
        fileName: `${type}.csv`,
      })
      mocks.getObjectStream.mockResolvedValue(
        streamOf('name,email\n"unterminated'),
      )

      await expect(peekImportHeaders({ ...input, type })).resolves.toEqual([
        "name",
        "email",
      ])
    })
  })

  test("returns the first row's column names for a CSV file", async () => {
    mocks.findFile.mockResolvedValue(csvFile)
    mocks.getObjectStream.mockResolvedValue(
      streamOf("Phone,First name\n+8490,Ann\n"),
    )

    await expect(peekImportHeaders(input)).resolves.toEqual([
      "Phone",
      "First name",
    ])
    expect(mocks.findFile).toHaveBeenCalledWith(input)
  })

  test("reports an unknown file as unable to read", async () => {
    mocks.findFile.mockResolvedValue(undefined)

    await expect(peekImportHeaders(input)).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.unableToReadHeaders,
    })
  })

  test("rejects a file whose subType is not an import type", async () => {
    mocks.findFile.mockResolvedValue({ ...csvFile, subType: "generic" })

    await expect(peekImportHeaders(input)).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.unsupportedFileType,
    })
  })

  test("rejects a MIME/extension the import type does not accept", async () => {
    mocks.findFile.mockResolvedValue({ ...csvFile, mimeType: "image/png" })

    await expect(peekImportHeaders(input)).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.unsupportedFileType,
    })
    expect(mocks.getObjectStream).not.toHaveBeenCalled()
  })

  test("rejects a recorded size over the limit before reading storage", async () => {
    mocks.findFile.mockResolvedValue({ ...csvFile, fileSize: 21 * 1024 * 1024 })

    await expect(peekImportHeaders(input)).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.fileTooLarge,
      data: { size: 20 },
    })
    expect(mocks.getObjectStream).not.toHaveBeenCalled()
  })

  test("rejects an object whose real content length is over the limit", async () => {
    mocks.findFile.mockResolvedValue({ ...csvFile, fileSize: null })
    mocks.getObjectStream.mockResolvedValue(
      streamOf("a,b\n1,2\n", 21 * 1024 * 1024),
    )

    await expect(peekImportHeaders(input)).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.fileTooLarge,
    })
  })

  test("an empty file has no headers to read", async () => {
    mocks.findFile.mockResolvedValue(csvFile)
    mocks.getObjectStream.mockResolvedValue(streamOf(""))

    await expect(peekImportHeaders(input)).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.unableToReadHeaders,
    })
  })

  test("a file of another import type is reported as unreadable when a type is required", async () => {
    mocks.findFile.mockResolvedValue({ ...csvFile, subType: "products" })

    await expect(
      peekImportHeaders({ ...input, type: "contacts" }),
    ).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.unableToReadHeaders,
    })
    expect(mocks.getObjectStream).not.toHaveBeenCalled()
  })

  test("a file of the required type is read", async () => {
    mocks.findFile.mockResolvedValue(csvFile)
    mocks.getObjectStream.mockResolvedValue(streamOf("Phone\n+8490\n"))

    await expect(
      peekImportHeaders({ ...input, type: "contacts" }),
    ).resolves.toEqual(["Phone"])
  })

  test("an object that was never uploaded is unreadable, not a server error", async () => {
    mocks.findFile.mockResolvedValue(csvFile)
    mocks.getObjectStream.mockRejectedValue(
      Object.assign(new Error("The specified key does not exist."), {
        name: "NoSuchKey",
      }),
    )

    await expect(peekImportHeaders(input)).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.unableToReadHeaders,
    })
  })

  test("other storage failures still surface", async () => {
    mocks.findFile.mockResolvedValue(csvFile)
    mocks.getObjectStream.mockRejectedValue(new Error("connection reset"))

    await expect(peekImportHeaders(input)).rejects.toThrow("connection reset")
  })

  test("bytes that are not a valid XLSX workbook are unreadable", async () => {
    mocks.findFile.mockResolvedValue({
      ...csvFile,
      subType: "products",
      fileName: "items.xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    })
    mocks.getObjectStream.mockResolvedValue(streamOf("a,b\n1,2\n"))

    await expect(peekImportHeaders(input)).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.unableToReadHeaders,
    })
  })

  test("an oversized stream is fileTooLarge when no content length is reported", async () => {
    mocks.findFile.mockResolvedValue({ ...csvFile, fileSize: null })
    // 21 MB > the 20 MB contacts limit, one line with no newline.
    mocks.getObjectStream.mockResolvedValue({
      stream: Readable.from([Buffer.alloc(21 * 1024 * 1024, "a")]),
    })

    await expect(peekImportHeaders(input)).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.fileTooLarge,
      data: { size: 20 },
    })
  })

  test("an object whose reported length is over the limit still releases its stream", async () => {
    mocks.findFile.mockResolvedValue({ ...csvFile, fileSize: null })
    const stream = Readable.from([Buffer.from("a,b\n")])
    mocks.getObjectStream.mockResolvedValue({
      stream,
      contentLength: 21 * 1024 * 1024,
    })

    await expect(peekImportHeaders(input)).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.fileTooLarge,
    })
    expect(stream.destroyed).toBe(true)
  })

  test("a connection error on the storage stream after it opened is unreadable, not a hang", async () => {
    mocks.findFile.mockResolvedValue(csvFile)
    const stream = new Readable({
      read() {
        // Never produces data: the test destroys the stream with an error.
      },
    })
    mocks.getObjectStream.mockResolvedValue({ stream })
    setTimeout(() => stream.destroy(new Error("ECONNRESET")), 5)

    await expect(peekImportHeaders(input)).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.unableToReadHeaders,
    })
  })
})

describe("peekImportRows", () => {
  test("returns the data rows keyed by their headers, up to the limit, with the same file checks", async () => {
    const { peekImportRows } = await import("../src/import/peek-headers")
    mocks.findFile.mockResolvedValue(csvFile)
    mocks.getObjectStream.mockResolvedValue(
      streamOf("Phone,First name\n+8490,Ann\n+8491,Bao\n+8492,Cam\n"),
    )

    await expect(peekImportRows(input, 2)).resolves.toEqual([
      { Phone: "+8490", "First name": "Ann" },
      { Phone: "+8491", "First name": "Bao" },
    ])
  })

  test("a file with fewer rows than the limit returns what it has", async () => {
    const { peekImportRows } = await import("../src/import/peek-headers")
    mocks.findFile.mockResolvedValue(csvFile)
    mocks.getObjectStream.mockResolvedValue(
      streamOf("Phone,First name\n+8490,Ann\n"),
    )

    await expect(peekImportRows(input, 20)).resolves.toHaveLength(1)
  })

  test("a file with a header and no row has no rows", async () => {
    const { peekImportRows } = await import("../src/import/peek-headers")
    mocks.findFile.mockResolvedValue(csvFile)
    mocks.getObjectStream.mockResolvedValue(streamOf("Phone,First name\n"))

    await expect(peekImportRows(input, 20)).resolves.toEqual([])
  })

  test("a file of another type is reported like a missing one", async () => {
    const { peekImportRows } = await import("../src/import/peek-headers")
    mocks.findFile.mockResolvedValue(csvFile)

    await expect(
      peekImportRows({ ...input, type: "conversionEvents" }, 20),
    ).rejects.toMatchObject({
      code: importHeaderPeekErrorCodes.unableToReadHeaders,
    })
    expect(mocks.getObjectStream).not.toHaveBeenCalled()
  })

  describe("an XLSX over its row cap", () => {
    const xlsxFile = {
      ...csvFile,
      subType: "conversionEvents",
      fileName: "sales.xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }
    // The parsers re-wrap the limit error, keeping it as `cause`.
    const rowLimitError = new Error(
      "Invalid XLSX file: XLSX row limit exceeded",
      {
        cause: new XlsxLimitError("rows", "XLSX row limit exceeded"),
      },
    )
    const expected = {
      code: importHeaderPeekErrorCodes.tooManyRows,
      data: { maxRows: CONVERSION_EVENT_IMPORT_LIMITS.xlsx.maxRows },
    }

    test("is tooManyRows with the cap when reading the headers, not unreadable", async () => {
      mocks.findFile.mockResolvedValue(xlsxFile)
      mocks.getObjectStream.mockResolvedValue(streamOf("x"))
      mocks.xlsxReadError = rowLimitError

      await expect(peekImportHeaders(input)).rejects.toMatchObject(expected)
    })

    test("is tooManyRows with the cap when reading the rows", async () => {
      const { peekImportRows } = await import("../src/import/peek-headers")
      mocks.findFile.mockResolvedValue(xlsxFile)
      mocks.getObjectStream.mockResolvedValue(streamOf("x"))
      mocks.xlsxReadError = rowLimitError

      await expect(peekImportRows(input, 20)).rejects.toMatchObject(expected)
    })

    test("any other workbook failure stays unreadable", async () => {
      mocks.findFile.mockResolvedValue(xlsxFile)
      mocks.getObjectStream.mockResolvedValue(streamOf("x"))
      mocks.xlsxReadError = new Error("Invalid XLSX file: corrupt", {
        cause: new XlsxLimitError("bytes", "too big"),
      })

      await expect(peekImportHeaders(input)).rejects.toMatchObject({
        code: importHeaderPeekErrorCodes.unableToReadHeaders,
      })
    })
  })
})
