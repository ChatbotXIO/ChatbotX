import type { NextRequest } from "next/server"
import { redirectToProviderConsent } from "@/features/channel-connect/lib/redirect-to-provider-consent"

/**
 * Reached via a redirect from `/channels/create?channel=threads|zalo|tiktok`:
 * starts that channel's consent dialog with a browser-bound state (see
 * `redirectToProviderConsent`). Any other channel is a 404; Messenger and
 * WhatsApp have their own static routes.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ channel: string }> },
) {
  return await redirectToProviderConsent(req, (await params).channel)
}
