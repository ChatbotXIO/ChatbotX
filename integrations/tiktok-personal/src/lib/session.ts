import { encryptUtils } from "@chatbotx.io/encryption"
import {
  type TiktokPersonalAuthValue,
  type TiktokPersonalSession,
  tiktokPersonalSessionSchema,
} from "../schema"

/**
 * The AES-GCM additional data binding a session blob to one TikTok account: a
 * blob copied onto another account's row fails to decrypt instead of logging
 * that row in as someone else.
 */
const sessionAad = (tiktokUserId: string): string =>
  `tiktokPersonal:${tiktokUserId}`

export const buildTiktokPersonalAuth = async (
  tiktokUserId: string,
  session: TiktokPersonalSession,
): Promise<TiktokPersonalAuthValue> => ({
  authType: "custom",
  tiktokUserId,
  session: await encryptUtils.encryptObject(
    tiktokPersonalSessionSchema.parse(session),
    sessionAad(tiktokUserId),
  ),
})

export const readTiktokPersonalSession = (
  auth: TiktokPersonalAuthValue,
): Promise<TiktokPersonalSession> =>
  encryptUtils.decryptObject(
    auth.session,
    tiktokPersonalSessionSchema,
    sessionAad(auth.tiktokUserId),
  )
