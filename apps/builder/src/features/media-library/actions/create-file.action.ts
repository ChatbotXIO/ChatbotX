"use server"

import { mediaLibraryService } from "@chatbotx.io/business"
import { MediaLibraryFileInvalidError } from "@chatbotx.io/business/errors"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { workspaceActionClient } from "@/lib/safe-action"
import { createFileInputSchema } from "../schema"

export const createMediaLibraryFileAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(createFileInputSchema)
  .action(async ({ bindArgsParsedInputs, parsedInput }) => {
    const [workspaceId] = bindArgsParsedInputs
    try {
      return await mediaLibraryService.createFile(
        { ...parsedInput, workspaceId },
        { verifyContent: true },
      )
    } catch (error) {
      // Not a failed request: the dialog words the refusal in the member's
      // language from the typed reason (the message is for API clients).
      if (error instanceof MediaLibraryFileInvalidError) {
        return { mediaLibraryFileInvalid: { reason: error.reason } }
      }
      throw error
    }
  })
