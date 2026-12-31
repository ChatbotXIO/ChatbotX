"use server"

import {
  previewLegalPagesSchema,
  tenantLegalPagesService,
} from "@chatbotx.io/business/tenant-legal-pages"
import { platformAdminActionClient } from "@/lib/safe-action"

/** One document filled from the saved details plus the values on screen; stores nothing. */
export const previewLegalPagesAction = platformAdminActionClient
  .inputSchema(previewLegalPagesSchema)
  .action(
    async ({ ctx, parsedInput }) =>
      await tenantLegalPagesService.preview({
        scope: { kind: "owner", ownerId: ctx.user.id },
        input: parsedInput,
      }),
  )
