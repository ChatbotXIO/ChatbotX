// @vitest-environment node

/**
 * Real-SQL check of the `ContactActivity` allowed-pair CHECK against the
 * registry: every registered pair is accepted, every other combination and every
 * unscoped pair with a parent id is rejected. Runs only against an explicitly
 * configured local database after the approved migrations have been applied.
 */

import { createId } from "@chatbotx.io/utils"
import { Client } from "pg"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import {
  CONTACT_ACTIVITY_ALLOWED_PAIRS,
  contactActivityReferenceTypes,
  contactActivityTypes,
  UNSCOPED_PARENT_REFERENCE_ID,
} from "../../src/partials/contact-activity"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const PAIR_CHECK = "ContactActivity_allowed_pair_check"
const SCOPED_PARENT_ID = "9"

describe.skipIf(!databaseUrl)("contact activity pair check", () => {
  let client: Client
  const workspaceId = createId()

  const insertOutcome = async (input: {
    activityType: string
    parentReferenceId: string
    referenceType: string
  }) => {
    try {
      await client.query(
        `INSERT INTO "ContactActivity"
           ("workspaceId", "contactId", "activityType", "referenceType",
            "parentReferenceId", "referenceId", "firstOccurredAt")
         VALUES ($1, $2, $3, $4, $5, $6, now())`,
        [
          workspaceId,
          createId(),
          input.activityType,
          input.referenceType,
          input.parentReferenceId,
          "5",
        ],
      )
      return "accepted"
    } catch (error) {
      return (error as { constraint?: string }).constraint ?? "other error"
    }
  }

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
  })

  afterEach(async () => {
    await client.query(
      `DELETE FROM "ContactActivity" WHERE "workspaceId" = $1`,
      [workspaceId],
    )
  })

  afterAll(async () => {
    await client?.end()
  })

  test("accepts every registered pair with its parent shape", async () => {
    const outcomes: Record<string, string> = {}
    for (const pair of CONTACT_ACTIVITY_ALLOWED_PAIRS) {
      outcomes[`${pair.activityType}:${pair.referenceType}`] =
        await insertOutcome({
          activityType: pair.activityType,
          parentReferenceId: pair.parentScoped
            ? SCOPED_PARENT_ID
            : UNSCOPED_PARENT_REFERENCE_ID,
          referenceType: pair.referenceType,
        })
    }

    expect(
      Object.entries(outcomes).filter(([, outcome]) => outcome !== "accepted"),
    ).toEqual([])
  })

  test("rejects every combination that is not registered and every wrong parent shape", async () => {
    const registered = new Set(
      CONTACT_ACTIVITY_ALLOWED_PAIRS.map(
        (pair) => `${pair.activityType}:${pair.referenceType}`,
      ),
    )
    const rejected: Record<string, string> = {}
    for (const activityType of contactActivityTypes.options) {
      for (const referenceType of contactActivityReferenceTypes.options) {
        if (!registered.has(`${activityType}:${referenceType}`)) {
          rejected[`${activityType}:${referenceType}`] = await insertOutcome({
            activityType,
            parentReferenceId: UNSCOPED_PARENT_REFERENCE_ID,
            referenceType,
          })
        }
      }
    }
    for (const pair of CONTACT_ACTIVITY_ALLOWED_PAIRS) {
      rejected[`${pair.activityType}:${pair.referenceType}:parent`] =
        await insertOutcome({
          activityType: pair.activityType,
          parentReferenceId: pair.parentScoped
            ? UNSCOPED_PARENT_REFERENCE_ID
            : SCOPED_PARENT_ID,
          referenceType: pair.referenceType,
        })
    }

    expect(Object.keys(rejected).length).toBeGreaterThan(
      CONTACT_ACTIVITY_ALLOWED_PAIRS.length,
    )
    expect(
      Object.entries(rejected).filter(([, outcome]) => outcome !== PAIR_CHECK),
    ).toEqual([])
  })
})
