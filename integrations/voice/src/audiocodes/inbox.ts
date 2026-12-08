const NON_DIGITS = /\D/g

const digitsOf = (value: string): string => value.replace(NON_DIGITS, "")

/**
 * The AudioCodes inbox a LiveHub call is for. The `start` activity's `callee`
 * is compared digits only (LiveHub may send it without `+`, or SIP-formatted)
 * against each AudioCodes number of the workspace. When it matches none (the
 * LiveHub test button sends `"LiveHub"`) and the workspace has exactly one
 * AudioCodes number, that one is used; otherwise null (the caller hears the
 * fallback line).
 */
export function resolveAudioCodesInbox(
  rows: Array<{ inboxId: string; phoneNumber: string; provider: string }>,
  callee: string | null,
): string | null {
  const audiocodes = rows.filter((row) => row.provider === "audiocodes")
  const wanted = callee ? digitsOf(callee) : ""
  if (wanted) {
    const match = audiocodes.find((row) => digitsOf(row.phoneNumber) === wanted)
    if (match) {
      return match.inboxId
    }
  }
  return audiocodes.length === 1 ? (audiocodes[0]?.inboxId ?? null) : null
}
