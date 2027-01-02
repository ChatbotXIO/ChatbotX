import { describe, expect, it } from "vitest"
import { stripReferenceMarkers } from "../src/partials/conversation-intelligence"

describe("stripReferenceMarkers", () => {
  it("removes message ids a model wrote into prose", () => {
    expect(stripReferenceMarkers("Gửi mã vận đơn [m3, m4]")).toBe(
      "Gửi mã vận đơn",
    )
    expect(stripReferenceMarkers("Refund requested [m1]. Agent agreed.")).toBe(
      "Refund requested. Agent agreed.",
    )
    expect(stripReferenceMarkers("Follow up tomorrow [m3")).toBe(
      "Follow up tomorrow",
    )
    expect(
      stripReferenceMarkers("Khách chấp nhận chờ. Nguồn: m1, m2, m3, m4, m5."),
    ).toBe("Khách chấp nhận chờ.")
    expect(stripReferenceMarkers("Refund agreed (m4, m5) today")).toBe(
      "Refund agreed today",
    )
    expect(stripReferenceMarkers("Asked twice m2, m6")).toBe("Asked twice")
    expect(
      stripReferenceMarkers(
        "Khách hỏi giá ở m1 và nhắc lại ở m3, m4 nhưng không có phản hồi.",
      ),
    ).toBe("Khách hỏi giá và nhắc lại nhưng không có phản hồi.")
    expect(stripReferenceMarkers("Asked in m2 and m5, still open")).toBe(
      "Asked, still open",
    )
  })

  it("keeps a text that is nothing but a label and a unit or code", () => {
    expect(stripReferenceMarkers("Kho: m12")).toBe("Kho: m12")
    expect(stripReferenceMarkers({ title: "Diện tích: m2" })).toEqual({
      title: "Diện tích: m2",
    })
  })

  it.each([
    ["letters", "a".repeat(6000)],
    ["short words", "ab ".repeat(2000)],
    ["spaces", `a${" ".repeat(5990)}b`],
    ["a reference list", `${"m1,m2,".repeat(400)}${" ".repeat(3000)}x`],
  ])("scans a long run of %s in linear time", (_name, text) => {
    const start = performance.now()
    stripReferenceMarkers(text)
    // The nested quantifier took minutes here; this takes milliseconds.
    expect(performance.now() - start).toBeLessThan(1000)
  })

  it("keeps ordinary brackets and the refs themselves", () => {
    expect(stripReferenceMarkers("Size [M] fits")).toBe("Size [M] fits")
    expect(stripReferenceMarkers("Tank holds 50 m3")).toBe("Tank holds 50 m3")
    expect(stripReferenceMarkers("Model m3 is in stock")).toBe(
      "Model m3 is in stock",
    )
    const value = {
      summary: "Late delivery [m2]",
      refs: ["m2"],
      findings: [{ reason: "No answer [m5; m6]", code: "m1", refs: ["m5"] }],
      at: new Date(0),
    }
    expect(stripReferenceMarkers(value)).toEqual({
      summary: "Late delivery",
      refs: ["m2"],
      findings: [{ reason: "No answer", code: "m1", refs: ["m5"] }],
      at: new Date(0),
    })
  })

  it("turns an enum-like intent label into words", () => {
    expect(
      stripReferenceMarkers({
        intents: [{ label: "sales_opportunity", description: "a_b" }],
        issues: [{ intent: "pricing_inquiry", title: "Hỏi giá" }],
      }),
    ).toEqual({
      intents: [{ label: "Sales opportunity", description: "a_b" }],
      issues: [{ intent: "Pricing inquiry", title: "Hỏi giá" }],
    })
  })
})
