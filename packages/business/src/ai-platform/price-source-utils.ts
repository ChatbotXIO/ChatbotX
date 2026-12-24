const MAX_SOURCE_BYTES = 16 * 1024 * 1024

/** Bound the remote response even if Content-Length is absent or incorrect. */
export const readPriceSource = async (response: Response): Promise<string> => {
  if (!(response.ok && response.body)) {
    throw new Error("AI pricing source unavailable")
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ""
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      size += value.byteLength
      if (size > MAX_SOURCE_BYTES) {
        throw new Error("AI pricing source exceeds size limit")
      }
      text += decoder.decode(value, { stream: true })
    }
    return text + decoder.decode()
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
}

export const priceToMicroUsd = (usd: number): number | undefined => {
  const micro = usd * 1_000_000
  const rounded = Math.round(micro)
  return Number.isSafeInteger(rounded) && Math.abs(micro - rounded) < 0.000_001
    ? rounded
    : undefined
}
