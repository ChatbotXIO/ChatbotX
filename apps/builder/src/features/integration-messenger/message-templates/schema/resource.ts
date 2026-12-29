import { contentSetSchema } from "@chatbotx.io/database/partials"
import {
  createSelectSchema,
  messengerMessageTemplateModel,
} from "@chatbotx.io/database/schema"
import { z } from "zod"

export const messengerMessageTemplateResource = createSelectSchema(
  messengerMessageTemplateModel,
  {
    id: z.string(),
  },
)
  .pick({
    id: true,
    name: true,
    language: true,
    category: true,
    status: true,
    components: true,
    parameterFormat: true,
    integrationMessengerId: true,
  })
  .extend({
    components: z.any(),
    contentSets: z
      .array(contentSetSchema)
      .nullable()
      .describe(
        "Named sets of values a broadcast prefills for this template, keyed like `parameters` (e.g. `body.1`). Null when none are saved. Manage them with `messengerTemplates.upsertContentSet`.",
      ),
  })
export type MessengerMessageTemplateResource = z.infer<
  typeof messengerMessageTemplateResource
>

export const messengerMessageTemplateWithComponents =
  messengerMessageTemplateResource.extend({
    components: z.any(),
    sourceId: z.string(),
  })
export type MessengerMessageTemplateWithComponents = z.infer<
  typeof messengerMessageTemplateWithComponents
>

export const flowMessengerTemplateResource =
  messengerMessageTemplateResource.extend({
    integrationMessenger: z
      .object({
        id: z.string(),
        inboxId: z.string(),
      })
      .nullish(),
  })
export type FlowMessengerTemplateResource = z.infer<
  typeof flowMessengerTemplateResource
>
