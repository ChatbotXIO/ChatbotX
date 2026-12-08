import { describe, expect, test } from "vitest"
import { encodeStorageKey, isSafeStoragePath } from "../src/lib/storage-key"
import { Uploader } from "../src/lib/uploader"

describe("isSafeStoragePath", () => {
  test.each([
    "workspaces/1/logo.png",
    "workspaces/1/my file \u00e9+1.png",
    "public/space/1/.hidden",
  ])("accepts %s", (path) => {
    expect(isSafeStoragePath(path)).toBe(true)
  })

  test.each([
    "workspaces/1/../x",
    "workspaces/1/%2e%2e/%2e%2e/other/x",
    "workspaces/1/%2E%2e/x",
    "workspaces/1/%2e./x",
    "workspaces/1/.%2e/x",
    "workspaces/1/./x",
    "workspaces/1/%2e/x",
    "workspaces/1/a%2fb",
    "workspaces/1/a%20b.png",
    "workspaces/1/files/100%.png",
    "workspaces/1/a%5Cb",
    "workspaces/1/a\\b",
    "/workspaces/1/x",
    "workspaces//1/x",
  ])("rejects %s", (path) => {
    expect(isSafeStoragePath(path)).toBe(false)
  })
})

describe("encodeStorageKey", () => {
  test("encodes each segment once and keeps separators", () => {
    expect(encodeStorageKey("workspaces/1/a b \u00e9+?#%.png")).toBe(
      "workspaces/1/a%20b%20%C3%A9%2B%3F%23%25.png",
    )
  })

  test("a literal percent sequence cannot collapse into a traversal", () => {
    expect(encodeStorageKey("workspaces/1/%2e%2e/x")).toBe(
      "workspaces/1/%252e%252e/x",
    )
    expect(
      new Request(`https://h/b/${encodeStorageKey("workspaces/1/%2e%2e/x")}`)
        .url,
    ).toBe("https://h/b/workspaces/1/%252e%252e/x")
  })

  test("throws on a .. segment", () => {
    expect(() => encodeStorageKey("a/../b")).toThrow("Invalid storage key")
  })
})

describe("Uploader presigned URLs", () => {
  const uploader = new Uploader()

  test("signs a key with spaces and unicode to the encoded object path", async () => {
    const url = new URL(
      await uploader.getPresignedUpload("workspaces/1/a b \u00e9.png"),
    )

    expect(url.pathname).toBe("/test/workspaces/1/a%20b%20%C3%A9.png")
  })

  test("refuses to sign a .. key", async () => {
    await expect(
      uploader.getPresignedUpload("workspaces/1/../x"),
    ).rejects.toThrow("Invalid storage key")
    await expect(
      uploader.getPresignedDownload("workspaces/1/../x"),
    ).rejects.toThrow("Invalid storage key")
  })
})
