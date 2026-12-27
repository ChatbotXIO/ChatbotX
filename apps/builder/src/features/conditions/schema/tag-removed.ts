import { triggerEventTypes } from "@chatbotx.io/database/partials"
import z from "zod"
import { CONDITION_ID_DESCRIPTION } from "./docs"

export const tagRemoved = z.object({
  id: z.string().optional().describe(CONDITION_ID_DESCRIPTION),
  type: z
    .literal(triggerEventTypes.enum.tagRemoved)
    .describe('Condition type "tagRemoved".'),
  sourceId: z
    .string()
    .describe(
      "Tag id (numeric string, from `tags.list`) whose removal fires the trigger.",
    ),
})
export type TagRemoved = z.infer<typeof tagRemoved>

export const defaultFn = (): TagRemoved => ({
  type: triggerEventTypes.enum.tagRemoved,
  sourceId: "",
})
