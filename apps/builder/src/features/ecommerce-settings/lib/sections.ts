import { z } from "zod"

export const ecommerceSettingsSections = z.enum([
  "general",
  "payments",
  "shipping",
  "checkout",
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

/** Old section addresses and the workspace path that holds them now. */
export const movedEcommerceSettingsSections: Readonly<Record<string, string>> =
  {
    // The confirmation templates are part of the checkout's order confirmation.
    orderMessages: "ecommerce-settings/checkout",
    // Meta order events are Auto send rules.
    adSignals: "conversions/sources",
  }
