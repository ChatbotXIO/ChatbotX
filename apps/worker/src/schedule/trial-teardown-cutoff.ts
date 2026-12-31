const GRACE_DAYS = 7

/** Trials that ended at or before this moment are due for channel teardown. */
export const getTrialTeardownCutoff = (): Date =>
  new Date(Date.now() - GRACE_DAYS * 24 * 60 * 60 * 1000)
