// @vitest-environment node
import { describe, expect, test } from "vitest"
import {
  createConnectLinkBundleRequest,
  getConnectLinkBundleRequest,
  listConnectLinkBundleAccountsRequest,
  listConnectLinkBundlesRequest,
  rotateConnectLinkBundleRequest,
  updateConnectLinkBundleRequest,
} from "../src/features/connect-links/schema/bundle-request"

describe("createConnectLinkBundleRequest", () => {
  test("every field is optional and a name is trimmed", () => {
    expect(
      createConnectLinkBundleRequest.parse({ name: "  Spring  " }),
    ).toEqual({ name: "Spring" })
    expect(createConnectLinkBundleRequest.parse({})).toEqual({})
  })

  test.each([
    ["empty providers", { providers: [] }],
    ["a provider that is not a channel type", { providers: ["myspace"] }],
    ["a name over 80 characters", { name: "x".repeat(81) }],
    ["zero days", { expiresInDays: 0 }],
    ["more than 30 days", { expiresInDays: 31 }],
    ["fractional days", { expiresInDays: 1.5 }],
  ])("rejects %s", (_name, body) => {
    expect(createConnectLinkBundleRequest.safeParse(body).success).toBe(false)
  })

  test("accepts null days (until turned off) and the 80 character boundary", () => {
    expect(
      createConnectLinkBundleRequest.safeParse({
        expiresInDays: null,
        name: "x".repeat(80),
      }).success,
    ).toBe(true)
  })
})

describe("updateConnectLinkBundleRequest", () => {
  test("needs the revision the caller read", () => {
    expect(updateConnectLinkBundleRequest.safeParse({ id: "11" }).success).toBe(
      false,
    )
    expect(
      updateConnectLinkBundleRequest.safeParse({
        id: "11",
        expectedRevision: 0,
      }).success,
    ).toBe(false)
  })

  test("rejects an empty channel list", () => {
    expect(
      updateConnectLinkBundleRequest.safeParse({
        id: "11",
        providers: [],
        expectedRevision: 1,
      }).success,
    ).toBe(false)
  })
})

describe("list requests", () => {
  test("limit is 1 to 100 and defaults to 25; status must be a known state", () => {
    expect(listConnectLinkBundlesRequest.parse({}).limit).toBe(25)
    expect(listConnectLinkBundlesRequest.safeParse({ limit: 0 }).success).toBe(
      false,
    )
    expect(
      listConnectLinkBundlesRequest.safeParse({ limit: 101 }).success,
    ).toBe(false)
    expect(
      listConnectLinkBundlesRequest.safeParse({ status: "deleted" }).success,
    ).toBe(false)
  })

  test("an accounts cursor is a 64-bit id, so a tampered one never reaches the database", () => {
    for (const cursor of [
      "12; drop",
      "9223372036854775808",
      "99999999999999999999",
    ]) {
      expect(
        listConnectLinkBundleAccountsRequest.safeParse({ id: "11", cursor })
          .success,
      ).toBe(false)
    }
    expect(
      listConnectLinkBundleAccountsRequest.safeParse({
        id: "11",
        cursor: "9223372036854775807",
      }).success,
    ).toBe(true)
  })
})

describe("link ids", () => {
  test.each([
    ["get", getConnectLinkBundleRequest, {}],
    ["rotate", rotateConnectLinkBundleRequest, { expectedRevision: 1 }],
    [
      "update",
      updateConnectLinkBundleRequest,
      { expectedRevision: 1, name: "x" },
    ],
    ["accounts", listConnectLinkBundleAccountsRequest, {}],
  ])("%s accepts a 64-bit id and rejects anything else with a validation error", (_name, schema, rest) => {
    expect(
      schema.safeParse({ id: "9223372036854775807", ...rest }).success,
    ).toBe(true)
    for (const id of [
      "b1",
      "",
      "-1",
      "1.5",
      "9223372036854775808",
      "99999999999999999999",
    ]) {
      expect(schema.safeParse({ id, ...rest }).success).toBe(false)
    }
  })
})
