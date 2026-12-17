import { describe, expect, test } from "vitest"
import {
  processStreamingText,
  processTextForImagesAndLinks,
  toDedupedStepTextStream,
  toFinalStepTextStream,
  toStepSeparatedTextStream,
} from "../src/core/stream"

function streamParts(parts: { type: string; text?: string }[]) {
  return ReadableStream.from(parts)
}

async function collect(stream: AsyncIterable<string>) {
  let text = ""
  for await (const delta of stream) {
    text += delta
  }
  return text
}

describe("stream text processing", () => {
  test("keeps image URLs at their text position", () => {
    const parts = processTextForImagesAndLinks(
      [
        "1. *Áo sơ mi nam*",
        "- *Giá:* 340.000đ",
        "https://cdn.example.com/white-shirt.jpg",
        "",
        "2. *Áo thun Navy*",
        "- *Giá:* 230.000đ",
        "https://cdn.example.com/navy-shirt.png",
      ].join("\n"),
    )

    expect(parts).toEqual([
      "1. Áo sơ mi nam\n- Giá: 340.000đ",
      "https://cdn.example.com/white-shirt.jpg",
      "2. Áo thun Navy\n- Giá: 230.000đ",
      "https://cdn.example.com/navy-shirt.png",
    ])
  })

  test("removes markdown emphasis from text parts", () => {
    const parts = processTextForImagesAndLinks(
      "1. **Áo sơ mi nam**\n- *Giá:* 340.000đ",
    )

    expect(parts).toEqual(["1. Áo sơ mi nam\n- Giá: 340.000đ"])
  })

  test("separates text written before and after a tool call", async () => {
    const stream = toStepSeparatedTextStream(
      streamParts([
        { type: "start-step" },
        { type: "text-delta", text: "I'll record your refund request." },
        { type: "tool-call" },
        { type: "tool-result" },
        { type: "finish-step" },
        { type: "start-step" },
        { type: "text-delta", text: "I've noted" },
        { type: "text-delta", text: " your refund request." },
        { type: "finish-step" },
      ]),
    )
    const segments: string[] = []

    const { fullText } = await processStreamingText(stream, (segment) => {
      segments.push(segment)
      return Promise.resolve()
    })

    expect(fullText).toBe(
      "I'll record your refund request.\n\nI've noted your refund request.",
    )
    expect(segments).toEqual([
      "I'll record your refund request.",
      "I've noted your refund request.",
    ])
  })

  test("adds no break when only one step has text", async () => {
    const text = await collect(
      toStepSeparatedTextStream(
        streamParts([
          { type: "start-step" },
          { type: "tool-call" },
          { type: "finish-step" },
          { type: "start-step" },
          { type: "text-delta", text: "Your order ships " },
          { type: "text-delta", text: "tomorrow." },
          { type: "finish-step" },
          { type: "start-step" },
          { type: "finish-step" },
        ]),
      ),
    )

    expect(text).toBe("Your order ships tomorrow.")
  })

  test("sends text written before a tool call only after the tool ran", async () => {
    const events: string[] = []
    const runTool = () => {
      events.push("tool executed")
      return Promise.resolve()
    }
    async function* parts() {
      yield { type: "start-step" }
      yield { type: "text-delta", text: "Checking.\n\nOne moment" }
      await runTool()
      yield { type: "tool-result" }
      yield { type: "finish-step" }
      yield { type: "start-step" }
      yield { type: "text-delta", text: "Done." }
      events.push("next step text")
      yield { type: "finish-step" }
    }

    await processStreamingText(
      toStepSeparatedTextStream(parts()),
      (segment) => {
        events.push(`send: ${segment}`)
        return Promise.resolve()
      },
    )

    expect(events).toEqual([
      "send: Checking.",
      "tool executed",
      "send: One moment",
      "next step text",
      "send: Done.",
    ])
  })
})

describe("toFinalStepTextStream", () => {
  test("drops prose written before a tool call", async () => {
    const text = await collect(
      toFinalStepTextStream(
        streamParts([
          { type: "start-step" },
          { type: "text-delta", text: "I'll analyze your image." },
          { type: "tool-call" },
          { type: "tool-result" },
          { type: "finish-step" },
          { type: "start-step" },
          { type: "text-delta", text: '{"messages":' },
          { type: "text-delta", text: "[]}" },
          { type: "finish-step" },
        ]),
      ),
    )

    expect(text).toBe('{"messages":[]}')
  })

  test("returns the whole text when the model never calls a tool", async () => {
    const text = await collect(
      toFinalStepTextStream(
        streamParts([
          { type: "start-step" },
          { type: "text-delta", text: "Hello " },
          { type: "text-delta", text: "there." },
          { type: "finish-step" },
        ]),
      ),
    )

    expect(text).toBe("Hello there.")
  })

  test("yields nothing when the final step has no text", async () => {
    const text = await collect(
      toFinalStepTextStream(
        streamParts([
          { type: "start-step" },
          { type: "text-delta", text: "Let me check." },
          { type: "tool-call" },
          { type: "finish-step" },
          { type: "start-step" },
          { type: "finish-step" },
        ]),
      ),
    )

    expect(text).toBe("")
  })
})

describe("toDedupedStepTextStream", () => {
  const answer = "Dạ em chưa có thông số công bố chính xác của mẫu đèn này ạ."
  const steps = (texts: string[]) =>
    streamParts(
      texts.flatMap((text) => [
        { type: "start-step" },
        { type: "text-delta", text },
        { type: "finish-step" },
      ]),
    )
  async function messages(texts: string[]) {
    const out: string[] = []
    await processStreamingText(
      toDedupedStepTextStream(steps(texts)),
      (_segment, parts) => {
        out.push(...parts)
        return Promise.resolve()
      },
    )
    return out
  }

  test("drops a later step that repeats an earlier step", async () => {
    expect(await messages([answer, answer])).toEqual([answer])
  })

  test("drops only the repeated paragraph", async () => {
    expect(
      await messages([
        answer,
        `${answer.toUpperCase()}\n\nAnh cần gì thêm không ạ?`,
      ]),
    ).toEqual([answer, "Anh cần gì thêm không ạ?"])
  })

  test("keeps different text across steps", async () => {
    expect(
      await messages([
        "Em lưu thông tin của anh nhé.",
        "Pin dùng khoảng 4–5 giờ ạ.",
      ]),
    ).toEqual(["Em lưu thông tin của anh nhé.", "Pin dùng khoảng 4–5 giờ ạ."])
  })

  test("keeps short repeated text", async () => {
    expect(await messages(["Dạ ạ", "Dạ ạ"])).toEqual(["Dạ ạ", "Dạ ạ"])
  })

  test("keeps repeated URLs", async () => {
    const url = "https://cdn.example.com/a-very-long-image-name.jpg"
    expect(await messages([url, url])).toEqual([url, url])
  })

  test("keeps repeats inside a single step", async () => {
    expect(await messages([`${answer}\n\n${answer}`])).toEqual([answer, answer])
  })

  test("single step is unchanged", async () => {
    expect(await messages([answer])).toEqual([answer])
  })
})
