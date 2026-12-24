import { encryptUtils } from "@chatbotx.io/encryption"
import { z } from "zod"
import type { TiktokEncryptedProxies } from "./proxy"

/**
 * The code or password a person types for TikTok's identity check during a
 * QR login. It travels from the builder to the worker through Redis, so it
 * is encrypted there, bound to the login (a blob moved to another login
 * fails to decrypt), and read once. Never logged.
 */
export type TiktokEncryptedVerifyValue = TiktokEncryptedProxies

/** Longest code or password accepted. */
export const MAX_TIKTOK_VERIFY_VALUE_LENGTH = 128

const verifyAad = (qrLoginId: string): string =>
  `tiktokPersonal:qr-verify:${qrLoginId}`

const storedVerifySchema = z.object({
  value: z.string().min(1).max(MAX_TIKTOK_VERIFY_VALUE_LENGTH),
})

export const encryptTiktokVerifyValue = async (
  qrLoginId: string,
  value: string,
): Promise<TiktokEncryptedVerifyValue> =>
  await encryptUtils.encryptObject({ value }, verifyAad(qrLoginId))

export const decryptTiktokVerifyValue = async (
  qrLoginId: string,
  blob: TiktokEncryptedVerifyValue,
): Promise<string> =>
  (
    await encryptUtils.decryptObject(
      blob,
      storedVerifySchema,
      verifyAad(qrLoginId),
    )
  ).value
