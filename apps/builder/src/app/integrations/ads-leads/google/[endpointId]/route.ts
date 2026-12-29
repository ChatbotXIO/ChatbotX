import type { NextRequest } from "next/server"
import { handleGoogleLeadRequest } from "@/features/ads/lib/handle-google-lead-request"

/**
 * Google lead form webhook. Public by design: the unguessable address resolves the workspace and
 * the ad account, and the key Google echoes in the body proves the sender (`/integrations` is a
 * public prefix, see `lib/public-routes.ts`).
 */
export const POST = async (
  request: NextRequest,
  { params }: { params: Promise<{ endpointId: string }> },
) =>
  await handleGoogleLeadRequest({
    publicId: (await params).endpointId,
    request,
  })
