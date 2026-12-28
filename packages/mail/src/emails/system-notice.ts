import { type BaseEmailProps, buildSystemEmail, esc } from "./base-template"

export type SystemNoticeProps = BaseEmailProps & {
  /** Plain-text message; escaped, never interpreted as markup. */
  message: string
  actionLabel: string
  actionUrl: string
}

/** A short notice (e.g. license expiry, low AI credit) with one call to action. */
export function buildSystemNoticeMjml(props: SystemNoticeProps): string {
  const body = `
    <mj-section padding="8px 0">
      <mj-column>
        <mj-text padding="0 0 16px 0">${esc(props.message)}</mj-text>
        <mj-button href="${esc(props.actionUrl)}" align="left" padding="0">${esc(props.actionLabel)}</mj-button>
      </mj-column>
    </mj-section>`
  return buildSystemEmail(props, body)
}
