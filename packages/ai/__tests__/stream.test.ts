import { describe, expect, test } from "vitest"
import {
  collapseDoubledParagraph,
  processStreamingText,
  processTextForImagesAndLinks,
  stripLeakedActionCall,
  toDedupedStepTextStream,
  toFinalStepTextStream,
  toStepSeparatedTextStream,
} from "../src/core/stream"

type TestPart = {
  type: string
  text?: string
  providerMetadata?: Record<string, unknown>
}

function streamParts(parts: TestPart[]) {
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

describe("collapseDoubledParagraph", () => {
  const julo =
    "Dạ em chưa có thông số kiểm chứng chính xác về tầm chiếu xa của đèn LUMEN trong dữ liệu hiện tại ạ. Nếu anh muốn, em có thể nhờ người hỗ trợ kiểm tra lại thông số chuẩn cho mình."

  test("cuts S+S joined with no whitespace back to S", () => {
    expect(collapseDoubledParagraph(`${julo}${julo}`)).toBe(julo)
  })

  test("cuts S+S joined with one space or a line break", () => {
    expect(collapseDoubledParagraph(`${julo} ${julo}`)).toBe(julo)
    expect(collapseDoubledParagraph(`${julo}\n${julo}`)).toBe(julo)
  })

  test("ignores case and trailing punctuation of the repeat", () => {
    expect(collapseDoubledParagraph(`${julo}${julo.toUpperCase()}`)).toBe(julo)
  })

  test("keeps a paragraph that is not an exact repeat", () => {
    const text = `${julo} Anh cần em hỗ trợ thêm gì nữa không ạ?`
    expect(collapseDoubledParagraph(text)).toBe(text)
    expect(collapseDoubledParagraph(julo)).toBe(julo)
  })

  test("keeps short repeats and repeats with a URL", () => {
    expect(collapseDoubledParagraph("Dạ ạ Dạ ạ")).toBe("Dạ ạ Dạ ạ")
    const withUrl =
      "Xem video https://cdn.example.com/video-test-den.mp4 nhé anh"
    expect(collapseDoubledParagraph(`${withUrl}${withUrl}`)).toBe(
      `${withUrl}${withUrl}`,
    )
  })
})

describe("toDedupedStepTextStream with two text parts in one step", () => {
  const julo =
    "Dạ em chưa có thông số kiểm chứng chính xác về tầm chiếu xa của đèn LUMEN trong dữ liệu hiện tại ạ. Nếu anh muốn, em có thể nhờ người hỗ trợ kiểm tra lại thông số chuẩn cho mình."

  async function run(parts: TestPart[]) {
    const out: string[] = []
    const reports: {
      collapsedParagraphs: string[]
      commentaryParts: string[]
    }[] = []
    const { fullText } = await processStreamingText(
      toDedupedStepTextStream(streamParts(parts), {
        onStep: (report) => reports.push(report),
      }),
      (_segment, sent) => {
        out.push(...sent)
        return Promise.resolve()
      },
    )
    return { out, fullText, reports }
  }

  test("sends S once when one step writes it twice, streamed in deltas", async () => {
    const { out, fullText, reports } = await run([
      { type: "start-step" },
      { type: "text-delta", text: julo.slice(0, 60) },
      { type: "text-delta", text: julo.slice(60) },
      { type: "text-delta", text: julo },
      { type: "finish-step" },
    ])
    expect(out).toEqual([julo])
    expect(fullText).toBe(julo)
    expect(reports[0]?.collapsedParagraphs).toHaveLength(1)
  })

  test("collapses a doubled paragraph in a later step too", async () => {
    const { out } = await run([
      { type: "start-step" },
      { type: "text-delta", text: "Em tra giúp anh nhé." },
      { type: "finish-step" },
      { type: "start-step" },
      { type: "text-delta", text: `${julo}${julo}` },
      { type: "finish-step" },
    ])
    expect(out).toEqual(["Em tra giúp anh nhé.", julo])
  })

  test("a doubled first step followed by the same text in step 2 sends S once", async () => {
    const { out } = await run([
      { type: "start-step" },
      { type: "text-delta", text: `${julo}${julo}` },
      { type: "finish-step" },
      { type: "start-step" },
      { type: "text-delta", text: julo },
      { type: "finish-step" },
    ])
    expect(out).toEqual([julo])
  })

  test("keeps several paragraphs of the first step in order", async () => {
    const { out } = await run([
      { type: "start-step" },
      {
        type: "text-delta",
        text: "Đoạn một khá dài để qua ngưỡng hai mươi.\n\nĐoạn",
      },
      { type: "text-delta", text: " hai cũng khá dài để qua ngưỡng." },
      { type: "finish-step" },
    ])
    expect(out).toEqual([
      "Đoạn một khá dài để qua ngưỡng hai mươi.",
      "Đoạn hai cũng khá dài để qua ngưỡng.",
    ])
  })
})

describe("toDedupedStepTextStream with OpenAI text part phases", () => {
  const julo =
    "Dạ em chưa có thông số kiểm chứng chính xác về tầm chiếu xa của đèn LUMEN trong dữ liệu hiện tại ạ. Nếu anh muốn, em có thể nhờ người hỗ trợ kiểm tra lại thông số chuẩn cho mình."

  const textPart = (id: string, phase: string, text: string): TestPart[] => [
    {
      type: "text-start",
      providerMetadata: { openai: { itemId: id, phase } },
    },
    { type: "text-delta", text },
    { type: "text-end", providerMetadata: { openai: { itemId: id, phase } } },
  ]

  async function run(parts: TestPart[]) {
    const out: string[] = []
    const reports: {
      collapsedParagraphs: string[]
      commentaryParts: string[]
      droppedParagraphs: string[]
    }[] = []
    await processStreamingText(
      toDedupedStepTextStream(streamParts(parts), {
        onStep: (report) => reports.push(report),
      }),
      (_segment, sent) => {
        out.push(...sent)
        return Promise.resolve()
      },
    )
    return { out, reports }
  }

  test("drops a commentary draft that the final answer repeats", async () => {
    const { out, reports } = await run([
      { type: "start-step" },
      ...textPart("m1", "commentary", julo),
      ...textPart("m2", "final_answer", julo),
      { type: "finish-step" },
    ])
    expect(out).toEqual([julo])
    expect(reports[0]?.commentaryParts).toEqual([julo])
  })

  test("drops tool arguments the model wrote as commentary text", async () => {
    const { out } = await run([
      { type: "start-step" },
      ...textPart(
        "m1",
        "commentary",
        '{"matches":[{"ruleId":"julo-rule-10"}]}',
      ),
      ...textPart("m2", "final_answer", julo),
      { type: "finish-step" },
    ])
    expect(out).toEqual([julo])
  })

  test("keeps a commentary part when the step has no answer part", async () => {
    const { out } = await run([
      { type: "start-step" },
      ...textPart("m1", "commentary", julo),
      { type: "finish-step" },
    ])
    expect(out).toEqual([julo])
  })

  test("drops a second answer part that repeats the first", async () => {
    const { out, reports } = await run([
      { type: "start-step" },
      ...textPart("m1", "final_answer", julo),
      ...textPart("m2", "final_answer", julo),
      { type: "finish-step" },
    ])
    expect(out).toEqual([julo])
    expect(reports[0]?.droppedParagraphs).toEqual([julo])
  })

  test("keeps two different answer parts as separate paragraphs", async () => {
    const { out } = await run([
      { type: "start-step" },
      ...textPart(
        "m1",
        "final_answer",
        "Đoạn một khá dài để qua ngưỡng hai mươi.",
      ),
      ...textPart("m2", "final_answer", "Đoạn hai cũng khá dài để qua ngưỡng."),
      { type: "finish-step" },
    ])
    expect(out).toEqual([
      "Đoạn một khá dài để qua ngưỡng hai mươi.",
      "Đoạn hai cũng khá dài để qua ngưỡng.",
    ])
  })

  test("a later step repeating the answer is still dropped", async () => {
    const { out } = await run([
      { type: "start-step" },
      ...textPart("m1", "final_answer", julo),
      { type: "finish-step" },
      { type: "start-step" },
      ...textPart("m2", "final_answer", julo),
      { type: "finish-step" },
    ])
    expect(out).toEqual([julo])
  })
})

describe("stripLeakedActionCall", () => {
  const reply = "Dạ đèn này độ sáng công bố 1.800 lumen ạ."
  const call = '{"matches":[{"ruleId":"julo-rule-10"}]}'

  test("cuts the tool arguments glued to the reply", () => {
    expect(stripLeakedActionCall(`${call}${reply}`)).toBe(reply)
    expect(stripLeakedActionCall(`  ${call}\n${reply}`)).toBe(reply)
  })

  test("accepts several matches and extra keys inside a match", () => {
    const multi =
      '{"matches":[{"ruleId":"a","values":{"x":"}"}},{"ruleId":"b"}]}'
    expect(stripLeakedActionCall(`${multi}${reply}`)).toBe(reply)
  })

  test("returns empty when the paragraph is only the tool arguments", () => {
    expect(stripLeakedActionCall(call)).toBe("")
  })

  test("leaves other JSON and mid-reply JSON alone", () => {
    for (const text of [
      `${reply} ${call}`,
      '{"matches":[]}Dạ vâng ạ',
      '{"matches":[{"id":"a"}]}Dạ vâng ạ',
      '{"matches":[{"ruleId":"a"}],"x":1}Dạ vâng ạ',
      '{"price":1}Dạ vâng ạ',
      '{"matches":[{"ruleId":"a"}',
      "Dạ vâng ạ",
    ]) {
      expect(stripLeakedActionCall(text)).toBe(text)
    }
  })
})

describe("toDedupedStepTextStream with leaked action arguments", () => {
  const reply =
    "Dạ em cần biết đúng mẫu đèn nào ạ, mình gửi tên hoặc ảnh sản phẩm giúp em nhé."
  const call = '{"matches":[{"ruleId":"julo-rule-1"}]}'

  test("strips the JSON and still collapses the doubled reply", async () => {
    const out: string[] = []
    const leaked: string[][] = []
    await processStreamingText(
      toDedupedStepTextStream(
        streamParts([
          { type: "start-step" },
          { type: "text-delta", text: `${call}${reply}${reply}` },
          { type: "finish-step" },
        ]),
        { onStep: (report) => leaked.push(report.leakedActionCalls) },
      ),
      (_segment, sent) => {
        out.push(...sent)
        return Promise.resolve()
      },
    )
    expect(out).toEqual([reply])
    expect(leaked[0]).toHaveLength(1)
  })
})
