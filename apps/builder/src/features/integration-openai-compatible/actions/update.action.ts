"use server"

import {
  integrationOpenaiCompatibleService,
  isOpenaiCompatiblePresetAlreadyConnectedError,
  replacesOpenaiCompatibleKey,
  validateOpenaiCompatibleBaseUrlForEnvironment,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { userQuotaService } from "@chatbotx.io/business/user-quota"
import { secretTextAuthSchema } from "@chatbotx.io/sdk"
import { getTranslations } from "next-intl/server"
import { returnValidationErrors } from "next-safe-action"
import {
  type WorkspaceIdAndIdRequestParams,
  workspaceIdAndIdRequestParams,
} from "@/features/common/schema"
import { workspaceActionClient } from "@/lib/safe-action"
import { verifyOpenaiCompatibleProvider } from "../lib"
import {
  resolveOpenaiCompatibleDefaultModel,
  type UpdateOpenaiCompatibleEnabledSchema,
  type UpdateOpenaiCompatibleSchema,
  updateOpenaiCompatibleEnabledSchema,
  updateOpenaiCompatibleSchema,
} from "../schema/request"

export const updateOpenaiCompatibleEnabledAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdAndIdRequestParams)
  .inputSchema(updateOpenaiCompatibleEnabledSchema)
  .action(
    async ({
      parsedInput,
      bindArgsParsedInputs: [workspaceId, integrationId],
    }: {
      parsedInput: UpdateOpenaiCompatibleEnabledSchema
      bindArgsParsedInputs: WorkspaceIdAndIdRequestParams
    }) => {
      await integrationOpenaiCompatibleService.update(
        workspaceId,
        integrationId,
        parsedInput,
      )
    },
  )

export const updateOpenaiCompatibleAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdAndIdRequestParams)
  .inputSchema(updateOpenaiCompatibleSchema)
  .action(
    async ({
      parsedInput,
      bindArgsParsedInputs: [workspaceId, integrationId],
    }: {
      parsedInput: UpdateOpenaiCompatibleSchema
      bindArgsParsedInputs: WorkspaceIdAndIdRequestParams
    }) => {
      const t = await getTranslations()
      const apiKey = parsedInput.apiKey?.trim()
      let baseURL = parsedInput.baseURL

      if (apiKey || parsedInput.baseURL) {
        const existing =
          await integrationOpenaiCompatibleService.findByWorkspaceIdAndId({
            workspaceId,
            id: integrationId,
          })
        try {
          baseURL = await validateOpenaiCompatibleBaseUrlForEnvironment(
            baseURL ?? existing?.baseURL ?? "",
          )
        } catch (error) {
          if (isBaseUrlValidationError(error)) {
            return returnValidationErrors(updateOpenaiCompatibleSchema, {
              baseURL: {
                _errors: [t("openaiCompatible.validation.invalidBaseURL")],
              },
            })
          }
          throw error
        }
        // Before the live check below sends a new key, or the stored key to a
        // new address, to the provider.
        if (replacesOpenaiCompatibleKey(existing, { apiKey, baseURL })) {
          await userQuotaService.assertOwnAiKeyAllowed(workspaceId)
        }
        const existingAuth = secretTextAuthSchema.safeParse(existing?.auth)
        const storedApiKey = existingAuth.success
          ? existingAuth.data.secretText
          : undefined
        if (
          !apiKey &&
          existing?.auth &&
          new URL(existing.baseURL).origin !== new URL(baseURL).origin
        ) {
          return returnValidationErrors(updateOpenaiCompatibleSchema, {
            apiKey: {
              _errors: [t("validation.form.required")],
            },
          })
        }
        const verifyResult = await verifyOpenaiCompatibleProvider({
          apiKey: apiKey || storedApiKey,
          baseURL,
        })

        if (!verifyResult.ok) {
          if (verifyResult.reason === "unsafe_base_url") {
            return returnValidationErrors(updateOpenaiCompatibleSchema, {
              baseURL: {
                _errors: [t("openaiCompatible.validation.invalidBaseURL")],
              },
            })
          }
          return returnValidationErrors(updateOpenaiCompatibleSchema, {
            apiKey: {
              _errors: [t("validation.invalidApiKey")],
            },
          })
        }
      }

      try {
        await integrationOpenaiCompatibleService.update(
          workspaceId,
          integrationId,
          {
            ...parsedInput,
            ...(baseURL === undefined ? {} : { baseURL }),
            ...(apiKey ? { apiKey } : { apiKey: undefined }),
            ...(parsedInput.defaultModel || !parsedInput.preset
              ? {}
              : {
                  defaultModel: resolveOpenaiCompatibleDefaultModel({
                    preset: parsedInput.preset,
                  }),
                }),
          },
        )
      } catch (error) {
        if (isBaseUrlValidationError(error)) {
          return returnValidationErrors(updateOpenaiCompatibleSchema, {
            baseURL: {
              _errors: [t("openaiCompatible.validation.invalidBaseURL")],
            },
          })
        }
        if (isOpenaiCompatiblePresetAlreadyConnectedError(error)) {
          return returnValidationErrors(updateOpenaiCompatibleSchema, {
            preset: {
              _errors: [
                t("openaiCompatible.validation.presetAlreadyConnected"),
              ],
            },
          })
        }
        throw error
      }
    },
  )

const isBaseUrlValidationError = (error: unknown): error is ChatbotXException =>
  error instanceof ChatbotXException &&
  (error.code === "invalidBaseUrl" || error.code === "ssrfBlocked")
