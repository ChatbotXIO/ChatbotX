"use server"

import {
  type MetaCapiEventChannel,
  metaCapiEventChannelSchema,
} from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { getTranslations } from "next-intl/server"
import { z } from "zod"
import { connectCustomCapiFor } from "@/features/meta-conversions/lib/capi-operations"
import { customConnectionBudget } from "@/features/meta-conversions/lib/custom-connection-budget"
import { integrationNotFoundErrorKey } from "@/features/meta-conversions/lib/find-capi-integration"
import { customCapiConnectionFields } from "@/features/meta-conversions/schema/custom-connection"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceActionClient } from "@/lib/safe-action"

type ChannelSpecifics = {
  unsupportedKey?: "instagramRequiresFacebook"
  surfaceProviderMessage?: boolean
}

/** What differs per channel in how a refused connect reads: only Instagram and WhatsApp have anything of their own. */
const channelSpecifics: Partial<
  Record<MetaCapiEventChannel, ChannelSpecifics>
> = {
  instagram: { unsupportedKey: "instagramRequiresFacebook" },
  whatsapp: { surfaceProviderMessage: true },
}

/** The browser twin of `{channel}Channels.connectCustomCapi`: the same operation, behind the super-admin gate. */
export const connectCustomCapiAction = workspaceActionClient
  .inputSchema(
    z.object({
      channel: metaCapiEventChannelSchema,
      ...customCapiConnectionFields,
    }),
  )
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .action(
    async ({
      parsedInput: { channel, ...connection },
      bindArgsParsedInputs: [workspaceId, integrationId],
      ctx,
    }) => {
      const t = await getTranslations("metaConversions.errors")
      await assertWorkspaceSuperAdmin(workspaceId)
      const specifics = channelSpecifics[channel] ?? {}

      await connectCustomCapiFor({
        channel,
        workspaceId,
        integrationId,
        ...connection,
        actor: { userId: ctx.user.id },
        spendBudget: customConnectionBudget(workspaceId),
        messages: {
          notFound: t(integrationNotFoundErrorKey[channel]),
          invalidToken: t("invalidToken"),
          ...(specifics.unsupportedKey && {
            channelUnsupported: t(specifics.unsupportedKey),
          }),
          rateLimited: t("customConnectionRateLimited"),
        },
        surfaceProviderMessage: specifics.surfaceProviderMessage,
      })

      return { success: true }
    },
  )
