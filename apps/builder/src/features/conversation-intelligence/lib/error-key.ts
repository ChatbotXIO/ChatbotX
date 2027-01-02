const reasons = {
  tooManyOccurrences: "tooManyOccurrences",
  selectCommitments: "selectCommitments",
  storageUnavailable: "error",
  reportLimit: "reportLimit",
  invalidRange: "invalidRange",
  disabled: "disabled",
  empty: "empty",
  sourceUnavailable: "sourceUnavailable",
  modelUnavailable: "modelUnavailable",
  quotaExceeded: "quotaExceeded",
  attemptBudgetExhausted: "attemptBudgetExhausted",
  dailyLimit: "dailyLimit",
  invalidOutput: "invalidOutput",
  providerError: "providerError",
  recoveryPending: "recoveryPending",
  conflict: "conflict",
  forbidden: "forbidden",
} as const
export function intelligenceErrorKey(error: unknown) {
  if (
    error &&
    typeof error === "object" &&
    "data" in error &&
    error.data &&
    typeof error.data === "object" &&
    "reason" in error.data &&
    typeof error.data.reason === "string" &&
    Object.hasOwn(reasons, error.data.reason)
  ) {
    return reasons[error.data.reason as keyof typeof reasons]
  }
  if (error && typeof error === "object" && "status" in error) {
    if (error.status === 403) {
      return "forbidden"
    }
    if (error.status === 404) {
      return "sourceUnavailable"
    }
    if (error.status === 409) {
      return "conflict"
    }
  }
  return "error"
}
