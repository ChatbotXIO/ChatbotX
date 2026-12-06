// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const { peekImportHeaders } = vi.hoisted(() => ({
  peekImportHeaders: vi.fn(),
}))
vi.mock("../src/import/peek-headers", () => ({ peekImportHeaders }))

const {
  resolveConversionEventImportColumnMap,
  resolveProductImportColumnMap,
  suggestContactImportColumnMap,
} = await import("../src/import/column-map")

beforeEach(() => {
  vi.clearAllMocks()
})

describe("resolveProductImportColumnMap", () => {
  test("keeps a caller's column map without reading the file", async () => {
    const columnMap = { name: "Title" }

    await expect(
      resolveProductImportColumnMap({
        workspaceId: "ws-1",
        fileId: "f-1",
        columnMap,
      }),
    ).resolves.toBe(columnMap)
    expect(peekImportHeaders).not.toHaveBeenCalled()
  })

  test("recognises the columns of a products file of the workspace", async () => {
    peekImportHeaders.mockResolvedValue(["Tên sản phẩm", "Giá bán", "SKU"])

    await expect(
      resolveProductImportColumnMap({ workspaceId: "ws-1", fileId: "f-1" }),
    ).resolves.toEqual({ name: "Tên sản phẩm", price: "Giá bán", sku: "SKU" })
    expect(peekImportHeaders).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      fileId: "f-1",
      type: "products",
    })
  })

  test("a file without a recognisable name column is a 422 listing its headers", async () => {
    peekImportHeaders.mockResolvedValue(["Foo", "Bar"])

    await expect(
      resolveProductImportColumnMap({ workspaceId: "ws-1", fileId: "f-1" }),
    ).rejects.toMatchObject({
      code: "validation",
      field: "columnMap",
      message: expect.stringContaining("file headers: Foo, Bar"),
    })
  })
})

describe("suggestContactImportColumnMap", () => {
  test("matches the builder's contact headers", () => {
    expect(
      suggestContactImportColumnMap(["Phone", "Email", "First name"]),
    ).toEqual({ phoneNumber: "Phone", email: "Email", firstName: "First name" })
  })
})

describe("resolveConversionEventImportColumnMap", () => {
  const request = { workspaceId: "ws-1", fileId: "f-1" }

  test("keeps a caller's column map whose columns the file has", async () => {
    peekImportHeaders.mockResolvedValue(["Mail", "When", "Other"])
    const columnMap = { email: "Mail", eventTime: "When" }

    await expect(
      resolveConversionEventImportColumnMap({ ...request, columnMap }),
    ).resolves.toBe(columnMap)
    expect(peekImportHeaders).toHaveBeenCalledWith({
      ...request,
      type: "conversionEvents",
    })
  })

  test("a column map naming columns the file lacks is a 422 naming each missing column once", async () => {
    peekImportHeaders.mockResolvedValue(["Mail"])

    await expect(
      resolveConversionEventImportColumnMap({
        ...request,
        columnMap: {
          email: "Mail",
          eventTime: "When",
          orderNumber: "When",
          value: "Amount",
        },
      }),
    ).rejects.toMatchObject({
      code: "conversionImportColumnMapInvalid",
      httpStatusCode: 422,
      message: expect.stringContaining("When, Amount"),
    })
  })

  test("a file the header read refuses (too many rows) is refused even with a map", async () => {
    peekImportHeaders.mockRejectedValue(
      Object.assign(new Error("too many"), { code: "importTooManyRows" }),
    )

    await expect(
      resolveConversionEventImportColumnMap({
        ...request,
        columnMap: { email: "Mail" },
      }),
    ).rejects.toMatchObject({ code: "importTooManyRows" })
  })

  test("recognises the columns of a conversion file of the workspace", async () => {
    peekImportHeaders.mockResolvedValue([
      "Event ID",
      "Event",
      "Event time",
      "Email",
      "Value",
    ])

    await expect(
      resolveConversionEventImportColumnMap(request),
    ).resolves.toEqual({
      eventId: "Event ID",
      eventName: "Event",
      eventTime: "Event time",
      email: "Email",
      value: "Value",
    })
    expect(peekImportHeaders).toHaveBeenCalledWith({
      ...request,
      type: "conversionEvents",
    })
  })
})
