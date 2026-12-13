import {
  type ContactActivityTextReferenceRow,
  type ContactActivityTextValue,
  contactActivityTextReferenceRepository,
} from "@chatbotx.io/database/repositories/contact-activity"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"
import { websiteSearchPrefixes } from "./web-source"

/**
 * Most dictionary rows (pages and parameters together) a workspace keeps. The
 * text comes from a visitor's browser, so its growth must be bounded. The
 * bound is approximate by decision: concurrent requests may cross it by a few
 * rows, and no request ever waits on a lock.
 */
export const CONTACT_ACTIVITY_TEXT_REFERENCE_MAX_PER_WORKSPACE = 5000
/** How long a workspace's cached row count lives before it is re-read from the table. */
export const CONTACT_ACTIVITY_TEXT_REFERENCE_COUNT_TTL_SECONDS = 60 * 60
/** At most one over-cap warning per workspace in this window. */
const CAP_WARNING_INTERVAL_SECONDS = 60 * 60

const countKey = (workspaceId: string) =>
  `contact-activity:text-reference-count:${workspaceId}`
const warningKey = (workspaceId: string) =>
  `contact-activity:text-reference-cap-warning:${workspaceId}`

const valueKey = ({ referenceType, value }: ContactActivityTextValue) =>
  `${referenceType}:${value}`

/**
 * Resolves page and parameter text to dictionary ids. It runs before and
 * outside the caller's transaction (every call is autocommit), so a caller
 * that holds the quota transaction or a conversation row lock never also holds
 * an uncommitted entry of the dictionary's unique index; the caller's
 * transaction receives ids only.
 */
class ContactActivityTextReferenceService {
  /**
   * The workspace's row count: the cached counter, seeded from the table when
   * absent. Redis only saves the count query; when it fails the table answers
   * for this call.
   */
  private async currentCount(workspaceId: string): Promise<number> {
    const countFromTable = () =>
      contactActivityTextReferenceRepository.countUpTo({
        limit: CONTACT_ACTIVITY_TEXT_REFERENCE_MAX_PER_WORKSPACE + 1,
        workspaceId,
      })

    let cached: number | null = null
    try {
      cached = await distributedStore.getNumber(countKey(workspaceId))
    } catch (err) {
      logger.warn(
        { err, workspaceId },
        "contact-activity: text reference counter unavailable, counting the table",
      )
      return await countFromTable()
    }
    if (cached !== null) {
      return cached
    }

    const seed = await countFromTable()
    try {
      await distributedStore.setNumberIfNotExists(
        countKey(workspaceId),
        seed,
        CONTACT_ACTIVITY_TEXT_REFERENCE_COUNT_TTL_SECONDS,
      )
    } catch (err) {
      logger.warn(
        { err, workspaceId },
        "contact-activity: could not seed the text reference counter",
      )
    }
    return seed
  }

  private async advanceCount(workspaceId: string, inserted: number) {
    try {
      // No TTL: the expiry set at seeding stays, so an active workspace is
      // still re-counted from the table every hour and any drift is corrected.
      // A missing key stays missing: the next call reseeds it from the table.
      await distributedStore.incrementCounter(countKey(workspaceId), inserted)
    } catch (err) {
      logger.warn(
        { err, workspaceId },
        "contact-activity: could not advance the text reference counter",
      )
    }
  }

  private async warnCapReached(workspaceId: string, missing: number) {
    try {
      const first = await distributedStore.setNumberIfNotExists(
        warningKey(workspaceId),
        1,
        CAP_WARNING_INTERVAL_SECONDS,
      )
      if (!first) {
        return
      }
    } catch {
      // The counter failure was already logged; stay quiet rather than warn per call.
      return
    }
    logger.warn(
      {
        cap: CONTACT_ACTIVITY_TEXT_REFERENCE_MAX_PER_WORKSPACE,
        missing,
        workspaceId,
      },
      "contact-activity: text reference cap reached, new pages and parameters are not recorded",
    )
  }

  /**
   * One page of a workspace's stored pages or parameters, by id. `search` is
   * what a user typed: it is read as {@link websiteSearchPrefixes} (a blank one
   * is no search, one longer than any stored value matches nothing). A read
   * only: it never inserts and never touches the row counter.
   */
  async list(input: {
    afterId?: string
    limit: number
    referenceType: ContactActivityTextValue["referenceType"]
    search?: string
    workspaceId: string
  }): Promise<ContactActivityTextReferenceRow[]> {
    const { search, ...page } = input
    const prefixes = search
      ? websiteSearchPrefixes(input.referenceType, search)
      : undefined
    return await contactActivityTextReferenceRepository.list({
      ...page,
      prefixes,
    })
  }

  /** Names (the stored text) of the values behind these ids, for a filter that references them. */
  async listLabelsByIds(input: {
    ids: string[]
    referenceType: ContactActivityTextValue["referenceType"]
    workspaceId: string
  }): Promise<{ id: string; name: string }[]> {
    const rows = await contactActivityTextReferenceRepository.findByIds(input)
    return rows.map((row) => ({ id: row.id, name: row.value }))
  }

  /**
   * The ids of the values, creating the missing ones while the workspace is
   * under its cap. Over the cap the new values are left out of the result (no
   * activity is written for them) and the existing ones keep working.
   */
  async resolve(input: {
    values: ContactActivityTextValue[]
    workspaceId: string
  }): Promise<ContactActivityTextReferenceRow[]> {
    const { workspaceId } = input
    const values = Array.from(
      new Map(input.values.map((item) => [valueKey(item), item])).values(),
    )
    if (values.length === 0) {
      return []
    }

    const found = await contactActivityTextReferenceRepository.findByValues({
      values,
      workspaceId,
    })
    const foundKeys = new Set(found.map(valueKey))
    const missing = values.filter((item) => !foundKeys.has(valueKey(item)))
    if (missing.length === 0) {
      return found
    }

    const count = await this.currentCount(workspaceId)
    if (
      count + missing.length >
      CONTACT_ACTIVITY_TEXT_REFERENCE_MAX_PER_WORKSPACE
    ) {
      await this.warnCapReached(workspaceId, missing.length)
      return found
    }

    const inserted =
      await contactActivityTextReferenceRepository.insertIgnoringConflicts({
        values: missing,
        workspaceId,
      })
    await this.advanceCount(workspaceId, inserted.length)

    // A value a concurrent request inserted first returned no row here.
    const insertedKeys = new Set(inserted.map(valueKey))
    const raced = missing.filter((item) => !insertedKeys.has(valueKey(item)))
    const resolvedRaced =
      raced.length > 0
        ? await contactActivityTextReferenceRepository.findByValues({
            values: raced,
            workspaceId,
          })
        : []

    return [...found, ...inserted, ...resolvedRaced]
  }
}

export const contactActivityTextReferenceService =
  new ContactActivityTextReferenceService()
