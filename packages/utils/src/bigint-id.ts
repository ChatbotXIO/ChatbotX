const DIGITS_PATTERN = /^\d+$/
const MAX_BIGINT = 9_223_372_036_854_775_807n

/** Whether `value` fits a signed bigint id, so a `::bigint` cast or id compare cannot fail in SQL. */
export const isBigintId = (value: string): boolean =>
  DIGITS_PATTERN.test(value) &&
  value.length <= 19 &&
  BigInt(value) <= MAX_BIGINT
