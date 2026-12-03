import { validationException } from "../errors"
import { checkSsrfSafety } from "../net/ssrf-guard"

/**
 * The checks ChatbotX puts on every URL it hands to Meta (websites, a
 * connection's base and token URLs): https, no credentials, and a host that is
 * public after DNS. This is ChatbotX policy: Meta's own checks are undocumented
 * (it accepted http, 127.0.0.1 and unresolvable hosts when probed).
 */
export const assertAllowedUrl = async (
  field: string,
  rawUrl: string,
): Promise<void> => {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw validationException(field, "Enter a full web address (https://...)")
  }
  if (url.protocol !== "https:") {
    throw validationException(field, "The address must start with https://")
  }
  if (url.username || url.password) {
    throw validationException(
      field,
      "The address cannot contain a username or password",
    )
  }
  if ((await checkSsrfSafety(rawUrl)).unsafe) {
    throw validationException(field, "This address is not reachable publicly")
  }
}
