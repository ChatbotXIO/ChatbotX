"use server"

import { userService } from "@chatbotx.io/business"
import { z } from "zod"
import { authActionClientAllowPendingDeletion } from "@/lib/safe-action"

export const requestAccountDeletion = authActionClientAllowPendingDeletion
  .inputSchema(z.object({ confirmation: z.literal("DELETE") }))
  .action(async ({ ctx }) => {
    await userService.requestAccountDeletion({
      actor: { userId: ctx.user.id },
      userId: ctx.user.id,
    })
    return { status: "success" as const }
  })
