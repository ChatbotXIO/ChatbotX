import type { LeadConnectorAction } from "@chatbotx.io/flow-config"

export const leadConnectorActionLabelKeys = {
  searchContacts: "leadConnector.actions.searchContacts",
  searchDuplicateContact: "leadConnector.actions.searchDuplicateContact",
  getContact: "leadConnector.actions.getContact",
  createContact: "leadConnector.actions.createContact",
  updateContact: "leadConnector.actions.updateContact",
  upsertContact: "leadConnector.actions.upsertContact",
  deleteContact: "leadConnector.actions.deleteContact",
  searchOpportunities: "leadConnector.actions.searchOpportunities",
  getPipelines: "leadConnector.actions.getPipelines",
  getOpportunity: "leadConnector.actions.getOpportunity",
  createOpportunity: "leadConnector.actions.createOpportunity",
  updateOpportunity: "leadConnector.actions.updateOpportunity",
  upsertOpportunity: "leadConnector.actions.upsertOpportunity",
  deleteOpportunity: "leadConnector.actions.deleteOpportunity",
  updateOpportunityStatus: "leadConnector.actions.updateOpportunityStatus",
} as const satisfies Record<LeadConnectorAction, string>
