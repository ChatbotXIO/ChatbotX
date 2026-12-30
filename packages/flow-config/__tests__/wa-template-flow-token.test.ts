import { describe, expect, test } from "vitest"
import {
  decodeTemplateFlowToken,
  encodeTemplateFlowToken,
  isTemplateFlowToken,
  TemplateFlowOrigin,
} from "../src/steps/wa-template-flow-token"
import { decodeButtonPayload, encodeButtonPayload } from "../src/util"

describe("WhatsApp template FLOW token", () => {
  test("round-trips broadcast origin", () => {
    const encoded = encodeTemplateFlowToken({
      origin: TemplateFlowOrigin.Broadcast,
      broadcastId: "11612473309626368",
      buttonIndex: 1,
    })

    expect(decodeTemplateFlowToken(encoded)).toEqual({
      origin: TemplateFlowOrigin.Broadcast,
      broadcastId: "11612473309626368",
      buttonIndex: 1,
    })
  })

  test("round-trips flow-step origin with version and carousel card", () => {
    const encoded = encodeTemplateFlowToken({
      origin: TemplateFlowOrigin.FlowStep,
      flowId: "11612473309626368",
      flowVersionId: "11612473309626369",
      stepId: "11612473309626370",
      buttonIndex: 0,
      cardIndex: 2,
    })

    expect(decodeTemplateFlowToken(encoded)).toEqual({
      origin: TemplateFlowOrigin.FlowStep,
      flowId: "11612473309626368",
      flowVersionId: "11612473309626369",
      stepId: "11612473309626370",
      buttonIndex: 0,
      cardIndex: 2,
    })
  })

  test("rejects malformed or truncated tokens", () => {
    expect(decodeTemplateFlowToken("")).toBeNull()
    expect(decodeTemplateFlowToken("watf:b")).toBeNull()
    expect(decodeTemplateFlowToken("watf:s:1::2")).toBeNull()
    expect(decodeTemplateFlowToken("watf:b:not-a-bigint:0")).toBeNull()
    expect(decodeTemplateFlowToken("watf:b:9999999999999999999:0")).toBeNull()
  })

  test("rejects tokens with trailing segments", () => {
    expect(
      decodeTemplateFlowToken("watf:b:11612473309626368:0::extra"),
    ).toBeNull()
    expect(
      decodeTemplateFlowToken(
        "watf:s:11612473309626368:11612473309626369:11612473309626370:0::extra",
      ),
    ).toBeNull()
  })

  test("rejects empty index segments", () => {
    expect(decodeTemplateFlowToken("watf:b:11612473309626368:")).toBeNull()
    expect(
      decodeTemplateFlowToken(
        "watf:s:11612473309626368:11612473309626369:11612473309626370:",
      ),
    ).toBeNull()
  })

  describe("source ids on a flow-step token", () => {
    const flowStep = {
      origin: TemplateFlowOrigin.FlowStep,
      flowId: "11612473309626368",
      flowVersionId: "11612473309626369",
      stepId: "11612473309626370",
      buttonIndex: 1,
    } as const
    const SOURCES = {
      broadcastId: "21612473309626371",
      sequenceStepId: "21612473309626372",
      commentAutomationId: "21612473309626373",
    }

    test("round-trips all three source ids, with and without a card", () => {
      expect(
        decodeTemplateFlowToken(
          encodeTemplateFlowToken({ ...flowStep, ...SOURCES }),
        ),
      ).toEqual({ ...flowStep, ...SOURCES })

      expect(
        decodeTemplateFlowToken(
          encodeTemplateFlowToken({ ...flowStep, cardIndex: 2, ...SOURCES }),
        ),
      ).toEqual({ ...flowStep, cardIndex: 2, ...SOURCES })
    })

    test("round-trips a single source id", () => {
      for (const source of [
        { broadcastId: SOURCES.broadcastId },
        { sequenceStepId: SOURCES.sequenceStepId },
        { commentAutomationId: SOURCES.commentAutomationId },
      ]) {
        expect(
          decodeTemplateFlowToken(
            encodeTemplateFlowToken({ ...flowStep, ...source }),
          ),
        ).toEqual({ ...flowStep, ...source })
      }
    })

    test("writes the card slot, then the three source ids", () => {
      expect(
        encodeTemplateFlowToken({
          ...flowStep,
          cardIndex: 2,
          sequenceStepId: SOURCES.sequenceStepId,
        }),
      ).toBe(
        `watf:s:${flowStep.flowId}:${flowStep.flowVersionId}:${flowStep.stepId}:1:2::${SOURCES.sequenceStepId}:`,
      )
      expect(
        encodeTemplateFlowToken({
          ...flowStep,
          broadcastId: SOURCES.broadcastId,
        }),
      ).toBe(
        `watf:s:${flowStep.flowId}:${flowStep.flowVersionId}:${flowStep.stepId}:1::${SOURCES.broadcastId}::`,
      )
    })

    test("a send without a source writes the form it always wrote", () => {
      expect(encodeTemplateFlowToken(flowStep)).toBe(
        `watf:s:${flowStep.flowId}:${flowStep.flowVersionId}:${flowStep.stepId}:1:`,
      )
      expect(encodeTemplateFlowToken({ ...flowStep, cardIndex: 2 })).toBe(
        `watf:s:${flowStep.flowId}:${flowStep.flowVersionId}:${flowStep.stepId}:1:2`,
      )
      expect(
        encodeTemplateFlowToken({
          origin: TemplateFlowOrigin.FlowStep,
          flowId: flowStep.flowId,
          stepId: flowStep.stepId,
          buttonIndex: 0,
        }),
      ).toBe(`watf:s:${flowStep.flowId}::${flowStep.stepId}:0:`)
    })

    test("tokens written before source ids existed still decode", () => {
      expect(
        decodeTemplateFlowToken(
          `watf:s:${flowStep.flowId}:${flowStep.flowVersionId}:${flowStep.stepId}:1`,
        ),
      ).toEqual(flowStep)
      expect(
        decodeTemplateFlowToken(
          `watf:s:${flowStep.flowId}:${flowStep.flowVersionId}:${flowStep.stepId}:1:`,
        ),
      ).toEqual(flowStep)
      expect(
        decodeTemplateFlowToken(
          `watf:s:${flowStep.flowId}:${flowStep.flowVersionId}:${flowStep.stepId}:1:2`,
        ),
      ).toEqual({ ...flowStep, cardIndex: 2 })
    })

    test("rejects a token with a bad source id or a wrong field count", () => {
      const withSources = (...sources: string[]) =>
        [
          "watf",
          "s",
          flowStep.flowId,
          flowStep.flowVersionId,
          flowStep.stepId,
          "1",
          "",
          ...sources,
        ].join(":")

      expect(decodeTemplateFlowToken(withSources("abc", "", ""))).toBeNull()
      expect(decodeTemplateFlowToken(withSources("", "x1", ""))).toBeNull()
      expect(
        decodeTemplateFlowToken(withSources("", "", "9999999999999999999")),
      ).toBeNull()
      // 8, 9 and 11 fields
      expect(
        decodeTemplateFlowToken(withSources(SOURCES.broadcastId)),
      ).toBeNull()
      expect(
        decodeTemplateFlowToken(withSources(SOURCES.broadcastId, "")),
      ).toBeNull()
      expect(
        decodeTemplateFlowToken(withSources(SOURCES.broadcastId, "", "", "")),
      ).toBeNull()
    })

    test("a broadcast token has no room for source ids", () => {
      expect(
        decodeTemplateFlowToken(
          `watf:b:${SOURCES.broadcastId}:0::${SOURCES.sequenceStepId}`,
        ),
      ).toBeNull()
    })
  })

  test("does not collide with existing button payload tokens", () => {
    const buttonPayload = encodeButtonPayload({
      flowId: "11612473309626368",
      flowVersionId: "11612473309626369",
      buttonId: "11612473309626370",
    })
    const templatePayload = encodeTemplateFlowToken({
      origin: TemplateFlowOrigin.FlowStep,
      flowId: "11612473309626368",
      flowVersionId: "11612473309626369",
      stepId: "11612473309626371",
      buttonIndex: 0,
    })

    expect(isTemplateFlowToken(buttonPayload)).toBe(false)
    expect(decodeTemplateFlowToken(buttonPayload)).toBeNull()
    expect(decodeButtonPayload(templatePayload)).toBeNull()
  })
})
