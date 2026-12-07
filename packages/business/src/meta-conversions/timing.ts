import {
  type MetaCapiActionSource,
  metaCapiActionSourcePolicy,
} from "@chatbotx.io/utils/meta-capi"
import { MS_PER_DAY } from "../conversions/local-days"

const MS_PER_MINUTE = 60 * 1000

/** A pending event past this age with no live job is considered stranded. */
export const STRANDED_PENDING_AFTER_MS = 10 * MS_PER_MINUTE
/** A lease older than this belongs to a crashed worker. */
export const STALE_CLAIM_AFTER_MS = 15 * MS_PER_MINUTE
/**
 * The whole-call deadline of every queued send to Meta (Meta CAPI, Auto send, the
 * WhatsApp client): well under `STALE_CLAIM_AFTER_MS`, so a send that hangs ends as
 * `outcomeUnknown` by its own worker long before the sweep could take its lease.
 */
export const QUEUED_SEND_DEADLINE_MS = MS_PER_MINUTE
/**
 * How long Meta still accepts an event of this action source, by its
 * `event_time`: `maxEventAgeDays` of the source's policy (7 days, 62 for
 * in-store). An event still unsent after this is not worth sending.
 */
export const maxEventAgeMs = (actionSource: MetaCapiActionSource): number =>
  metaCapiActionSourcePolicy[actionSource].maxEventAgeDays * MS_PER_DAY

/** The longest any send accepts an event: how old an event can be, by its `occurredAt`, on the day it is delivered. */
export const MAX_DELIVERY_LAG_MS =
  Math.max(
    ...Object.values(metaCapiActionSourcePolicy).map(
      (policy) => policy.maxEventAgeDays,
    ),
  ) * MS_PER_DAY

/** The oldest `event_time` Meta accepts for this action source at `now`. */
export const oldestAcceptedOccurredAt = (
  actionSource: MetaCapiActionSource,
  now: Date,
): Date => new Date(now.getTime() - maxEventAgeMs(actionSource))
/** Rows read per window per sweep run. */
export const SWEEP_LIMIT = 200
