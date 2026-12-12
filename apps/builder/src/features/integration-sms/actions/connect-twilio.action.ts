"use server"

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { z } from "zod"
import { workspaceActionClient } from "@/lib/safe-action"
import { connectTwilioSms } from "../lib/connect-twilio-sms"
import { connectTwilioSmsRequest } from "../schema/request"
import type { SmsNumberConnectResultResource } from "../schema/resource"

/** Typed, user-fixable failures the UI shows translated copy for. */
const smsConnectErrorCodes = [
  "TWILIO_AUTH_FAILED",
  "SMS_CONNECT_IN_PROGRESS",
  "channelHidden",
] as const
type SmsConnectErrorCode = (typeof smsConnectErrorCodes)[number]

const isSmsConnectErrorCode = (code: string): code is SmsConnectErrorCode =>
  (smsConnectErrorCodes as readonly string[]).includes(code)

/** Same function as the public `smsChannels.connectTwilio` procedure. */
export const connectTwilioSmsAction = workspaceActionClient
  .bindArgsSchemas([z.string()])
  .inputSchema(connectTwilioSmsRequest)
  .action(
    async ({
      parsedInput,
      bindArgsParsedInputs: [workspaceId],
      ctx,
    }): Promise<{
      errorCode: SmsConnectErrorCode | null
      results: SmsNumberConnectResultResource[]
    }> => {
      try {
        const { results } = await connectTwilioSms({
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
          isSmsConnectErrorCode(error.code)
        ) {
          return { errorCode: error.code, results: [] }
        }
        throw error
      }
    },
  )
