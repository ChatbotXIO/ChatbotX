import { type FlowNode, resolveStepTypeMatches } from "@chatbotx.io/flow-config"

type InboxFlow = {
  id: string
  name: string
  flowVersions: { isLatest: boolean; isDraft: boolean; nodes: unknown }[]
}

type FlowNodeGroup = {
  label: string
  value: string
  children: { label: string; value: string }[]
}

/** Node IDs are only unique within a flow. Keep both IDs in the selection. */
export function buildFlowNodeChoices(groups: FlowNodeGroup[]) {
  const targets = new Map<string, { flowId: string; nodeId: string }>()
  const options = groups.map((group) => ({
    ...group,
    children: group.children.map((node) => {
      const value = `${group.value}:${node.value}`
      targets.set(value, { flowId: group.value, nodeId: node.value })
      return { ...node, value }
    }),
  }))
  return { options, targets }
}

export function buildInboxTemplateFlowOptions(
  flows: readonly InboxFlow[],
  startType: string,
  templateIds: ReadonlySet<string>,
) {
  const stepTypes = resolveStepTypeMatches(startType)

  return flows.flatMap((flow) => {
    const published = flow.flowVersions.find(
      (version) => version.isLatest && !version.isDraft,
    )
    if (!(published && Array.isArray(published.nodes))) {
      return []
    }

    const nodes = published.nodes as FlowNode[]
    const eligibleNodes = nodes.filter((node) => {
      const details = node.data?.details as {
        steps?: { stepType?: string; template?: { id?: string } }[]
      }
      const firstStep = details?.steps?.[0]
      return (
        firstStep?.stepType &&
        stepTypes.includes(firstStep.stepType) &&
        firstStep.template?.id &&
        templateIds.has(firstStep.template.id)
      )
    })

    if (!eligibleNodes.some((node) => node.data.isStartNode)) {
      return []
    }
    return [
      {
        label: flow.name,
        value: flow.id,
        children: eligibleNodes.map((node) => ({
          label: node.data.name,
          value: node.id.toString(),
        })),
      },
    ]
  })
}
