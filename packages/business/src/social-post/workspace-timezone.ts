import { socialPostSchedulingRepository } from "@chatbotx.io/database/repositories"

const FALLBACK_TIMEZONE = "UTC"

/** The workspace's IANA time zone, `UTC` when it has none set. */
export const findWorkspaceTimezone = async (
  workspaceId: string,
): Promise<string> =>
  (await socialPostSchedulingRepository.findWorkspaceTimezone(workspaceId)) ??
  FALLBACK_TIMEZONE
