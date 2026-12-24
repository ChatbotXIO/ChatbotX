import type {
  ChannelHealthAccount,
  ChannelHealthItem,
  ChannelHealthItemKey,
} from "@chatbotx.io/business"
import type { ChannelError } from "@chatbotx.io/sdk"
import type { IntegrationRow } from "../registry"

/** What a channel's own API adds on top of the stored data. */
export type LiveReading = {
  account: Partial<ChannelHealthAccount>
  items: ChannelHealthItem[]
  syncName: string | null
}

/** What a reader needs to know about this deployment. */
export type ChannelHealthContext = {
  /** Origin our channel webhooks are registered on (the broker host). */
  callbackOrigin: string
}

export type LiveReader = {
  read: (
    row: IntegrationRow,
    context: ChannelHealthContext,
  ) => Promise<LiveReading>
  /**
   * Rows this channel's API always supplies. One it could not read (the whole
   * call failed, or one of its secondary reads did) still shows, as "—",
   * instead of disappearing: `checks` keep their place among the checks,
   * `facts` among the details.
   */
  apiItems: {
    checks: readonly ChannelHealthItemKey[]
    facts: readonly ChannelHealthItemKey[]
  }
  /** The channel's error mapper, to tell a refused token from an outage. */
  mapError: (error: unknown) => ChannelError
}
