"use server"

import {
  adsRetargetService,
  startRetargetAudienceSyncShape,
} from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import { adsActionClient } from "@/lib/safe-action"

// The public endpoint keeps `channel` optional (older callers); the dialog must
// always say which channel's contacts the audience is built from.
const retargetAdRequest = startRetargetAudienceSyncShape
  .omit({ workspaceId: true })
  .extend({ channel: adsEligibleChannelTypes })
  .refine((input) => input.audienceName || input.customAudienceId, {
    message: "audienceName or customAudienceId is required",
    path: ["audienceName"],
  })

export const retargetAdAction = adsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(retargetAdRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput }) =>
    adsRetargetService.startAudienceSync({
      ...parsedInput,
      workspaceId,
    }),
  )
