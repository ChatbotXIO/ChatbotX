/** The protocol this build speaks: 1 = compatibility release, 2 = the receipt engine, 3 = the features release, 4 = processes Google lead receipts, 5 = recognises test leads we created, 6 = records lead status signals and scrubs them on erasure. */
export const ADS_LEAD_PROTOCOL = 6

/** What switching receipts on requires of a process: the receipt engine, not this build's own protocol. */
export const ADS_LEAD_PROCESSING_FLOOR_AT_ENABLE = 2

/**
 * What the first export, retention redaction or conversation lead requires of every process
 * that processes receipts or erases (the features release): older processes then refuse.
 */
export const ADS_LEAD_FEATURES_FLOOR = 3

/**
 * What the first Google lead receipt requires of every process that processes receipts or
 * erases: an older worker would end a Google receipt as a failure it cannot retry.
 */
export const ADS_LEAD_GOOGLE_FLOOR = 4

/**
 * What the first test lead we create requires of every process that processes receipts: an older
 * worker would take the test lead for a real one (contact, counter, event, trigger).
 */
export const ADS_LEAD_TEST_LEAD_FLOOR = 5

/**
 * What the first ad account set up to report lead stages requires of every process that
 * changes a lead's status or erases: an older one would change a status without recording its
 * signal, or erase a lead without scrubbing the signal's copy of the click.
 */
export const ADS_LEAD_SIGNALS_FLOOR = 6

/**
 * Whether a webhook delivery reaches a durable receipt before the vendor is answered (the
 * receipt boundary of the ingress, `ads-lead/ingress.ts`). The rollout controller refuses to
 * turn receipts on while this is false. Receipts stay off until the controller flips them.
 */
export const ADS_LEAD_INGRESS_READY = true

export const ADS_LEAD_HEARTBEAT_INTERVAL_MS = 30_000
