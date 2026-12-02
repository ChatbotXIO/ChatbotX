import { resolveLeaderboardViewCode } from "@chatbotx.io/business/leaderboard/view-link"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { LeaderboardPublicView } from "@/features/leaderboards/components/public/leaderboard-public-view"
import {
  loadPublicLeaderboardBoard,
  loadPublicLeaderboardViewer,
} from "@/features/leaderboards/lib/public-board"

export const dynamic = "force-dynamic"

const LEADERBOARD_ID_PATTERN = /^\d{1,19}$/
/** `{{leaderboard_code:<id>}}` left unfilled: the link was opened outside a flow. */
const UNFILLED_VARIABLE_PATTERN =
  /^\{\{\s*leaderboard_code:\s*(\d{1,19})\s*\}\}$/

type LeaderboardShortLinkPageProps = {
  params: Promise<{ code: string }>
}

const safeDecode = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * The leaderboard a short link opens, and the signed view token for the
 * personal bar when the path is a live personal code. A bare leaderboard id
 * (a contact without a channel) or the unfilled variable opens the board
 * without a personal bar.
 */
async function resolveShortLink(
  rawCode: string,
): Promise<{ leaderboardId: string; token: string | undefined } | null> {
  const code = safeDecode(rawCode).trim()
  if (LEADERBOARD_ID_PATTERN.test(code)) {
    return { leaderboardId: code, token: undefined }
  }
  const unfilled = UNFILLED_VARIABLE_PATTERN.exec(code)
  if (unfilled?.[1]) {
    return { leaderboardId: unfilled[1], token: undefined }
  }
  const resolved = await resolveLeaderboardViewCode(code)
  return resolved
    ? {
        leaderboardId: resolved.leaderboardId,
        token: resolved.viewToken ?? undefined,
      }
    : null
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("leaderboards")
  return { title: t("title") }
}

/**
 * Short personal leaderboard link (`/lb/<code>`), the form a flow sends with
 * `{{leaderboard_code:<id>}}`. Renders the same page as `/leaderboards`; the
 * long signed token is minted here and never appears in the message.
 */
export default async function LeaderboardShortLinkPage(
  props: LeaderboardShortLinkPageProps,
) {
  const { code } = await props.params
  const link = await resolveShortLink(code)
  if (!link) {
    notFound()
  }
  const board = await loadPublicLeaderboardBoard(link.leaderboardId)
  if (!board) {
    notFound()
  }
  const viewer = await loadPublicLeaderboardViewer(link)

  return (
    <LeaderboardPublicView
      initialBoard={board}
      initialViewer={viewer}
      token={viewer ? (link.token ?? null) : null}
    />
  )
}
