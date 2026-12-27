import { stepTypes } from "@chatbotx.io/flow-config"
import { describe, expect, test } from "vitest"
import {
  countStartNodeSteps,
  filterFlowsByStartStepType,
  filterFlowsByTemplateIds,
  hasStartNode,
  startsWithStepType,
} from "../src/flow/filters"

type TestFlow = {
  id: string
  flowVersions: Array<{ nodes: unknown; isDraft?: boolean; isLatest?: boolean }>
}

const flowWithSteps = (
  id: string,
  steps: Array<{ stepType?: string; template?: { id?: string } }>,
  options?: { isStartNode?: boolean },
): TestFlow => ({
  id,
  flowVersions: [
    {
      nodes: [
        {
          id: "node-1",
          data: {
            isStartNode: options?.isStartNode ?? true,
            details: { steps },
          },
        },
      ],
    },
  ],
})

describe("flow filters", () => {
  test("detects a step on the start node only", () => {
    expect(
      hasStartNode(
        [
          {
            data: {
              isStartNode: true,
              details: {
                steps: [{ stepType: stepTypes.enum.sendWaTemplateMessage }],
              },
            },
          },
        ],
        stepTypes.enum.sendWaTemplateMessage,
      ),
    ).toBe(true)

    expect(
      hasStartNode(
        [
          {
            data: {
              isStartNode: false,
              details: {
                steps: [{ stepType: stepTypes.enum.sendWaTemplateMessage }],
              },
            },
          },
        ],
        stepTypes.enum.sendWaTemplateMessage,
      ),
    ).toBe(false)

    expect(hasStartNode(null, stepTypes.enum.sendWaTemplateMessage)).toBe(false)
  })

  test("filters flows by WhatsApp, Messenger, and legacy WhatsApp step types", () => {
    const whatsappFlow = flowWithSteps("wa", [
      { stepType: stepTypes.enum.sendWaTemplateMessage },
    ])
    const legacyWhatsappFlow = flowWithSteps("legacy-wa", [
      { stepType: "WA_TM01" },
    ])
    const messengerFlow = flowWithSteps("messenger", [
      { stepType: stepTypes.enum.sendMessengerTemplateMessage },
    ])
    const nonStartFlow = flowWithSteps(
      "non-start",
      [{ stepType: stepTypes.enum.sendWaTemplateMessage }],
      { isStartNode: false },
    )

    expect(
      filterFlowsByStartStepType(
        [whatsappFlow, legacyWhatsappFlow, messengerFlow, nonStartFlow],
        stepTypes.enum.sendWaTemplateMessage,
      ).map((flow) => flow.id),
    ).toEqual(["wa", "legacy-wa"])

    expect(
      filterFlowsByStartStepType(
        [whatsappFlow, legacyWhatsappFlow, messengerFlow],
        stepTypes.enum.sendMessengerTemplateMessage,
      ).map((flow) => flow.id),
    ).toEqual(["messenger"])
  })

  test("filters WhatsApp template ids across current and legacy step types", () => {
    const currentTemplateFlow = flowWithSteps("current-template", [
      {
        stepType: stepTypes.enum.sendWaTemplateMessage,
        template: { id: "template-1" },
      },
    ])
    const legacyTemplateFlow = flowWithSteps("legacy-template", [
      { stepType: "WA_TM01", template: { id: "template-1" } },
    ])
    const wrongTemplateFlow = flowWithSteps("wrong-template", [
      {
        stepType: stepTypes.enum.sendWaTemplateMessage,
        template: { id: "template-2" },
      },
    ])
    const wrongStartTemplateFlow: TestFlow = {
      id: "wrong-start-template",
      flowVersions: [
        {
          nodes: [
            {
              id: "start-node",
              data: {
                isStartNode: true,
                details: {
                  steps: [
                    {
                      stepType: stepTypes.enum.sendWaTemplateMessage,
                      template: { id: "template-2" },
                    },
                  ],
                },
              },
            },
            {
              id: "non-start-node",
              data: {
                isStartNode: false,
                details: {
                  steps: [
                    {
                      stepType: stepTypes.enum.sendWaTemplateMessage,
                      template: { id: "template-1" },
                    },
                  ],
                },
              },
            },
          ],
        },
      ],
    }

    expect(
      filterFlowsByTemplateIds(
        [
          currentTemplateFlow,
          legacyTemplateFlow,
          wrongTemplateFlow,
          wrongStartTemplateFlow,
        ],
        ["template-1"],
      ).map((flow) => flow.id),
    ).toEqual(["current-template", "legacy-template"])

    expect(filterFlowsByTemplateIds([currentTemplateFlow], [])).toEqual([])
  })

  test("filters Messenger template flows by the given step type", () => {
    const messenger = stepTypes.enum.sendMessengerTemplateMessage
    const own = flowWithSteps("own", [
      { stepType: messenger, template: { id: "t-1" } },
    ])
    const otherPage = flowWithSteps("other-page", [
      { stepType: messenger, template: { id: "t-2" } },
    ])
    const whatsapp = flowWithSteps("whatsapp", [
      {
        stepType: stepTypes.enum.sendWaTemplateMessage,
        template: { id: "t-1" },
      },
    ])

    expect(
      filterFlowsByTemplateIds(
        [own, otherPage, whatsapp],
        ["t-1"],
        {},
        messenger,
      ).map((flow) => flow.id),
    ).toEqual(["own"])
    expect(
      filterFlowsByTemplateIds([own, whatsapp], ["t-1"]).map((flow) => flow.id),
    ).toEqual(["whatsapp"])
  })

  describe("sendableWhenClosed", () => {
    const WA = stepTypes.enum.sendWaTemplateMessage
    const open = { sendableWhenClosed: true }
    const versioned = (
      id: string,
      versions: Array<{
        steps: Array<{ stepType?: string; template?: { id?: string } }>
        isDraft?: boolean
        isLatest?: boolean
      }>,
    ) => ({
      id,
      flowVersions: versions.map(({ steps, isDraft, isLatest }) => ({
        isDraft,
        isLatest,
        nodes: [{ id: "n1", data: { isStartNode: true, details: { steps } } }],
      })),
    })

    test("excludes a template that exists only in the draft", () => {
      const flow = versioned("f", [
        { steps: [{ stepType: WA }], isDraft: true, isLatest: false },
        { steps: [{ stepType: "sendText" }], isDraft: false, isLatest: true },
      ])
      expect(filterFlowsByStartStepType([flow], WA, open)).toEqual([])
      expect(filterFlowsByStartStepType([flow], WA)).toHaveLength(1)
    })

    test("excludes text followed by a template", () => {
      const flow = versioned("f", [
        {
          steps: [{ stepType: "sendText" }, { stepType: WA }],
          isLatest: true,
        },
      ])
      expect(filterFlowsByStartStepType([flow], WA, open)).toEqual([])
      expect(filterFlowsByTemplateIds([flow], ["t1"], open)).toEqual([])
    })

    test("includes the WA_TM01 alias as the first step", () => {
      const flow = versioned("f", [
        {
          steps: [{ stepType: "WA_TM01", template: { id: "t1" } }],
          isLatest: true,
        },
      ])
      expect(filterFlowsByStartStepType([flow], WA, open)).toHaveLength(1)
      expect(filterFlowsByTemplateIds([flow], ["t1"], open)).toHaveLength(1)
      expect(filterFlowsByTemplateIds([flow], ["other"], open)).toEqual([])
    })

    test("Messenger template step: published version, first step only", () => {
      const MSG = stepTypes.enum.sendMessengerTemplateMessage
      const published = versioned("pub", [
        { steps: [{ stepType: MSG, template: { id: "t1" } }], isLatest: true },
      ])
      const draftOnly = versioned("draft", [
        {
          steps: [{ stepType: MSG, template: { id: "t1" } }],
          isDraft: true,
          isLatest: false,
        },
      ])
      const notFirst = versioned("late", [
        {
          steps: [
            { stepType: "sendText" },
            { stepType: MSG, template: { id: "t1" } },
          ],
          isLatest: true,
        },
      ])
      const flows = [published, draftOnly, notFirst]
      expect(
        filterFlowsByTemplateIds(flows, ["t1"], open, MSG).map((f) => f.id),
      ).toEqual(["pub"])
      expect(filterFlowsByTemplateIds(flows, ["other"], open, MSG)).toEqual([])
    })

    test("startsWithStepType honours nodeId and aliases", () => {
      const nodes = [
        {
          id: "a",
          data: {
            isStartNode: true,
            details: { steps: [{ stepType: "sendText" }] },
          },
        },
        { id: "b", data: { details: { steps: [{ stepType: "WA_TM01" }] } } },
      ]
      expect(startsWithStepType(nodes, [WA])).toBe(false)
      expect(startsWithStepType(nodes, [WA], "b")).toBe(true)
      expect(startsWithStepType(undefined, [WA])).toBe(false)
    })
  })
})

describe("countStartNodeSteps", () => {
  const nodesOf = (steps: unknown[], isStartNode = true) =>
    flowWithSteps("f", steps, { isStartNode }).flowVersions[0]?.nodes

  test("counts the steps of the start node", () => {
    expect(countStartNodeSteps(nodesOf([{}, {}, {}]))).toBe(3)
  })

  test.each([
    ["no nodes", undefined],
    ["no start node", nodesOf([{}, {}], false)],
    ["an empty start node", nodesOf([])],
  ])("is at least 1 for %s", (_, nodes) => {
    expect(countStartNodeSteps(nodes)).toBe(1)
  })
})
