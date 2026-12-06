"use server"

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { z } from "zod"
import { workspaceActionClient } from "@/lib/safe-action"
import { connectTwilio } from "../lib/connect-twilio"
import { connectTwilioRequest } from "../schema/request"
import type { TwilioNumberConnectResult } from "../schema/resource"

/** Typed, user-fixable failures the UI shows translated copy for. */
const voiceConnectErrorCodes = ["TWILIO_AUTH_FAILED", "channelHidden"] as const
type VoiceConnectErrorCode = (typeof voiceConnectErrorCodes)[number]

const isVoiceConnectErrorCode = (code: string): code is VoiceConnectErrorCode =>
  (voiceConnectErrorCodes as readonly string[]).includes(code)

/** Same function as the public `voiceChannels.connectTwilio` procedure. */
export const connectTwilioAction = workspaceActionClient
  .bindArgsSchemas([z.string()])
  .inputSchema(connectTwilioRequest)
  .action(
    async ({
      parsedInput,
      bindArgsParsedInputs: [workspaceId],
      ctx,
    }): Promise<{
      errorCode: VoiceConnectErrorCode | null
      results: TwilioNumberConnectResult[]
    }> => {
      try {
        const { results } = await connectTwilio({
          workspaceId,
          user: ctx.user,
          accountSid: parsedInput.accountSid,
          authToken: parsedInput.authToken,
          numberSids: parsedInput.numberSids,
        })
        return { errorCode: null, results }
      } catch (error) {
        if (
          error instanceof ChatbotXException &&
          isVoiceConnectErrorCode(error.code)
        ) {
          return { errorCode: error.code, results: [] }
        }
        throw error
      }
    },
  )
