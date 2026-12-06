type Translate = (key: string) => string

export type TerminalKind = "invalid" | "revoked" | "expired" | "connected"

/**
 * Title and description for a link that can no longer be used. Static keys on
 * purpose: the i18n source scan verifies literal keys, not template strings.
 */
export const terminalCopy = (
  t: Translate,
  kind: TerminalKind,
): { title: string; description: string } => {
  switch (kind) {
    case "revoked":
      return { title: t("revokedTitle"), description: t("revokedDescription") }
    case "expired":
      return { title: t("expiredTitle"), description: t("expiredDescription") }
    case "connected":
      return { title: t("doneTitle"), description: t("doneDescription") }
    default:
      return { title: t("invalidTitle"), description: t("invalidDescription") }
  }
}
