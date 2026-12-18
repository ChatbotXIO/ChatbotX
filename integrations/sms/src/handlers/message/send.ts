import { stepTypes } from "@chatbotx.io/flow-config"
import {
  ChannelError,
  ChannelErrorCategory,
  type MessageHandlers,
  type OutgoingSendResult,
} from "@chatbotx.io/sdk"
import {
  sendTwilioMessage,
  TWILIO_RECIPIENT_OPTED_OUT,
  TwilioApiError,
  TwilioAuthError,
} from "@chatbotx.io/twilio"
import { twilioCredsFromSmsAuth } from "../../lib/context"
import type { SmsAuthValue } from "../../schema"

export const SMS_MAX_TEXT_LENGTH = 1600

/**
 * SMS carries text only. A step or message it cannot send is refused, not
 * reported as sent: a non-retryable ChannelError fails the message (Error Log,
 * row settled) and a flow carries on with its next step.
 */
const notSendable = (message: string, code: string) =>
  new ChannelError(message, ChannelErrorCategory.UNKNOWN, { code })

const emptyText = () =>
  notSendable("SMS message has no text to send", "sms_empty_text")

/** Maps Twilio failures onto the shared channel error. */
const toChannelError = (err: unknown): unknown => {
  if (err instanceof TwilioAuthError) {
    return new ChannelError(err.message, ChannelErrorCategory.AUTH_FAILED, {
      code: 401,
      httpStatusCode: 401,
    })
  }
  if (err instanceof TwilioApiError) {
    if (err.code === TWILIO_RECIPIENT_OPTED_OUT) {
      return new ChannelError(err.message, ChannelErrorCategory.UNKNOWN, {
        code: String(TWILIO_RECIPIENT_OPTED_OUT),
        httpStatusCode: err.status,
      })
    }
    let category: ChannelErrorCategory = ChannelErrorCategory.UNKNOWN
    if (err.status === 429) {
      category = ChannelErrorCategory.RATE_LIMITED
    } else if (err.status >= 500) {
      category = ChannelErrorCategory.NETWORK_ERROR
    }
    return new ChannelError(err.message, category, {
      code: err.code ?? err.status,
      httpStatusCode: err.status,
    })
  }
  // fetch rejects with a TypeError (network) or an AbortError / TimeoutError
  // (the client's timeout): the send may or may not have reached Twilio.
  if (
    err instanceof TypeError ||
    (err instanceof Error &&
      (err.name === "AbortError" || err.name === "TimeoutError"))
  ) {
    return new ChannelError(err.message, ChannelErrorCategory.NETWORK_ERROR)
  }
  return err
}

async function sendText(
  auth: SmsAuthValue,
  to: string,
  text: string,
): Promise<OutgoingSendResult> {
  if (text.length > SMS_MAX_TEXT_LENGTH) {
    throw new ChannelError(
      `SMS text exceeds ${SMS_MAX_TEXT_LENGTH} characters`,
      ChannelErrorCategory.UNKNOWN,
      { code: "sms_text_too_long" },
    )
  }
  const creds = await twilioCredsFromSmsAuth(auth)
  try {
    const { sid } = await sendTwilioMessage(creds, {
      messagingServiceSid: auth.messagingServiceSid,
      from: auth.phoneNumber,
      to,
      body: text,
    })
    return { messageIds: [sid], sentCount: 1 }
  } catch (err) {
    throw toChannelError(err)
  }
}

export const sendMessage: MessageHandlers<SmsAuthValue>["sendMessage"] =
  async ({ ctx, data }) => {
    // Never send the text alone and report the files as delivered.
    if ((data.message.attachments?.length ?? 0) > 0) {
      throw notSendable(
        "SMS can only send text; this message has attachments",
        "sms_attachments_unsupported",
      )
    }
    const text = data.message.text
    if (!text?.trim()) {
      throw emptyText()
    }
    return await sendText(ctx.auth, data.contact.sourceId, text)
  }

export const sendFlowStep: MessageHandlers<SmsAuthValue>["sendFlowStep"] =
  async ({ ctx, data }) => {
    const { step } = data
    if (step.stepType !== stepTypes.enum.sendText) {
      throw notSendable(
        `SMS does not support the "${step.stepType}" flow step`,
        "sms_unsupported_step",
      )
    }
    if (!step.text?.trim()) {
      throw emptyText()
    }
    return await sendText(ctx.auth, data.contact.sourceId, step.text)
  }
