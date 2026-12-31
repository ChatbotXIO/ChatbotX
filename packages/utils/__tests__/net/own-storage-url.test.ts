import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  isOwnStorageUrl,
  isTrustedFileUrl,
} from "../../src/net/own-storage-url"

const ENV_NAMES = [
  "NEXT_PUBLIC_BUILDER_URL",
  "NEXT_PUBLIC_STORAGE_URL",
  "FORCE_PUBLIC_HTTPS",
  "S3_ENDPOINT",
  "S3_BUCKET",
  "SKIP_ENV_CHECK",
] as const

const setEnv = (
  values: Partial<Record<(typeof ENV_NAMES)[number], string>>,
) => {
  for (const name of ENV_NAMES) {
    vi.stubEnv(name, values[name])
  }
}

beforeEach(() => {
  setEnv({})
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("isOwnStorageUrl with the default builder address", () => {
  test.each([
    ["http://localhost:3123/storage/a/b.png", true],
    ["http://localhost:3123/storage/a", true],
    ["http://localhost:3123/storage/a?x=1#y", true],
    ["http://localhost:3123/storage/", false],
    ["http://localhost:3123/storage", false],
    ["http://localhost:3123/", false],
    ["http://localhost:3123/storage-other/a", false],
    ["http://localhost:3123/storagea", false],
    ["http://localhost:3124/storage/a", false],
    ["https://localhost:3123/storage/a", false],
    ["http://localhost/storage/a", false],
    ["http://127.0.0.1:3123/storage/a", false],
    ["http://user@localhost:3123/storage/a", false],
    ["http://user:pass@localhost:3123/storage/a", false],
    ["http://localhost:3123/other/storage/a", false],
    ["http://localhost:3123/storage/../admin", false],
    ["http://localhost:3123/storage/%2e%2e/admin", false],
    ["http://localhost:3123/storage/%2E%2E/admin", false],
    ["http://localhost:3123/storage/a%2fb", false],
    ["http://localhost:3123/storage/a%2Fb", false],
    ["http://localhost:3123/storage/a%5cb", false],
    ["http://localhost:3123/storage/a%5Cb", false],
    ["http://localhost:3123/storage/a%2eb", true],
    ["http://localhost:3123/storage/a%20b.png", true],
    ["not a url", false],
    ["", false],
    ["ftp://localhost:3123/storage/a", false],
  ])("%s -> %s", (url, expected) => {
    expect(isOwnStorageUrl(url)).toBe(expected)
  })
})

describe("isOwnStorageUrl configuration", () => {
  test("uses the configured builder address", () => {
    setEnv({ NEXT_PUBLIC_BUILDER_URL: "https://app.example.com" })

    expect(isOwnStorageUrl("https://app.example.com/storage/a.png")).toBe(true)
    expect(isOwnStorageUrl("http://localhost:3123/storage/a.png")).toBe(false)
  })

  test("accepts a builder address with a trailing slash", () => {
    setEnv({ NEXT_PUBLIC_BUILDER_URL: "https://app.example.com/" })

    expect(isOwnStorageUrl("https://app.example.com/storage/a.png")).toBe(true)
  })

  test("accepts the https form of the builder address when https is forced", () => {
    setEnv({
      FORCE_PUBLIC_HTTPS: "true",
      NEXT_PUBLIC_BUILDER_URL: "http://app.example.com",
    })

    expect(isOwnStorageUrl("https://app.example.com/storage/a.png")).toBe(true)
    expect(isOwnStorageUrl("http://app.example.com/storage/a.png")).toBe(true)
  })

  test("drops the port an https address does not show", () => {
    setEnv({
      FORCE_PUBLIC_HTTPS: "true",
      NEXT_PUBLIC_STORAGE_URL: "http://10.0.0.5:443/files",
    })

    expect(isOwnStorageUrl("https://10.0.0.5/files/a.png")).toBe(true)
  })

  test("does not accept the https form when https is not forced", () => {
    setEnv({ NEXT_PUBLIC_BUILDER_URL: "http://app.example.com" })

    expect(isOwnStorageUrl("https://app.example.com/storage/a.png")).toBe(false)
  })

  test("reads a false https flag as false", () => {
    setEnv({
      FORCE_PUBLIC_HTTPS: "false",
      NEXT_PUBLIC_BUILDER_URL: "http://app.example.com",
    })

    expect(isOwnStorageUrl("https://app.example.com/storage/a.png")).toBe(false)
  })

  test("uses the storage address, with its path", () => {
    setEnv({ NEXT_PUBLIC_STORAGE_URL: "https://cdn.example.com/files" })

    expect(isOwnStorageUrl("https://cdn.example.com/files/a.png")).toBe(true)
    expect(isOwnStorageUrl("https://cdn.example.com/a.png")).toBe(false)
    expect(isOwnStorageUrl("https://cdn.example.com/files-x/a.png")).toBe(false)
  })

  test("applies the https rule to the storage address", () => {
    setEnv({
      FORCE_PUBLIC_HTTPS: "true",
      NEXT_PUBLIC_STORAGE_URL: "http://cdn.example.com/files/",
    })

    expect(isOwnStorageUrl("https://cdn.example.com/files/a.png")).toBe(true)
  })

  test("uses the bucket of the S3 endpoint when one is set", () => {
    setEnv({ S3_BUCKET: "media", S3_ENDPOINT: "http://localhost:9000" })

    expect(isOwnStorageUrl("http://localhost:9000/media/a/b.png")).toBe(true)
    expect(isOwnStorageUrl("http://localhost:9000/other/a.png")).toBe(false)
    expect(isOwnStorageUrl("http://localhost:9000/media")).toBe(false)
    expect(isOwnStorageUrl("http://localhost:9000/mediax/a.png")).toBe(false)
  })

  test("accepts no S3 address when no endpoint is set", () => {
    setEnv({ S3_BUCKET: "media" })

    expect(isOwnStorageUrl("http://localhost:9000/media/a.png")).toBe(false)
  })

  test("accepts no S3 address when the bucket is missing", () => {
    setEnv({ S3_ENDPOINT: "http://localhost:9000" })

    expect(isOwnStorageUrl("http://localhost:9000/a.png")).toBe(false)
  })

  test("works when environment validation is skipped", () => {
    setEnv({
      NEXT_PUBLIC_BUILDER_URL: "https://app.example.com",
      SKIP_ENV_CHECK: "true",
    })

    expect(isOwnStorageUrl("https://app.example.com/storage/a.png")).toBe(true)
  })

  test("ignores an unusable configured address", () => {
    setEnv({ NEXT_PUBLIC_BUILDER_URL: "not a url" })

    expect(isOwnStorageUrl("http://localhost:3123/storage/a.png")).toBe(false)
  })

  test("reads the environment on every call", () => {
    expect(isOwnStorageUrl("https://later.example.com/storage/a.png")).toBe(
      false,
    )

    setEnv({ NEXT_PUBLIC_BUILDER_URL: "https://later.example.com" })

    expect(isOwnStorageUrl("https://later.example.com/storage/a.png")).toBe(
      true,
    )
  })
})

describe("isTrustedFileUrl", () => {
  test.each([
    ["data:image/png;base64,iVBORw0KGgo=", true],
    ["http://localhost:3123/storage/a.png", true],
    ["https://files.example/a.png", false],
    ["file:///etc/hosts", false],
    ["https://files.example/data:image/png", false],
  ])("%s -> %s", (url, expected) => {
    setEnv({})

    expect(isTrustedFileUrl(url)).toBe(expected)
  })
})
