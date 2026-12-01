import { useQueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

/** The part of the agent a mutation changed; its list is refreshed with the overview. */
export type MetaBusinessAgentSection =
  | "agent"
  | "businessInfo"
  | "faqs"
  | "instructions"
  | "storeConnection"

/**
 * Invariant 21: every mutation refreshes the TanStack cache. The overview
 * (status + checklist) always changes with any section, so it is refreshed
 * with the section's own query.
 */
export const useInvalidateMetaBusinessAgent = () => {
  const queryClient = useQueryClient()
  const api = orpc.metaBusinessAgentAPIs

  return async (section: MetaBusinessAgentSection) => {
    const sectionKeys = {
      agent: [],
      businessInfo: [api.getBusinessInfo.key()],
      faqs: [api.listFaqs.key()],
      instructions: [api.listInstructions.key()],
      storeConnection: [api.getStoreConnection.key()],
    } satisfies Record<MetaBusinessAgentSection, readonly unknown[]>

    await Promise.all(
      [api.get.key(), ...sectionKeys[section]].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    )
  }
}
