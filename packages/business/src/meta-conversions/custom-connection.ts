import {
  getDataset,
  MetaConversionsException,
} from "@chatbotx.io/integration-meta-conversions"
import { scrubSecretsInString } from "@chatbotx.io/logger"
import { ZodError } from "zod"
import { dispatchAuditRecordSafely } from "../audit/dispatcher"
import { ChatbotXException, notFoundException } from "../errors"
import { connectCustomCapi, sendAdapterFor } from "./capi-connection"
import { MetaConversionsRequestError } from "./errors"
import type {
  CapiConnectChannel,
  MetaConversionsIntegrationByChannel,
} from "./schema"

/** Who made the change; the audit entry names it, and never the credential. */
export type CustomConnectionActor = {
  /** The signed-in member of a browser call. */
  userId?: string
  /** The workspace API token of a public call. */
  apiCredentialId?: string
}

export type ConnectCustomConnectionInput<TChannel extends CapiConnectChannel> =
  {
    channel: TChannel
    integration: MetaConversionsIntegrationByChannel[TChannel]
    /** The two values Events Manager shows. */
    datasetId: string
    accessToken: string
    actor: CustomConnectionActor
    /**
     * Spends the per-workspace attempt budget; rejects (with the caller's own
     * rate-limit error) when it is used up. Called before anything reaches Meta,
     * so a flood of guesses never costs a Graph request. Required: no caller may
     * skip the limit.
     */
    spendBudget: () => Promise<void>
    /**
     * Browser only: when Meta itself refuses the pair, answer with Meta's own
     * message (scrubbed of the token) as `capiRequestFailed`, so a member sees
     * for example the missing permission. The API keeps the fixed `invalidToken`.
     */
    surfaceProviderMessage?: boolean
  }

/** Internal marker: Meta refused the pair. Carries nothing, so no text of Meta's can leak. */
class CredentialRejected extends Error {
  /** Meta's own text, only for a caller that asked to surface it. */
  readonly providerMessage: string | undefined

  constructor(providerMessage?: string) {
    super("credential rejected")
    this.name = "CredentialRejected"
    this.providerMessage = providerMessage
  }
}

/**
 * The one operation behind every way of pasting a dataset ID and access token:
 * the three builder actions and the public route call it, so the stored state is
 * identical. The pair is checked against Meta first (`getDataset`), then the
 * dataset, the encrypted token and the cleared disconnect marker are written in
 * one update, stamped with the actor.
 *
 * Any failure of that check (Meta refusing the token, an unreadable dataset, a
 * malformed value) becomes `invalidToken` with a fixed message: no provider
 * text, no cause, so the token cannot travel in an error. The token is never
 * logged and the audit entry names the destination and the actor only.
 */
export async function connectCustomConnection<
  TChannel extends CapiConnectChannel,
>(
  input: ConnectCustomConnectionInput<TChannel>,
): Promise<{ datasetId: string; capiConnected: true }> {
  const { workspaceId, id } = input.integration
  const audit = (detail: string) =>
    dispatchAuditRecordSafely(
      { userId: input.actor.userId, workspaceId, action: "update", detail },
      "audit dispatch failed after a custom Conversions API connection attempt",
    )
  const target = `${input.channel} integration #${id}${
    input.actor.apiCredentialId ? ` via ${input.actor.apiCredentialId}` : ""
  }`
  /** Records a refused attempt with its stable code: never the credential or the submitted dataset id. */
  const refuse = async (
    key: "invalidToken" | "channelUnsupported" | "notFound",
  ): Promise<never> => {
    await audit(
      `could not connect a custom Conversions API dataset to ${target}: ${key}`,
    )
    throw key === "notFound"
      ? notFoundException("Channel not found")
      : new MetaConversionsRequestError(key)
  }

  // An Instagram Business Login integration has no Page and no dataset.
  try {
    sendAdapterFor(input.channel).assertSupported(input.integration)
  } catch {
    return await refuse("channelUnsupported")
  }
  await input.spendBudget()

  let stored: MetaConversionsIntegrationByChannel[TChannel] | null
  try {
    stored = await connectCustomCapi({
      channel: input.channel,
      integration: input.integration,
      datasetId: input.datasetId,
      accessToken: input.accessToken,
      capiSettingsUpdatedById: input.actor.userId ?? null,
      validate: async (pair) => {
        try {
          return await getDataset(pair)
        } catch (error) {
          throw new CredentialRejected(
            input.surfaceProviderMessage &&
              error instanceof MetaConversionsException
              ? scrubSecretsInString(
                  error.message.replaceAll(input.accessToken, "[redacted]"),
                )
              : undefined,
          )
        }
      },
    })
  } catch (error) {
    if (error instanceof CredentialRejected && error.providerMessage) {
      await audit(
        `could not connect a custom Conversions API dataset to ${target}: invalidToken`,
      )
      throw new ChatbotXException(
        error.providerMessage,
        "capiRequestFailed",
        400,
      )
    }
    if (error instanceof CredentialRejected || error instanceof ZodError) {
      return await refuse("invalidToken")
    }
    throw error
  }
  // The write is scoped to the workspace: no row matched means the integration is not there.
  if (!stored) {
    return await refuse("notFound")
  }

  await audit(
    `connected a custom Conversions API dataset (#${input.datasetId}) to ${target}`,
  )
  return { datasetId: input.datasetId, capiConnected: true }
}
