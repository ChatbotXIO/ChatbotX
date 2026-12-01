import { stepTypes } from "@chatbotx.io/flow-config"
import { expect, test } from "vitest"
import {
  buildFlowNodeChoices,
  buildInboxTemplateFlowOptions,
} from "@/features/flows/lib/inbox-template-flow-options"

const node = (
  id: string,
  isStartNode: boolean,
  stepType: string,
  templateId: string,
) => ({
  id,
  data: {
    name: id,
    isStartNode,
    details: { steps: [{ stepType, template: { id: templateId } }] },
  },
})

const flow = (id: string, nodes: unknown, isDraft = false) => ({
  id,
  name: id,
  flowVersions: [{ isDraft, isLatest: true, nodes }],
})

test("distinguishes nodes with the same ID in different flows", () => {
  const { options, targets } = buildFlowNodeChoices(
    ["flow-1", "flow-2"].map((value) => ({
      label: value,
      value,
      children: [{ label: "Start", value: "node-1" }],
    })),
  )
  expect(options.map((group) => group.children[0]?.value)).toEqual([
    "flow-1:node-1",
    "flow-2:node-1",
  ])
  expect(targets.get("flow-1:node-1")).toEqual({
    flowId: "flow-1",
    nodeId: "node-1",
  })
})

test.each([
  [stepTypes.enum.sendWaTemplateMessage, "WA_TM01"],
  [
    stepTypes.enum.sendMessengerTemplateMessage,
    stepTypes.enum.sendMessengerTemplateMessage,
  ],
])("limits %s flows and nodes to the conversation's templates", (startType, stepType) => {
  const wrongFirstStep = node("later", true, stepType, "owned")
  const flows = [
    flow("eligible", [
      node("start", true, stepType, "owned"),
      node("next", false, stepType, "owned"),
      node("foreign-node", false, stepType, "foreign"),
    ]),
    flow("other-inbox", [node("other", true, stepType, "foreign")]),
    flow("draft", [node("draft", true, stepType, "owned")], true),
    flow("template-after-text", [
      {
        ...wrongFirstStep,
        data: {
          ...wrongFirstStep.data,
          details: {
            steps: [
              { stepType: "sendText" },
              ...wrongFirstStep.data.details.steps,
            ],
          },
        },
      },
    ]),
  ]

  expect(
    buildInboxTemplateFlowOptions(flows, startType, new Set(["owned"])),
  ).toEqual([
    {
      label: "eligible",
      value: "eligible",
      children: [
        { label: "start", value: "start" },
        { label: "next", value: "next" },
      ],
    },
  ])
})
