"use server"

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { getTranslations } from "next-intl/server"
import { workspaceIdrequestParams } from "@/features/common/schema"
import {
  requireMemberPermission,
  workspaceActionClient,
} from "@/lib/safe-action"
import {
  CONTACT_NOT_ALLOWED_CODE,
  CONTACT_REQUIRED_CODE,
  SECRET_VARIABLE_CODE,
  testLeadConnectorRequest,
} from "../lib/test-request"
import { testLeadConnectorRequestInput } from "../schema"

/** The shared function's refusals, as the member reads them. */
const MESSAGE_KEYS = {
  [CONTACT_NOT_ALLOWED_CODE]: "contactNotAllowed",
  [CONTACT_REQUIRED_CODE]: "contactRequired",
  [SECRET_VARIABLE_CODE]: "secretVariable",
  notFound: "contactNotFound",
} as const

export const testLeadConnectorRequestAction = workspaceActionClient
  .use(requireMemberPermission("flows"))
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(testLeadConnectorRequestInput)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    try {
      return await testLeadConnectorRequest({
        ...parsedInput,
        workspaceId,
        caller: {
          workspace: ctx.workspace,
          member: ctx.workspaceMember,
          user: ctx.user,
        },
      })
    } catch (error) {
      if (
        error instanceof ChatbotXException &&
        Object.hasOwn(MESSAGE_KEYS, error.code)
      ) {
        const t = await getTranslations("leadConnector.testErrors")
        throw new ChatbotXException(
          t(MESSAGE_KEYS[error.code as keyof typeof MESSAGE_KEYS]),
          error.code,
          error.httpStatusCode,
        )
      }
      throw error
    }
  })
