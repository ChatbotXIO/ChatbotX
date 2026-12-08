// @vitest-environment node

/**
 * `voiceAudioCodesEndpointService` against Postgres. Rows are committed (the
 * concurrency case needs two connections) and removed in `afterEach`.
 * Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { db, eq, inArray } from "@chatbotx.io/database/client"
import {
  inboxModel,
  integrationVoiceModel,
  userModel,
  voiceAudioCodesEndpointModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, describe, expect, test } from "vitest"
import { voiceAudioCodesEndpointService } from "../src/integration-voice/audiocodes-endpoint"
import {
  generateVoiceAudioCodesToken,
  hashToken,
} from "../src/workspace-api-token/credentials"

const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

const databaseUrl = realDatabaseUrl()
const createdUserIds: string[] = []

const seedWorkspace = async (): Promise<string> => {
  const ownerId = createId()
  const workspaceId = createId()
  await db.insert(userModel).values({
    id: ownerId,
    email: `voice-ac-endpoint-${ownerId}@example.test`,
    name: "AudioCodes endpoint test owner",
  })
  await db.insert(workspaceModel).values({
    id: workspaceId,
    ownerId,
    name: "AudioCodes endpoint test workspace",
  })
  createdUserIds.push(ownerId)
  return workspaceId
}

afterEach(async () => {
  if (createdUserIds.length === 0) {
    return
  }
  const ids = createdUserIds.splice(0)
  // Workspace rows cascade to the endpoint, inbox and voice rows.
  await db.delete(workspaceModel).where(inArray(workspaceModel.ownerId, ids))
  await db.delete(userModel).where(inArray(userModel.id, ids))
})

describe("generateVoiceAudioCodesToken", () => {
  test("has the cbx_voice_ prefix and a 12-char tokenPrefix", async () => {
    const credentials = await generateVoiceAudioCodesToken()
    expect(credentials.token.startsWith("cbx_voice_")).toBe(true)
    expect(credentials.tokenPrefix).toHaveLength(12)
    expect(credentials.token.startsWith(credentials.tokenPrefix)).toBe(true)
    expect(credentials.tokenHash).toBe(await hashToken(credentials.token))
  })
})

describe.skipIf(!databaseUrl)("voiceAudioCodesEndpointService", () => {
  test("ensure mints once", async () => {
    const workspaceId = await seedWorkspace()
    const first = await voiceAudioCodesEndpointService.ensure({ workspaceId })
    expect(first.created).toBe(true)
    if (!first.created) {
      throw new Error("expected a created result")
    }
    expect(first.token.startsWith("cbx_voice_")).toBe(true)

    const second = await voiceAudioCodesEndpointService.ensure({ workspaceId })
    expect(second).toEqual({ created: false, tokenPrefix: first.tokenPrefix })

    const [row] = await db
      .select()
      .from(voiceAudioCodesEndpointModel)
      .where(eq(voiceAudioCodesEndpointModel.workspaceId, workspaceId))
    expect(row?.tokenHash).toBe(await hashToken(first.token))
  })

  test("two concurrent ensure calls create one row", async () => {
    const workspaceId = await seedWorkspace()
    const results = await Promise.all([
      voiceAudioCodesEndpointService.ensure({ workspaceId }),
      voiceAudioCodesEndpointService.ensure({ workspaceId }),
    ])
    expect(results.filter((result) => result.created)).toHaveLength(1)
    const rows = await db
      .select()
      .from(voiceAudioCodesEndpointModel)
      .where(eq(voiceAudioCodesEndpointModel.workspaceId, workspaceId))
    expect(rows).toHaveLength(1)
  })

  test("regenerate replaces the hash; the old token no longer verifies", async () => {
    const workspaceId = await seedWorkspace()
    const first = await voiceAudioCodesEndpointService.ensure({ workspaceId })
    if (!first.created) {
      throw new Error("expected a created result")
    }
    const next = await voiceAudioCodesEndpointService.regenerate({
      workspaceId,
    })
    expect(next).not.toBeNull()
    expect(next?.token).not.toBe(first.token)
    expect(
      await voiceAudioCodesEndpointService.verify({
        workspaceId,
        token: first.token,
      }),
    ).toBeNull()
    expect(
      await voiceAudioCodesEndpointService.verify({
        workspaceId,
        token: next?.token ?? "",
      }),
    ).toEqual({ tokenHash: await hashToken(next?.token ?? "") })
  })

  test("regenerate returns null when there is no row", async () => {
    const workspaceId = await seedWorkspace()
    expect(
      await voiceAudioCodesEndpointService.regenerate({ workspaceId }),
    ).toBeNull()
  })

  test("verify returns null for a wrong token, another workspace's token, and a workspace without a row", async () => {
    const workspaceA = await seedWorkspace()
    const workspaceB = await seedWorkspace()
    const workspaceC = await seedWorkspace()
    const a = await voiceAudioCodesEndpointService.ensure({
      workspaceId: workspaceA,
    })
    const b = await voiceAudioCodesEndpointService.ensure({
      workspaceId: workspaceB,
    })
    if (!(a.created && b.created)) {
      throw new Error("expected created results")
    }
    expect(
      await voiceAudioCodesEndpointService.verify({
        workspaceId: workspaceA,
        token: "cbx_voice_wrong",
      }),
    ).toBeNull()
    expect(
      await voiceAudioCodesEndpointService.verify({
        workspaceId: workspaceA,
        token: b.token,
      }),
    ).toBeNull()
    expect(
      await voiceAudioCodesEndpointService.verify({
        workspaceId: workspaceC,
        token: a.token,
      }),
    ).toBeNull()
    expect(
      await voiceAudioCodesEndpointService.verify({
        workspaceId: workspaceA,
        token: a.token,
      }),
    ).not.toBeNull()
  })

  test("deleteIfNoAudioCodesNumbers keeps the row while an audiocodes number exists", async () => {
    const workspaceId = await seedWorkspace()
    await voiceAudioCodesEndpointService.ensure({ workspaceId })
    const inboxId = createId()
    await db.insert(inboxModel).values({
      id: inboxId,
      name: "AudioCodes inbox",
      channel: "voice",
      sourceId: createId(),
      workspaceId,
    })
    await db.insert(integrationVoiceModel).values({
      id: createId(),
      name: "AudioCodes number",
      provider: "audiocodes",
      phoneNumber: `+1555${Math.floor(Math.random() * 1e7)}`,
      auth: {},
      workspaceId,
      inboxId,
    })

    await db.transaction(async (tx) => {
      await voiceAudioCodesEndpointService.deleteIfNoAudioCodesNumbers({
        workspaceId,
        tx,
      })
    })
    expect(
      await voiceAudioCodesEndpointService.find({ workspaceId }),
    ).not.toBeNull()

    await db
      .delete(integrationVoiceModel)
      .where(eq(integrationVoiceModel.workspaceId, workspaceId))
    await db.transaction(async (tx) => {
      await voiceAudioCodesEndpointService.deleteIfNoAudioCodesNumbers({
        workspaceId,
        tx,
      })
    })
    expect(
      await voiceAudioCodesEndpointService.find({ workspaceId }),
    ).toBeNull()
  })
})
