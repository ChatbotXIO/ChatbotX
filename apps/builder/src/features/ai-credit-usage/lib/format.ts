export { formatAiCredit, formatExactAiCredit } from "@/lib/ai-credit-format"

export function aiCreditProgress(limit: string, used: string) {
  const max = Number(limit)
  const amount = Number(used)
  let value = amount > 0 ? 100 : 0
  if (max > 0) {
    value = Math.max(0, Math.min(100, (amount / max) * 100))
  }
  return { value, over: amount > max }
}

export const aiCreditStatusKeys = {
  pending: "aiCreditUsage.pending",
  settled: "aiCreditUsage.settled",
  failed: "aiCreditUsage.failed",
} as const

export function defaultAiCreditDates(days = 30, now = new Date()) {
  const to = now.toISOString().slice(0, 10)
  return {
    from: new Date(Date.parse(to) - (days - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10),
    to,
  }
}
