import type { NextRequest } from "next/server"
import { startChannelConnect } from "@/features/channel-connect/lib/start-channel-connect"

const MESSENGER_SELECT_PATH = (sessionId: string) =>
  `/channels/messenger/select?session=${sessionId}`

/**
 * Reached via a redirect from `/channels/create?channel=messenger` and from
 * the Page picker's "Add more Pages" link (`forceOAuth=1`). `startChannelConnect` re-runs the auth/
 * workspace guards itself since this is a public GET endpoint, and mints a
 * `ConnectSession` synchronously when an already-granted authorization can
 * open the Page picker — a write that can't happen from a Server Component's
 * render.
 *
 * It resolves (or creates) the target workspace up front when reuse hits,
 * unlike the legacy cookie-based flow which deferred that to the OAuth
 * callback: `ConnectSession.workspaceId` is a required column, so a session
 * cannot be minted for a not-yet-existing workspace.
 */
export async function GET(req: NextRequest) {
  return await startChannelConnect(req, {
    provider: "messenger",
    selectPath: MESSENGER_SELECT_PATH,
  })
}
