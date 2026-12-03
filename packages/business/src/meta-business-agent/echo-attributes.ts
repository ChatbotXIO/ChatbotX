import { z } from "zod"

/** The two kinds of message Meta's agent or a person sends outside the customer-service window. */
export const echoKindSchema = z.enum(["service", "template"])
export type EchoKind = z.infer<typeof echoKindSchema>

/**
 * What the channel stores on a standby echo message so the reply watch can tell
 * an answer from noise. Written by the WhatsApp integration, read by the worker:
 * one definition for both. `providerTimestamp` (an ISO string) is absent when
 * Meta sent none: such an echo can never clear a watch.
 */
export const standbyEchoAttributesSchema = z.object({
  threadControlEcho: z.literal(true),
  echoKind: echoKindSchema,
  providerTimestamp: z.string().optional(),
})
export type StandbyEchoAttributes = z.infer<typeof standbyEchoAttributesSchema>

/** The part of those attributes the watch reads back. */
export const replyEvidenceAttributesSchema = standbyEchoAttributesSchema.pick({
  echoKind: true,
  providerTimestamp: true,
})
