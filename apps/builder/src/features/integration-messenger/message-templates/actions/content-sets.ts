"use server"

import { zodBigintAsString } from "@chatbotx.io/utils"
import { workspaceActionClient } from "@/lib/safe-action"
import {
  deleteContentSet,
  saveContentSet,
} from "../lib/message-template-operations"
import {
  deleteMessengerTemplateContentSetRequest,
  upsertMessengerTemplateContentSetRequest,
} from "../schema/mutation"

/** Saves a content set on a template and, with targets, on the same template of other Pages. */
export const upsertMessengerTemplateContentSetAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .schema(upsertMessengerTemplateContentSetRequest)
  .action(
    async ({ bindArgsParsedInputs: [workspaceId, id], parsedInput }) =>
      await saveContentSet({ workspaceId, id, ...parsedInput }),
  )

/** Deletes a content set from a template and, with targets, from the same template of other Pages. */
export const deleteMessengerTemplateContentSetAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .schema(deleteMessengerTemplateContentSetRequest)
  .action(
    async ({ bindArgsParsedInputs: [workspaceId, id], parsedInput }) =>
      await deleteContentSet({ workspaceId, id, ...parsedInput }),
  )
