export const percentChange = (
  current: number,
  previous: number,
): number | null =>
  previous > 0
    ? Math.round(((current - previous) / previous) * 1000) / 10
    : null
