import { adsConversionEventTypeValues } from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import {
  MAX_PURCHASE_CONTENT_ID_LENGTH,
  MAX_PURCHASE_CONTENT_ITEMS,
  metaCapiCurrencySchema,
  metaCapiOrderIdSchema,
  metaCapiTestEventCodeSchema,
  metaCapiValueSchema,
} from "@chatbotx.io/utils/meta-capi"
import { z } from "zod"
import { destinationKeySchema } from "../conversions/schema"

/** Events per call; one row and one result each. */
export const MAX_OFFLINE_EVENTS_PER_CALL = 100
const MAX_CUSTOM_EVENT_NAME_LENGTH = 50
const MAX_EVENT_ID_LENGTH = 128
const MAX_EMAIL_LENGTH = 254
// Roomy enough for a pre-hashed value (64 hex characters), which is refused per event with a clear message.
const MAX_PHONE_LENGTH = 128
const MAX_CONTACT_IDENTIFIER_LENGTH = 300

const eventIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_EVENT_ID_LENGTH)
  .regex(/^[\w.:-]+$/, "Use letters, digits and . _ : - only")

export const offlineCustomerSchema = z
  .object({
    email: z
      .string()
      .trim()
      .min(1)
      .max(MAX_EMAIL_LENGTH)
      .optional()
      .describe("The customer's plain email; hashed for you."),
    phone: z
      .string()
      .trim()
      .min(1)
      .max(MAX_PHONE_LENGTH)
      .optional()
      .describe("The customer's plain phone number; hashed for you."),
    contact: z
      .string()
      .trim()
      .min(1)
      .max(MAX_CONTACT_IDENTIFIER_LENGTH)
      .optional()
      .describe(
        "An existing contact: `id:…` (the contact id from `contacts.list`), `phone:…` or `email:…`.",
      ),
  })
  .refine((customer) => customer.email || customer.phone || customer.contact, {
    message: "Give the customer's email or phone, or an existing contact.",
  })

export const offlineProductSchema = z
  .object({
    productId: z
      .string()
      .trim()
      .min(1)
      .max(MAX_PURCHASE_CONTENT_ID_LENGTH)
      .optional()
      .describe(
        "Product id from `products.list`; sent to Meta as the content id.",
      ),
    name: z
      .string()
      .trim()
      .min(1)
      .max(MAX_PURCHASE_CONTENT_ID_LENGTH)
      .optional(),
    quantity: z.number().int().positive(),
    price: z.number().nonnegative(),
  })
  .refine((product) => product.productId || product.name, {
    message: "A product needs productId or name.",
  })

export const offlineEventSchema = z.object({
  event: z
    .enum([...adsConversionEventTypeValues, "custom"])
    .describe("The same event names the rules use, or `custom`."),
  customName: z
    .string()
    .trim()
    .min(1)
    .max(MAX_CUSTOM_EVENT_NAME_LENGTH)
    .optional()
    .describe("Only with event `custom`."),
  customer: offlineCustomerSchema,
  orderNumber: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "The order number from `orders.list`: fills value, currency and products.",
    ),
  value: metaCapiValueSchema.optional(),
  currency: metaCapiCurrencySchema.optional(),
  products: z
    .array(offlineProductSchema)
    .min(1)
    .max(MAX_PURCHASE_CONTENT_ITEMS)
    .optional(),
  externalOrderId: metaCapiOrderIdSchema
    .optional()
    .describe("Your own order id, passed to Meta."),
  eventId: eventIdSchema
    .optional()
    .describe("Makes retries safe: the same eventId is the same event."),
  occurredAt: z.coerce
    .date()
    .optional()
    .describe("Defaults to now; up to 62 days back for an in-store sale."),
})
export type OfflineEventInput = z.infer<typeof offlineEventSchema>

export const sendOfflineEventsInput = z.object({
  workspaceId: zodBigintAsString(),
  destinationKey: destinationKeySchema.optional(),
  dryRun: z.boolean().optional(),
  testEventCode: metaCapiTestEventCodeSchema.optional(),
  events: z.array(offlineEventSchema).min(1).max(MAX_OFFLINE_EVENTS_PER_CALL),
  /** The member behind a browser call; null / omitted for a token. */
  createdById: z.string().min(1).optional(),
})
/** What a caller sends: the schema parses it (dates arrive as strings), so this is the input side. */
export type SendOfflineEventsInput = z.input<typeof sendOfflineEventsInput>
