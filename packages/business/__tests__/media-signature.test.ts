import { describe, expect, test } from "vitest"
import {
  contentMatchesDeclaredType,
  detectMediaType,
  hasMediaSignature,
} from "../src/media/media-signature"

const bytes = (...values: number[]) => Buffer.from(values)
const pad = (head: Buffer) => Buffer.concat([head, Buffer.alloc(16)])
const ftyp = (brand: string) =>
  pad(Buffer.concat([bytes(0, 0, 0, 0x20), Buffer.from(`ftyp${brand}`)]))

const SAMPLES: Record<string, Buffer> = {
  "image/gif": pad(Buffer.from("GIF89a")),
  "image/jpeg": pad(bytes(0xff, 0xd8, 0xff, 0xe0)),
  "image/png": pad(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)),
  "image/webp": pad(
    Buffer.concat([
      Buffer.from("RIFF"),
      bytes(0, 0, 0, 0),
      Buffer.from("WEBP"),
    ]),
  ),
  "video/mp4": ftyp("isom"),
  "video/quicktime": ftyp("qt  "),
  "video/webm": pad(bytes(0x1a, 0x45, 0xdf, 0xa3)),
}

describe("detectMediaType", () => {
  test.each(
    Object.entries(SAMPLES),
  )("reads %s from its first bytes", (type, head) => {
    expect(detectMediaType(head)).toBe(type)
  })

  test("reads neither HTML, a Windows executable nor a HEIC picture as media", () => {
    expect(detectMediaType(pad(Buffer.from("<html><body>")))).toBeNull()
    expect(detectMediaType(pad(Buffer.from("MZ")))).toBeNull()
    expect(detectMediaType(ftyp("heic"))).toBeNull()
  })
})

describe("contentMatchesDeclaredType", () => {
  test("accepts bytes that are the declared type, whatever case or parameters it is sent with", () => {
    expect(
      contentMatchesDeclaredType("IMAGE/PNG; q=1", SAMPLES["image/png"]),
    ).toBe(true)
    expect(contentMatchesDeclaredType("image/jpg", SAMPLES["image/jpeg"])).toBe(
      true,
    )
  })

  test("refuses a declared image or video whose bytes are another type or none we know", () => {
    expect(contentMatchesDeclaredType("image/png", SAMPLES["image/jpeg"])).toBe(
      false,
    )
    expect(
      contentMatchesDeclaredType("image/jpeg", pad(Buffer.from("<html>"))),
    ).toBe(false)
    expect(contentMatchesDeclaredType("video/webm", SAMPLES["video/mp4"])).toBe(
      false,
    )
  })

  test("takes an MP4 and a QuickTime file for each other", () => {
    expect(
      contentMatchesDeclaredType("video/mp4", SAMPLES["video/quicktime"]),
    ).toBe(true)
    expect(
      contentMatchesDeclaredType("video/quicktime", SAMPLES["video/mp4"]),
    ).toBe(true)
  })

  test("does not judge a type it has no signature for", () => {
    expect(hasMediaSignature("application/pdf")).toBe(false)
    expect(
      contentMatchesDeclaredType("application/pdf", pad(Buffer.from("%PDF"))),
    ).toBe(true)
  })
})
