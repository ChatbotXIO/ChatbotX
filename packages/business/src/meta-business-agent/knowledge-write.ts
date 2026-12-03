import { logger } from "../logger"
import {
  isMetaBusinessAgentFailure,
  isMetaBusinessAgentFailureCode,
  metaBusinessAgentOutcomeUnknownException,
  metaBusinessAgentUnavailableException,
} from "./errors"

/**
 * A create or update whose answer never arrived (timeout, 5xx) may still have
 * been applied. It is never sent again: the list is read and the item matched
 * exactly. One match is the result; none means Meta did not apply it (the
 * caller may retry); several cannot be told apart; a list that fails too leaves
 * the outcome unknown.
 */
export const reconcileUnknownOutcome = async <TItem>(
  error: unknown,
  list: () => Promise<TItem[]>,
  isMatch: (item: TItem) => boolean,
): Promise<TItem> => {
  if (!(isMetaBusinessAgentFailure(error) && error.outcomeUnknown)) {
    throw error
  }
  let items: TItem[]
  try {
    items = await list()
  } catch (listError) {
    // Neither the write's answer nor the list arrived: it may or may not have
    // been applied, and only a later create's own list check can tell.
    logger.warn(
      { err: listError },
      "Could not reconcile an unknown Meta Business Agent knowledge write",
    )
    throw metaBusinessAgentOutcomeUnknownException()
  }
  const matches = items.filter(isMatch)
  if (matches.length === 1 && matches[0]) {
    return matches[0]
  }
  throw matches.length === 0
    ? metaBusinessAgentUnavailableException()
    : metaBusinessAgentOutcomeUnknownException()
}

/**
 * The item a create already produced, found by the pre-create list: exactly one
 * match is the result, none means create. Several cannot be told apart (an
 * earlier ambiguous outcome, or genuine duplicates), so the result stays unknown
 * instead of pointing at an arbitrary one.
 */
export const findExistingCreate = <TItem>(
  items: TItem[],
  isMatch: (item: TItem) => boolean,
): TItem | null => {
  const matches = items.filter(isMatch)
  if (matches.length > 1) {
    throw metaBusinessAgentOutcomeUnknownException()
  }
  return matches[0] ?? null
}

/** Sends the change once; an unknown outcome is reconciled by listing, never re-sent. */
export const writeOnce = async <TItem>(
  send: () => Promise<TItem>,
  list: () => Promise<TItem[]>,
  isMatch: (item: TItem) => boolean,
): Promise<TItem> => {
  try {
    return await send()
  } catch (error) {
    return await reconcileUnknownOutcome(error, list, isMatch)
  }
}

/** Deleting what is already gone is the goal reached. */
export const deleteIfPresent = async (
  remove: () => Promise<void>,
): Promise<void> => {
  try {
    await remove()
  } catch (error) {
    if (!isMetaBusinessAgentFailureCode(error, "notFound")) {
      throw error
    }
  }
}

/**
 * A delete whose answer cannot be trusted (Meta answers a second website delete
 * with a 500 instead of a 404). A not-found answer is done. An unknown outcome is
 * settled by listing: the item gone is done, still present means the delete was
 * not applied (the caller may retry), and a list that fails too leaves the
 * outcome unknown.
 */
export const deleteConfirmed = async <TItem>(
  remove: () => Promise<void>,
  list: () => Promise<TItem[]>,
  isTarget: (item: TItem) => boolean,
): Promise<void> => {
  try {
    await deleteIfPresent(remove)
  } catch (error) {
    if (!(isMetaBusinessAgentFailure(error) && error.outcomeUnknown)) {
      throw error
    }
    let items: TItem[]
    try {
      items = await list()
    } catch (listError) {
      logger.warn(
        { err: listError },
        "Could not reconcile an unknown Meta Business Agent delete",
      )
      throw metaBusinessAgentOutcomeUnknownException()
    }
    if (items.some(isTarget)) {
      throw metaBusinessAgentUnavailableException()
    }
  }
}
