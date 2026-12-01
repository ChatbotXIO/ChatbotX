import { encryptUtils } from "@chatbotx.io/encryption"
import {
  type ZaloPersonalAuthValue,
  type ZaloPersonalSession,
  zaloPersonalSessionSchema,
} from "../schema"

/**
 * The AES-GCM additional data binding a session blob to one Zalo account: a
 * blob copied onto another account's row fails to decrypt instead of logging
 * that row in as someone else.
 */
const sessionAad = (zaloUserId: string): string => `zaloPersonal:${zaloUserId}`

export const buildZaloPersonalAuth = async (
  zaloUserId: string,
  session: ZaloPersonalSession,
): Promise<ZaloPersonalAuthValue> => ({
  authType: "custom",
  zaloUserId,
  session: await encryptUtils.encryptObject(
    zaloPersonalSessionSchema.parse(session),
    sessionAad(zaloUserId),
  ),
})

export const readZaloPersonalSession = (
  auth: ZaloPersonalAuthValue,
): Promise<ZaloPersonalSession> =>
  encryptUtils.decryptObject(
    auth.session,
    zaloPersonalSessionSchema,
    sessionAad(auth.zaloUserId),
  )
