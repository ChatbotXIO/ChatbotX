import { readFileSync } from "node:fs"
import { join } from "node:path"
import { triggerEventTypes } from "@chatbotx.io/database/partials"
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4"
import { describe, expect, test } from "vitest"
import { documentConditionDiscriminator } from "@/features/conditions/lib/openapi"
import { conditionSchema } from "@/features/conditions/schema"
import { triggerConditionDocs } from "@/features/conditions/schema/docs"
import { updateTriggerSchema } from "@/features/triggers/schema/mutation"
import {
  webhookConditionSchema,
  webhookConditionsInput,
} from "@/features/webhooks/schema/messages-condition"

/** A docs title ends with its `type`, e.g. "Tag applied (tagApplied)". */
const ENDS_WITH_TYPE_IN_PARENS = /\(\w+\)$/

/** The trigger types a webhook also accepts: a lead condition is trigger-only (no leads webhook yet). */
const WEBHOOK_TRIGGER_TYPES = triggerEventTypes.options.filter(
  (type) => type !== triggerEventTypes.enum.leadReceived,
)

type JsonSchema = {
  title?: string
  description?: string
  examples?: unknown[]
  discriminator?: { propertyName: string }
  anyOf?: JsonSchema[]
  items?: JsonSchema
  properties?: Record<string, JsonSchema>
}

const toInputJsonSchema = (
  schema: Parameters<ZodToJsonSchemaConverter["convert"]>[0],
) =>
  new ZodToJsonSchemaConverter().convert(schema, {
    strategy: "input",
  })[1] as JsonSchema

describe("condition API docs", () => {
  documentConditionDiscriminator(conditionSchema)
  documentConditionDiscriminator(webhookConditionSchema)

  test("every trigger condition type is documented once", () => {
    expect(conditionSchema.options).toHaveLength(
      triggerEventTypes.options.length,
    )
  })

  test("the webhook conditions list names every item and picks it by type", () => {
    const conditions = toInputJsonSchema(webhookConditionsInput)
    const items = conditions.items?.anyOf ?? []

    expect(conditions.items?.discriminator).toEqual({ propertyName: "type" })
    // `messages` and `adsAttention` are webhook-only, on top of the trigger types.
    expect(items).toHaveLength(WEBHOOK_TRIGGER_TYPES.length + 2)
    for (const item of items) {
      expect(item.title).toMatch(ENDS_WITH_TYPE_IN_PARENS)
      expect(item.description).toBeTruthy()
    }
    expect(items[0]?.title).toContain("(messages)")
  })

  test("the webhook conditions description lists every type, grouped", () => {
    const { description = "" } = toInputJsonSchema(webhookConditionsInput)

    expect(description).toContain("`messages`")
    expect(description).not.toContain("`leadReceived`")
    expect(description).toContain("`adsAttention`")
    for (const type of WEBHOOK_TRIGGER_TYPES) {
      expect(description).toContain(`\`${type}\``)
    }
  })

  test("every webhook conditions example is a valid request value", () => {
    const { examples = [] } = toInputJsonSchema(webhookConditionsInput)

    expect(examples.length).toBeGreaterThan(0)
    for (const example of examples) {
      expect(webhookConditionsInput.safeParse(example).success).toBe(true)
    }
  })

  test("the trigger conditions are documented too, without messages", () => {
    const { conditions } =
      toInputJsonSchema(updateTriggerSchema).properties ?? {}

    expect(conditions?.items?.discriminator).toEqual({ propertyName: "type" })
    expect(conditions?.description).toContain("`tagApplied`")
    expect(conditions?.description).not.toContain("`messages`")
  })

  // The worker owns the delivery `event` names; the docs repeat them, so this
  // fails when the two drift apart.
  test("every documented webhook event matches the worker's event name", () => {
    const workerEventNames = readFileSync(
      join(
        import.meta.dirname,
        "../../worker/src/webhook/services/webhook-payload.builder.ts",
      ),
      "utf8",
    )

    for (const [type, doc] of Object.entries(triggerConditionDocs)) {
      expect(workerEventNames).toMatch(
        new RegExp(`enum\\.${type}\\]:\\s*"${doc.webhookEvent}"`),
      )
    }
  })
})
