import { z } from "zod"

export const ecommerceSettingsSections = z.enum([
  "general",
  "payments",
  "shipping",
  "checkout",
  "adSignals",
  "shopify",
  "woocommerce",
])
export type EcommerceSettingsSection = z.infer<typeof ecommerceSettingsSections>

/**
 * The groups a connected external store (Shopify, WooCommerce) replaces: it
 * owns payment and delivery.
 */
export const externalStoreHiddenSections: readonly EcommerceSettingsSection[] =
  ["payments", "shipping"]

/** Old section addresses and the section that holds them now. */
export const movedEcommerceSettingsSections: Readonly<
  Record<string, EcommerceSettingsSection>
> = {
  // The confirmation templates are part of the checkout's order confirmation.
  orderMessages: "checkout",
}
