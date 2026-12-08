import { TELEGRAM_CAPTION_MAX_LENGTH } from "../constants"

/** Whether text fits a media caption as it is. */
export const fitsTelegramCaption = (text: string): boolean =>
  text.length <= TELEGRAM_CAPTION_MAX_LENGTH

/**
 * A caption Telegram accepts, or `undefined` for none. Publish already caps
 * the authored caption, but variables can grow it past the limit, so it is
 * cut here without splitting a surrogate pair rather than failing the send.
 */
export const toTelegramCaption = (
  caption: string | null | undefined,
): string | undefined => {
  if (!caption?.trim()) {
    return
  }
  if (fitsTelegramCaption(caption)) {
    return caption
  }
  let cut = caption.slice(0, TELEGRAM_CAPTION_MAX_LENGTH)
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd8_00 && last <= 0xdb_ff) {
    cut = cut.slice(0, -1)
  }
  return cut
}
