import { describe, expect, test } from "vitest"
import {
  buildUpdateTagPayload,
  isEmptyUpdateTagPayload,
} from "@/features/tags/lib/update-tag-payload"
import { updateTagSchema } from "@/features/tags/schema/action"
import { parseTagPositionInput } from "@/features/tags/tag-position-field"

describe("buildUpdateTagPayload", () => {
  const values = { name: "VIP", color: "#112233" }

  test("sends only the dirty fields", () => {
    expect(
      buildUpdateTagPayload({
        values,
        dirtyFields: { color: true },
        isLocked: false,
      }),
    ).toEqual({ color: "#112233" })
    expect(
      buildUpdateTagPayload({
        values,
        dirtyFields: { name: true },
        isLocked: false,
      }),
    ).toEqual({ name: "VIP" })
    expect(
      buildUpdateTagPayload({
        values,
        dirtyFields: { name: true, color: true },
        isLocked: false,
      }),
    ).toEqual({ name: "VIP", color: "#112233" })
  })

  test("a cleared color is sent as null, an untouched one is omitted", () => {
    expect(
      buildUpdateTagPayload({
        values: { name: "VIP", color: null },
        dirtyFields: { color: true },
        isLocked: false,
      }),
    ).toEqual({ color: null })
    expect(
      buildUpdateTagPayload({ values, dirtyFields: {}, isLocked: false }),
    ).toEqual({})
  })

  test("a View-only copy never sends the name, even if it looks dirty", () => {
    expect(
      buildUpdateTagPayload({
        values,
        dirtyFields: { name: true, color: true },
        isLocked: true,
      }),
    ).toEqual({ color: "#112233" })
  })

  test("sends a changed position, a cleared one as null, and stays editable on a View-only copy", () => {
    expect(
      buildUpdateTagPayload({
        values: { ...values, position: 3 },
        dirtyFields: { position: true },
        isLocked: true,
      }),
    ).toEqual({ position: 3 })
    expect(
      buildUpdateTagPayload({
        values: { ...values, position: null },
        dirtyFields: { position: true },
        isLocked: false,
      }),
    ).toEqual({ position: null })
    expect(
      buildUpdateTagPayload({
        values: { ...values, position: 3 },
        dirtyFields: {},
        isLocked: false,
      }),
    ).toEqual({})
  })
})

describe("isEmptyUpdateTagPayload", () => {
  test("is true only when no field is set", () => {
    expect(isEmptyUpdateTagPayload({})).toBe(true)
    expect(isEmptyUpdateTagPayload({ color: null })).toBe(false)
    expect(isEmptyUpdateTagPayload({ name: "a" })).toBe(false)
    expect(isEmptyUpdateTagPayload({ position: null })).toBe(false)
  })
})

describe("tag position input", () => {
  test("an empty box is no position, a number is kept", () => {
    expect(parseTagPositionInput("")).toBeNull()
    expect(parseTagPositionInput("  ")).toBeNull()
    expect(parseTagPositionInput("4")).toBe(4)
  })

  test("the schema takes a whole number from 1 or null, nothing else", () => {
    expect(updateTagSchema.safeParse({ position: 1 }).success).toBe(true)
    expect(updateTagSchema.safeParse({ position: null }).success).toBe(true)
    expect(updateTagSchema.safeParse({ position: 0 }).success).toBe(false)
    expect(updateTagSchema.safeParse({ position: 1.5 }).success).toBe(false)
  })
})
