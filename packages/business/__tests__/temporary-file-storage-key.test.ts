import { describe, expect, test } from "vitest"
import { buildDestinationName } from "../src/temporary-file/destination-name"
import { buildTemporaryFileStoragePath } from "../src/temporary-file/storage-path"

const owner = {
  workspaceId: "11",
  purpose: "metaBusinessAgentKnowledge",
  inboxId: "22",
  fileId: "33",
} as const
const PREFIX = "temporary-files/11/metaBusinessAgentKnowledge/"
const PRICE_LIST_NAME = /^Price-List-[0-9a-f]{12}\.pdf$/
const SAFE_DESTINATION_NAME = /^[A-Za-z0-9_-]+-[0-9a-f]{12}\.pdf$/

const keyFor = (fileName: string): string =>
  buildDestinationName({
    fileName,
    allowedExtensions: ["pdf", "txt"],
    unsupportedType: (allowed) => new Error(`unsupported: ${allowed}`),
  }).name

describe("buildTemporaryFileStoragePath", () => {
  test("is built from ids only, under the purpose's prefix", () => {
    expect(buildTemporaryFileStoragePath(owner)).toBe(`${PREFIX}22/33`)
  })

  test("a workspace-scoped file goes under the workspace segment", () => {
    expect(buildTemporaryFileStoragePath({ ...owner, inboxId: null })).toBe(
      `${PREFIX}workspace/33`,
    )
  })

  test.each([
    ["an id with a dot segment", { ...owner, inboxId: ".." }],
    ["an encoded dot segment", { ...owner, inboxId: "%2e%2e" }],
    ["a backslash", { ...owner, fileId: "a\\b" }],
    ["an empty id", { ...owner, inboxId: "" }],
    ["a workspace id that climbs out", { ...owner, workspaceId: ".." }],
  ])("refuses %s", (_name, unsafe) => {
    expect(() => buildTemporaryFileStoragePath(unsafe)).toThrow(
      "Unsafe temporary file storage path",
    )
  })
})

describe("buildDestinationName", () => {
  test.each([
    ["../../x.pdf"],
    ["%2e%2e/x.pdf"],
    ["a\\b.pdf"],
    ["/x.pdf"],
    [""],
  ])("refuses the path-like name %j", (fileName) => {
    expect(() => keyFor(fileName)).toThrow()
  })

  test.each([
    ["%2e%2e.pdf"],
    ["..pdf.pdf"],
    ["Price List.PDF"],
    ["báo giá tháng 5.pdf"],
    ["日本語.pdf"],
  ])("rebuilds %j from the allowlist", (fileName) => {
    expect(keyFor(fileName)).toMatch(SAFE_DESTINATION_NAME)
  })

  test("never forwards the raw name and gives each call its own suffix", () => {
    expect(keyFor("Price List.pdf")).toMatch(PRICE_LIST_NAME)
    expect(keyFor("a.pdf")).not.toBe(keyFor("a.pdf"))
  })

  test("refuses an extension outside the allowlist with the destination's error", () => {
    expect(() => keyFor("run.exe")).toThrow("unsupported: pdf, txt")
    expect(() => keyFor("noextension")).toThrow("unsupported: pdf, txt")
  })
})
