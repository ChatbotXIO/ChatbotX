"use client"

import { type NodeType, nodeTypeSchema } from "@chatbotx.io/flow-config"
import ButtonEdge from "./edges/button-edge"
import { NodeAnalyticsViewer } from "./nodes/analytics-viewer"

export const analyticsNodeTypes = {
  [nodeTypeSchema.enum.sendMessage]: NodeAnalyticsViewer,
  [nodeTypeSchema.enum.sendMail]: NodeAnalyticsViewer,
  [nodeTypeSchema.enum.landingPage]: NodeAnalyticsViewer,
  [nodeTypeSchema.enum.performAction]: NodeAnalyticsViewer,
  [nodeTypeSchema.enum.addNotes]: NodeAnalyticsViewer,
  [nodeTypeSchema.enum.wait]: NodeAnalyticsViewer,
  [nodeTypeSchema.enum.followUp]: NodeAnalyticsViewer,
  [nodeTypeSchema.enum.startFlow]: NodeAnalyticsViewer,
  [nodeTypeSchema.enum.condition]: NodeAnalyticsViewer,
  // splitTraffic has no analytics view; a new node type must be added here or
  // excluded by name below.
} satisfies Record<
  Exclude<NodeType, "splitTraffic">,
  typeof NodeAnalyticsViewer
>

export const edgeTypes = {
  buttonedge: ButtonEdge,
}
