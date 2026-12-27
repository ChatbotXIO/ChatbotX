import { JSON_SCHEMA_REGISTRY } from "@orpc/zod/zod4"
import type z from "zod"

/**
 * oRPC's converter turns a `z.discriminatedUnion` into a plain `anyOf`. This
 * adds the OpenAPI `discriminator` keyword next to it, so the docs page and
 * generated clients pick a `conditions` item by its `type`. Only the public
 * API modules call it: the shared schemas stay free of oRPC.
 */
export const documentConditionDiscriminator = (union: z.ZodType) => {
  if (JSON_SCHEMA_REGISTRY.has(union)) {
    return
  }
  // `discriminator` is an OpenAPI keyword, not JSON Schema, hence the cast.
  JSON_SCHEMA_REGISTRY.add(union, {
    discriminator: { propertyName: "type" },
  } as Record<string, unknown>)
}
