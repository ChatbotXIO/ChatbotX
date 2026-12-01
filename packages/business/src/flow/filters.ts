import { stepTypes } from "@chatbotx.io/flow-config"

const LEGACY_STEP_TYPE_ALIASES: Record<string, readonly string[]> = {
  [stepTypes.enum.sendWaTemplateMessage]: ["WA_TM01"],
}

export const resolveStepTypeMatches = (stepType: string): readonly string[] => [
  stepType,
  ...(LEGACY_STEP_TYPE_ALIASES[stepType] ?? []),
]

type StepWithTemplate = {
  stepType?: string
  template?: { id?: string }
}

type FlowNodeLike = {
  id?: string
  data?: {
    isStartNode?: boolean
    details?: { steps?: StepWithTemplate[] }
  }
}

export type FlowWithNodeVersions = {
  flowVersions: Array<{
    nodes: unknown
    isDraft?: boolean
    isLatest?: boolean
  }>
}

export interface SendableWhenClosedOption {
  /**
   * Match what `assertManualSendWindowOpen` accepts: only the published
   * version (`!isDraft && isLatest`) and only the first step of the start node.
   */
  sendableWhenClosed?: boolean
}

const isFlowNode = (node: unknown): node is FlowNodeLike =>
  typeof node === "object" && node !== null

const isPublishedVersion = (version: {
  isDraft?: boolean
  isLatest?: boolean
}): boolean => !version.isDraft && version.isLatest === true

/** First step of the node `nodeId`, or of the start node when omitted. */
export function firstStepOfNode(
  nodes: unknown,
  nodeId?: string,
): StepWithTemplate | undefined {
  if (!Array.isArray(nodes)) {
    return
  }
  const node = nodes
    .filter(isFlowNode)
    .find((candidate) =>
      nodeId ? candidate.id === nodeId : candidate.data?.isStartNode === true,
    )
  const steps = node?.data?.details?.steps
  return Array.isArray(steps) ? steps[0] : undefined
}

/** Whether the node's first step is one of `stepTypesAllowed` (aliases included). */
export function startsWithStepType(
  nodes: unknown,
  stepTypesAllowed: Iterable<string>,
  nodeId?: string,
): boolean {
  const firstStepType = firstStepOfNode(nodes, nodeId)?.stepType
  if (!firstStepType) {
    return false
  }
  for (const stepType of stepTypesAllowed) {
    if (resolveStepTypeMatches(stepType).includes(firstStepType)) {
      return true
    }
  }
  return false
}

export function hasStartNode(nodes: unknown, stepType: string): boolean {
  if (!Array.isArray(nodes)) {
    return false
  }

  const stepTypeMatches = resolveStepTypeMatches(stepType)

  return nodes
    .filter(isFlowNode)
    .filter((node) => node?.data?.isStartNode === true)
    .some((node) =>
      node?.data?.details?.steps?.some((step) =>
        stepTypeMatches.includes(step?.stepType ?? ""),
      ),
    )
}

export function filterFlowsByStartStepType<T extends FlowWithNodeVersions>(
  flows: T[],
  stepType: string,
  options: SendableWhenClosedOption = {},
): T[] {
  if (options.sendableWhenClosed) {
    return flows.filter((flow) =>
      flow.flowVersions
        .filter(isPublishedVersion)
        .some((version) => startsWithStepType(version.nodes, [stepType])),
    )
  }
  return flows.filter((flow) =>
    flow.flowVersions.some((version) => hasStartNode(version.nodes, stepType)),
  )
}

export function filterFlowsByTemplateIds<T extends FlowWithNodeVersions>(
  flows: T[],
  templateIds: string[],
  options: SendableWhenClosedOption = {},
): T[] {
  if (!Array.isArray(flows) || templateIds.length === 0) {
    return []
  }

  const whatsappTemplateStepTypes = resolveStepTypeMatches(
    stepTypes.enum.sendWaTemplateMessage,
  )
  const isTemplateStepBound = (step: StepWithTemplate | undefined): boolean => {
    if (!whatsappTemplateStepTypes.includes(step?.stepType ?? "")) {
      return false
    }
    const templateId = step?.template?.id
    return typeof templateId === "string" && templateIds.includes(templateId)
  }

  if (options.sendableWhenClosed) {
    return flows.filter((flow) =>
      flow.flowVersions
        .filter(isPublishedVersion)
        .some((version) => isTemplateStepBound(firstStepOfNode(version.nodes))),
    )
  }

  return flows.filter((flow) =>
    flow.flowVersions.some((version) => {
      if (!Array.isArray(version.nodes)) {
        return false
      }

      return version.nodes
        .filter(isFlowNode)
        .filter((node) => node.data?.isStartNode === true)
        .some((node) => {
          const steps = node.data?.details?.steps
          return Array.isArray(steps) && steps.some(isTemplateStepBound)
        })
    }),
  )
}
