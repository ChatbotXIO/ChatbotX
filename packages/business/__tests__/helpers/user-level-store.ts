import type { QuotaLevelStore } from "../../src/quota-shared/level-store"

type Fn = (...args: never[]) => unknown

/**
 * Test double of `userQuotaService.forUser`: binds a mocked, id-keyed
 * `userQuotaService` to one user id, the way the real `forUser` does.
 */
export const mockUserLevelStore = (
  service: Record<string, unknown>,
  userId: string,
): QuotaLevelStore => {
  const call =
    (name: string) =>
    (...args: unknown[]) =>
      (service[name] as Fn)(...([userId, ...args] as never[]))
  return {
    id: userId,
    admit: call("admit") as QuotaLevelStore["admit"],
    commitAdmission: call(
      "commitAdmission",
    ) as QuotaLevelStore["commitAdmission"],
    consume: call("consume") as QuotaLevelStore["consume"],
    getQuota: call("getForUser") as QuotaLevelStore["getQuota"],
    getRemainingSlots: call(
      "getRemainingSlots",
    ) as QuotaLevelStore["getRemainingSlots"],
    hasCapacity: call("hasCapacity") as QuotaLevelStore["hasCapacity"],
    incrementBy: call("incrementBy") as QuotaLevelStore["incrementBy"],
    isLimitReached: call("isLimitReached") as QuotaLevelStore["isLimitReached"],
    // The real service takes the limit user id after the scope.
    isTeamMemberLimitReached: (scope, additionalCount) =>
      (service.isTeamMemberLimitReached as Fn)(
        ...((additionalCount === undefined
          ? [scope, userId]
          : [scope, userId, additionalCount]) as never[]),
      ) as Promise<boolean>,
    releaseBy: call("releaseBy") as QuotaLevelStore["releaseBy"],
    revokeAdmission: call(
      "revokeAdmission",
    ) as QuotaLevelStore["revokeAdmission"],
  }
}
