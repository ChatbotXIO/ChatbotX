import { describe, expect, test } from "vitest"
import { type ChannelType, channelTypes } from "../src/channel"
import { MAX_UPLOAD_FILE_BYTES } from "../src/file-upload-limit"
import {
  checkInboxAttachment,
  checkInboxMessageAttachments,
  formatInboxLimit,
  splitInboxMessage,
} from "../src/inbox-attachment-rules"

const file = (name: string, mimeType: string, size = 1000) => ({
  name,
  mimeType,
  size,
})
const jpg = file("a.jpg", "image/jpeg")
const png = file("b.png", "image/png")
const gif = file("c.gif", "image/gif")
const mp4 = file("d.mp4", "video/mp4")
const mp3 = file("e.mp3", "audio/mpeg")
const pdf = file("f.pdf", "application/pdf")

const shape = (
  channel: ChannelType,
  text: string | undefined,
  attachments: ReturnType<typeof file>[],
) =>
  splitInboxMessage(channel, { text, attachments }).map((part) =>
    [part.text, ...part.attachments.map((item) => item.name)]
      .filter(Boolean)
      .join("+"),
  )

const kindsTaken = (
  channel: ChannelType,
  kind: "message" | "comment" | "privateReply",
) =>
  [jpg, mp4, mp3, pdf]
    .filter((item) => checkInboxAttachment({ channel, kind }, item) === null)
    .map((item) => item.name)

describe("which kinds a channel takes", () => {
  test.each<[ChannelType, string[]]>([
    ["messenger", ["a.jpg", "d.mp4", "e.mp3", "f.pdf"]],
    ["instagram", ["a.jpg", "d.mp4", "e.mp3", "f.pdf"]],
    ["whatsapp", ["a.jpg", "d.mp4", "e.mp3", "f.pdf"]],
    ["telegram", ["a.jpg", "d.mp4", "e.mp3", "f.pdf"]],
    ["tiktok", ["a.jpg"]],
    ["line", ["a.jpg", "d.mp4", "e.mp3", "f.pdf"]],
    ["zalo", ["a.jpg", "f.pdf"]],
    ["zaloPersonal", ["a.jpg", "d.mp4", "e.mp3", "f.pdf"]],
    ["smtp", ["a.jpg", "d.mp4", "e.mp3", "f.pdf"]],
    ["webchat", ["a.jpg", "d.mp4", "e.mp3", "f.pdf"]],
    ["api", ["a.jpg", "d.mp4", "e.mp3", "f.pdf"]],
    ["omnichannel", ["a.jpg", "d.mp4", "e.mp3", "f.pdf"]],
    ["threads", []],
    ["voice", []],
    ["sms", []],
  ])("%s direct message", (channel, expected) => {
    expect(kindsTaken(channel, "message")).toEqual(expected)
  })

  test("only Messenger takes a picture on a public comment, and nothing else", () => {
    const takers = channelTypes.options.filter(
      (channel) => kindsTaken(channel, "comment").length > 0,
    )
    expect(takers).toEqual(["messenger"])
    expect(kindsTaken("messenger", "comment")).toEqual(["a.jpg"])
  })

  test("only Messenger and Instagram take files on a private reply", () => {
    const takers = channelTypes.options.filter(
      (channel) => kindsTaken(channel, "privateReply").length > 0,
    )
    expect([...takers].sort()).toEqual(["instagram", "messenger"])
  })
})

describe("checkInboxAttachment", () => {
  const target = { channel: "zalo", kind: "message" } as const

  test("names the file and the limit when it is too large", () => {
    expect(checkInboxAttachment(target, { ...pdf, size: 5_000_001 })).toEqual({
      reason: "fileTooLarge",
      fileName: "f.pdf",
      maxBytes: 5_000_000,
    })
    expect(checkInboxAttachment(target, { ...pdf, size: 5_000_000 })).toBeNull()
  })

  test("judges an SVG as a file, not as an image", () => {
    const svg = file("logo.svg", "image/svg+xml")

    expect(
      checkInboxAttachment({ channel: "whatsapp", kind: "message" }, svg),
    ).toBeNull()
    expect(checkInboxAttachment(target, svg)).toMatchObject({
      reason: "formatNotSupported",
      fileName: "logo.svg",
      formats: ["pdf", "doc", "docx", "csv"],
    })
  })

  test("refuses a document format the channel does not take", () => {
    expect(
      checkInboxAttachment(target, file("prices.xlsx", "application/zip")),
    ).toMatchObject({ reason: "formatNotSupported", fileName: "prices.xlsx" })
    expect(
      checkInboxAttachment(
        target,
        file("LIST.CSV", "application/vnd.ms-excel"),
      ),
    ).toBeNull()
    expect(
      checkInboxAttachment(target, file("pdf", "application/pdf")),
    ).toMatchObject({ reason: "formatNotSupported" })
  })

  test("never allows more than the upload limit", () => {
    for (const channel of channelTypes.options) {
      for (const item of [jpg, mp4, mp3, pdf]) {
        expect(
          checkInboxAttachment(
            { channel, kind: "message" },
            { ...item, size: MAX_UPLOAD_FILE_BYTES + 1 },
          ),
        ).not.toBeNull()
      }
    }
  })
})

describe("splitInboxMessage", () => {
  const mixed = [pdf, jpg, mp4, png]

  test.each<[ChannelType, string[]]>([
    ["messenger", ["hi", "a.jpg+b.png", "f.pdf", "d.mp4"]],
    ["instagram", ["hi", "a.jpg+b.png", "f.pdf", "d.mp4"]],
    ["telegram", ["hi", "a.jpg+b.png", "f.pdf", "d.mp4"]],
    ["whatsapp", ["hi", "f.pdf", "a.jpg", "d.mp4", "b.png"]],
    ["tiktok", ["hi", "f.pdf", "a.jpg", "d.mp4", "b.png"]],
    ["zalo", ["hi", "f.pdf", "a.jpg", "d.mp4", "b.png"]],
    ["zaloPersonal", ["hi", "f.pdf", "a.jpg", "d.mp4", "b.png"]],
    ["line", ["hi+f.pdf+a.jpg+d.mp4+b.png"]],
    ["smtp", ["hi+f.pdf+a.jpg+d.mp4+b.png"]],
    ["webchat", ["hi+f.pdf+a.jpg+d.mp4+b.png"]],
    ["api", ["hi+f.pdf+a.jpg+d.mp4+b.png"]],
  ])("%s", (channel, expected) => {
    expect(shape(channel, "hi", mixed)).toEqual(expected)
  })

  test("Telegram captions a single image even when other files follow", () => {
    expect(shape("telegram", "hi", [pdf, jpg])).toEqual(["hi+a.jpg", "f.pdf"])
    expect(shape("telegram", "hi", [jpg])).toEqual(["hi+a.jpg"])
  })

  test("Zalo personal albums neighbouring images only, and a GIF goes alone", () => {
    expect(shape("zaloPersonal", "hi", [jpg, png, gif, jpg, png, pdf])).toEqual(
      ["hi", "a.jpg+b.png", "c.gif", "a.jpg+b.png", "f.pdf"],
    )
  })

  test("text alone and files alone", () => {
    expect(shape("messenger", "hi", [])).toEqual(["hi"])
    expect(shape("messenger", undefined, [jpg, pdf])).toEqual([
      "a.jpg",
      "f.pdf",
    ])
  })
})

describe("checkInboxMessageAttachments", () => {
  const images = (count: number) => Array.from({ length: count }, () => jpg)

  test("a private reply is a single delivery", () => {
    const target = { channel: "messenger", kind: "privateReply" } as const
    const check = (text: string | undefined, files: typeof mixedFiles) =>
      checkInboxMessageAttachments(target, { text, attachments: files })
    const mixedFiles = [jpg, pdf]

    expect(check(undefined, [jpg, png])).toBeNull()
    expect(check(undefined, [pdf])).toBeNull()
    expect(check("hi", [])).toBeNull()
    expect(check("hi", [jpg])).toEqual({ reason: "singleMessageOnly" })
    expect(check(undefined, mixedFiles)).toEqual({
      reason: "singleMessageOnly",
    })
  })

  test("TikTok takes ten messages at most, the text included", () => {
    const target = { channel: "tiktok", kind: "message" } as const
    expect(
      checkInboxMessageAttachments(target, { attachments: images(10) }),
    ).toBeNull()
    expect(
      checkInboxMessageAttachments(target, {
        text: "hi",
        attachments: images(9),
      }),
    ).toBeNull()
    expect(
      checkInboxMessageAttachments(target, {
        text: "hi",
        attachments: images(10),
      }),
    ).toEqual({ reason: "tooManyMessages", max: 10 })
  })

  test("one picture on a Messenger comment, with or without text", () => {
    const target = { channel: "messenger", kind: "comment" } as const
    expect(
      checkInboxMessageAttachments(target, { text: "hi", attachments: [jpg] }),
    ).toBeNull()
    expect(
      checkInboxMessageAttachments(target, { attachments: images(2) }),
    ).toEqual({ reason: "tooManyAttachments", max: 1 })
  })

  test("eleven files are too many everywhere", () => {
    expect(
      checkInboxMessageAttachments(
        { channel: "smtp", kind: "message" },
        { attachments: images(11) },
      ),
    ).toEqual({ reason: "tooManyAttachments", max: 10 })
  })
})

describe("size and format limits per channel", () => {
  const MB = 1_000_000
  const direct = (channel: ChannelType) =>
    ({ channel, kind: "message" }) as const
  const sized = (item: ReturnType<typeof file>, size: number) => ({
    ...item,
    size,
  })

  test.each<[ChannelType, ReturnType<typeof file>, number]>([
    ["messenger", jpg, 25 * MB],
    ["messenger", mp4, 25 * MB],
    ["messenger", pdf, 25 * MB],
    ["instagram", jpg, 8 * MB],
    ["instagram", mp4, 25 * MB],
    ["instagram", pdf, 25 * MB],
    ["whatsapp", jpg, 5 * MB],
    ["whatsapp", mp4, 16 * MB],
    ["whatsapp", mp3, 16 * MB],
    ["telegram", jpg, 5 * MB],
    ["telegram", mp4, 20 * MB],
    ["telegram", pdf, 20 * MB],
    ["tiktok", jpg, 3 * MB],
    ["zalo", jpg, 1 * MB],
    ["zalo", gif, 5 * MB],
    ["zalo", pdf, 5 * MB],
    ["zaloPersonal", jpg, 25 * MB],
    ["zaloPersonal", pdf, 25 * MB],
    ["line", jpg, 40 * MB],
  ])("%s takes a %s up to its limit and refuses one byte more", (channel, item, limit) => {
    expect(checkInboxAttachment(direct(channel), sized(item, limit))).toBeNull()
    expect(
      checkInboxAttachment(direct(channel), sized(item, limit + 1)),
    ).toEqual({ reason: "fileTooLarge", fileName: item.name, maxBytes: limit })
  })

  test("a refused image is never shrunk or converted: the refusal names the file and the limit", () => {
    expect(
      checkInboxAttachment(
        direct("zalo"),
        sized(file("shot.png", "image/png"), 2_400_000),
      ),
    ).toEqual({ reason: "fileTooLarge", fileName: "shot.png", maxBytes: MB })
  })

  test.each<[ChannelType, ReturnType<typeof file>]>([
    ["whatsapp", gif],
    ["whatsapp", file("a.webp", "image/webp")],
    ["tiktok", gif],
    ["tiktok", file("a.webp", "image/webp")],
    ["instagram", file("a.webp", "image/webp")],
    ["zalo", file("a.webp", "image/webp")],
  ])("%s refuses the format of %s", (channel, item) => {
    expect(checkInboxAttachment(direct(channel), item)).toMatchObject({
      reason: "formatNotSupported",
      fileName: item.name,
    })
  })

  test("formats a channel takes", () => {
    expect(checkInboxAttachment(direct("instagram"), gif)).toBeNull()
    expect(checkInboxAttachment(direct("zalo"), gif)).toBeNull()
    expect(
      checkInboxAttachment(direct("messenger"), file("a.webp", "image/webp")),
    ).toBeNull()
    expect(
      checkInboxAttachment(direct("whatsapp"), file("a.jpg", "image/jpg")),
    ).toBeNull()
  })

  test("Telegram takes only PDF and ZIP documents, as the Bot API says for files sent by URL", () => {
    expect(checkInboxAttachment(direct("telegram"), pdf)).toBeNull()
    expect(
      checkInboxAttachment(
        direct("telegram"),
        file("a.zip", "application/zip"),
      ),
    ).toBeNull()
    expect(
      checkInboxAttachment(
        direct("telegram"),
        file("a.docx", "application/msword"),
      ),
    ).toMatchObject({ reason: "formatNotSupported", formats: ["pdf", "zip"] })
  })

  test("Instagram takes PDF as its only document", () => {
    expect(
      checkInboxAttachment(
        direct("instagram"),
        file("a.docx", "application/msword"),
      ),
    ).toMatchObject({ reason: "formatNotSupported", formats: ["pdf"] })
  })
})

describe("formatInboxLimit", () => {
  test.each<[number, string]>([
    [1_000_000, "1 MB"],
    [5_000_000, "5 MB"],
    [8_500_000, "8.5 MB"],
    [MAX_UPLOAD_FILE_BYTES, "50 MB"],
  ])("%d bytes reads %s", (bytes, expected) => {
    expect(formatInboxLimit(bytes)).toBe(expected)
  })
})
