import { useQueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

/** The part of the agent a mutation changed; its list is refreshed with the overview. */
export type MetaBusinessAgentSection =
  | "agent"
  | "audience"
  | "behaviour"
  | "budget"
  | "businessInfo"
  | "connections"
  | "faqs"
  | "files"
  | "instructions"
  | "storeConnection"
  | "websites"

/**
 * Invariant 21: every mutation refreshes the TanStack cache. The overview
 * (status + essentials) and the setup summary (counts of every optional part)
 * change with any section, so both are refreshed with the section's own query.
 */
export const useInvalidateMetaBusinessAgent = () => {
  const queryClient = useQueryClient()
  const api = orpc.metaBusinessAgentAPIs

  return async (section: MetaBusinessAgentSection) => {
    const sectionKeys = {
      // Only the overview and the setup summary, refreshed for every section.
      agent: [],
      audience: [api.getAudience.key()],
      behaviour: [api.getBehaviour.key()],
      budget: [api.getBudget.key()],
      businessInfo: [api.getBusinessInfo.key()],
      // A connection's tools live in the same dialog family: one section.
      connections: [
        api.listConnectors.key(),
        api.listTools.key(),
        api.getTool.key(),
      ],
      faqs: [api.listFaqs.key()],
      files: [api.listFiles.key()],
      instructions: [api.listInstructions.key()],
      storeConnection: [api.getStoreConnection.key(), api.listConnectors.key()],
      websites: [api.listWebsites.key()],
    } satisfies Record<MetaBusinessAgentSection, readonly unknown[]>

    await Promise.all(
      [api.get.key(), api.getSetupSummary.key(), ...sectionKeys[section]].map(
        (queryKey) => queryClient.invalidateQueries({ queryKey }),
      ),
    )
  }
}
