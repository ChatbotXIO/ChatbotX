import {
  type MetaBusinessAgentCredentials,
  metaBusinessAgentClient,
} from "../lib/http-client"
import {
  type ConversationTurns,
  type ConversationTurnsQuery,
  conversationTurnsSchema,
} from "../schemas"

/**
 * The turns of the most recent conversation with a user (or a test
 * conversation). Page with `paging.cursors.after` until `paging.next` is gone:
 * a short or empty page does not mean the end.
 */
export const listConversationTurns = (
  credentials: MetaBusinessAgentCredentials,
  query: ConversationTurnsQuery,
): Promise<ConversationTurns> =>
  metaBusinessAgentClient.request(conversationTurnsSchema, {
    ...credentials,
    method: "get",
    path: "insights/conversations/turns",
    searchParams: { ...query },
  })
