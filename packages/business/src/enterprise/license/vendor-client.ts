/** The vendor server is remote; never let a hung request wedge a caller. */
const VENDOR_TIMEOUT_MS = 10_000

/**
 * POSTs `body` as JSON to a license-vendor URL with the one shared timeout.
 * Returns the response, or the transport error: each caller maps those onto
 * its own reason vocabulary and reads the body only when it needs to.
 */
export const postLicenseVendor = async (
  url: string,
  body: Record<string, unknown>,
): Promise<{ ok: true; response: Response } | { ok: false; err: unknown }> => {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS),
    })
    return { ok: true, response }
  } catch (err) {
    return { ok: false, err }
  }
}
