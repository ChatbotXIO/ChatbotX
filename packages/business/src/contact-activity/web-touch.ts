import type { DatabaseClient } from "@chatbotx.io/database/client"
import type { ContactActivityTextReferenceType } from "@chatbotx.io/database/partials"
import { logger } from "../logger"
import { contactActivityEnv } from "./keys"
import { type ContactActivityEntry, contactActivityService } from "./service"
import { contactActivityTextReferenceService } from "./text-reference"
import { isSameWebTouchSet, toWebTouchValues } from "./web-source"

/** A page or campaign parameter a contact visited, as a dictionary id. */
export type WebTouchReference = {
  referenceId: string
  referenceType: ContactActivityTextReferenceType
}

/**
 * The web side of a contact's touches: the page a webchat visitor is on and
 * its campaign parameters, recorded as `webPageVisited` activity.
 */
class WebTouchService {
  /**
   * The dictionary ids of a page URL's page and parameters. Resolves before
   * and outside the caller's transaction. A page that is not recordable, or
   * one the workspace's dictionary has no room for, is simply absent; a
   * dictionary failure is logged and yields nothing, so it never fails the
   * guest creation or message that asked.
   */
  async resolve(input: {
    url: string | null | undefined
    workspaceId: string
  }): Promise<WebTouchReference[]> {
    // Kill switch: nothing would be recorded, so no dictionary row either.
    const values =
      input.url && contactActivityEnv().CONTACT_ACTIVITY_WRITES_ENABLED
        ? toWebTouchValues(input.url)
        : []
    if (values.length === 0) {
      return []
    }

    try {
      const rows = await contactActivityTextReferenceService.resolve({
        values,
        workspaceId: input.workspaceId,
      })
      return rows.map(({ id, referenceType }) => ({
        referenceId: id,
        referenceType,
      }))
    } catch (err) {
      logger.warn(
        { err, workspaceId: input.workspaceId },
        "contact-activity: could not resolve the web touches",
      )
      return []
    }
  }

  private hasChanged(input: {
    currentUrl: string | null | undefined
    previousUrl: string | null | undefined
  }): boolean {
    return Boolean(
      input.currentUrl &&
        input.currentUrl !== input.previousUrl &&
        !isSameWebTouchSet(
          toWebTouchValues(input.currentUrl),
          input.previousUrl ? toWebTouchValues(input.previousUrl) : [],
        ),
    )
  }

  /**
   * The touches of a visitor's message against the page stored for the visitor.
   * `changed` is what to record as visits: when the canonical set of the new URL
   * equals the stored one the visit was recorded already and it is empty,
   * with nothing read or written. `full`, only when `wantFullSet` (what the
   * contact's origin needs), is the message's whole set: `changed` when the set
   * changed, else `knownFullSet` when the caller has it, else one `resolve`.
   * At most one dictionary read per message, none for an unchanged page that
   * does not want the full set.
   */
  async resolveForMessage(input: {
    currentUrl: string | null | undefined
    knownFullSet?: WebTouchReference[]
    previousUrl: string | null | undefined
    wantFullSet: boolean
    workspaceId: string
  }): Promise<{
    changed: WebTouchReference[]
    full: WebTouchReference[] | undefined
  }> {
    const resolveCurrent = () =>
      this.resolve({ url: input.currentUrl, workspaceId: input.workspaceId })

    if (this.hasChanged(input)) {
      const changed = await resolveCurrent()
      return { changed, full: input.wantFullSet ? changed : undefined }
    }
    if (!input.wantFullSet) {
      return { changed: [], full: undefined }
    }
    return { changed: [], full: input.knownFullSet ?? (await resolveCurrent()) }
  }

  /**
   * Records the visit in the caller's transaction. It runs in a savepoint of
   * its own, so a failed write is logged and rolled back alone: the caller's
   * transaction stays usable and the message or guest it carries is kept.
   */
  async record(input: {
    contactId: string
    occurredAt: Date
    references: WebTouchReference[]
    tx: DatabaseClient
    workspaceId: string
  }): Promise<void> {
    if (input.references.length === 0) {
      return
    }

    const entries: ContactActivityEntry[] = input.references.map(
      ({ referenceId, referenceType }) => ({
        activityType: "webPageVisited",
        contactId: input.contactId,
        occurredAt: input.occurredAt,
        referenceId,
        referenceType,
      }),
    )
    try {
      await input.tx.transaction((savepoint) =>
        contactActivityService.record({
          entries,
          tx: savepoint,
          workspaceId: input.workspaceId,
        }),
      )
    } catch (err) {
      logger.error(
        { err, contactId: input.contactId, workspaceId: input.workspaceId },
        "contact-activity: could not record the web touches",
      )
    }
  }
}

export const webTouchService = new WebTouchService()
