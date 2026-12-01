import { describe, expect, test } from "vitest"
import { parseMetaBusinessAgentChannel } from "../src/channel"

describe("Meta Business Agent channels", () => {
  test.each([
    ["whatsapp", "whatsapp"],
    ["messenger", null],
    ["instagram", null],
    ["", null],
    [null, null],
    [undefined, null],
  ])("parse %s -> %s", (input, expected) => {
    expect(parseMetaBusinessAgentChannel(input)).toBe(expected)
  })
})
