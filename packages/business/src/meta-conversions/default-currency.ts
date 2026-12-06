import { ecommerceSettingsService } from "../ecommerce-settings/service"
import { workspaceCurrencyDefault } from "../pipeline/currency-rules"

/**
 * The currency an in-store sale without one is sent in: the store's own
 * (`payments.currency`). The one place that rule lives; the offline send, the
 * import and the send dialog's prefill all read it.
 */
export const readStoreCurrency = async (workspaceId: string): Promise<string> =>
  (await ecommerceSettingsService.get(workspaceId)).payments.currency

/** `readStoreCurrency`, read at most once per batch, and only when an event needs it. */
export const createStoreCurrencyReader = (
  workspaceId: string,
): (() => Promise<string>) => {
  let read: Promise<string> | undefined
  return () => {
    read ??= readStoreCurrency(workspaceId)
    return read
  }
}

/** The currency a chatted customer's event is sent in when none is given: the target country's, else USD. */
export const chatDefaultCurrency = (targetCountry: string | null): string =>
  workspaceCurrencyDefault(targetCountry).currency

/**
 * The currency each way of reporting a sale uses when none is given, so a
 * screen can prefill exactly what the server would send. A chatted customer
 * goes through the contact route (the target country's currency, else USD); an
 * in-store sale through the offline route (the store currency).
 */
export const readSendDefaultCurrencies = async (workspace: {
  id: string
  targetCountry: string | null
}): Promise<{ chat: string; inStore: string }> => ({
  chat: chatDefaultCurrency(workspace.targetCountry),
  inStore: await readStoreCurrency(workspace.id),
})
