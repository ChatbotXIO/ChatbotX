import type { AiMediaJobKind } from "@chatbotx.io/database/partials"
import { isSlideshowVideoEnabled } from "@chatbotx.io/utils/post-ai-limits"
import {
  type PostStudioJobAction,
  postStudioActionByMediaKind,
} from "@chatbotx.io/worker-config"

/** The action that makes `kind` on this server: none without a handler, nor for the slideshow while it is turned off. */
export function mediaActionOf(
  kind: AiMediaJobKind,
): PostStudioJobAction | undefined {
  if (kind === "video" && !isSlideshowVideoEnabled()) {
    return
  }
  return postStudioActionByMediaKind[kind]
}
