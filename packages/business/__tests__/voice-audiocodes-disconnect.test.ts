// @vitest-environment node

/**
 * `voiceIntegrationService.disconnect` with the real endpoint cleanup against
 * Postgres. Only the connection-engine inbox teardown is stubbed. Skipped
 * unless `DATABASE_URL` points at a reachable database.
 */

import { db, eq, inArray } from "@chatbotx.io/database/client"
import {
  inboxModel,
  integrationVoiceModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, describe, expect, test, vi } from "vitest"

vi.mock("../src/connection/state-service", () => ({
  connectionStateService: { disconnectInbox: vi.fn(async () => undefined) },
}))

const { voiceAudioCodesEndpointService } = await import(
  "../src/integration-voice/audiocodes-endpoint"
)
const { voiceIntegrationService } = await import(
  "../src/integration-voice/service"
)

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

const seedWorkspace = async () => {
  const ownerId = createId()
  const workspaceId = createId()
  await db.insert(userModel).values({
    id: ownerId,
    email: `voice-ac-disconnect-${ownerId}@example.test`,
    name: "AudioCodes disconnect test owner",
  })
  await db.insert(workspaceModel).values({
    id: workspaceId,
    ownerId,
    name: "AudioCodes disconnect test workspace",
  })
  createdUserIds.push(ownerId)
  return { ownerId, workspaceId }
}

const seedNumber = async (props: {
  workspaceId: string
  provider: "audiocodes" | "twilio"
}) => {
  const inboxId = createId()
  const id = createId()
  await db.insert(inboxModel).values({
    id: inboxId,
    name: "Voice inbox",
    channel: "voice",
    sourceId: createId(),
    workspaceId: props.workspaceId,
  })
  await db.insert(integrationVoiceModel).values({
    id,
    name: "Voice number",
    provider: props.provider,
    phoneNumber: `+1555${Math.floor(Math.random() * 1e7)}`,
    auth: {},
    workspaceId: props.workspaceId,
    inboxId,
  })
  return { id, inboxId }
}

afterEach(async () => {
  if (createdUserIds.length === 0) {
    return
  }
  const ids = createdUserIds.splice(0)
  await db.delete(workspaceModel).where(inArray(workspaceModel.ownerId, ids))
  await db.delete(userModel).where(inArray(userModel.id, ids))
})

describe.skipIf(!databaseUrl)("disconnect and the audiocodes endpoint", () => {
  test("disconnecting the last audiocodes number deletes the endpoint", async () => {
    const { ownerId, workspaceId } = await seedWorkspace()
    await voiceAudioCodesEndpointService.ensure({ workspaceId })
    const number = await seedNumber({ workspaceId, provider: "audiocodes" })
    await voiceIntegrationService.disconnect({
      workspaceId,
      ownerId,
      ...number,
    })
    expect(
      await voiceAudioCodesEndpointService.find({ workspaceId }),
    ).toBeNull()
    expect(
      await db
        .select()
        .from(integrationVoiceModel)
        .where(eq(integrationVoiceModel.id, number.id)),
    ).toHaveLength(0)
  })

  test("disconnecting one of two audiocodes numbers keeps the endpoint", async () => {
    const { ownerId, workspaceId } = await seedWorkspace()
    await voiceAudioCodesEndpointService.ensure({ workspaceId })
    const first = await seedNumber({ workspaceId, provider: "audiocodes" })
    await seedNumber({ workspaceId, provider: "audiocodes" })
    await voiceIntegrationService.disconnect({ workspaceId, ownerId, ...first })
    expect(
      await voiceAudioCodesEndpointService.find({ workspaceId }),
    ).not.toBeNull()
  })

  test("disconnecting a twilio number while an audiocodes number remains leaves the endpoint", async () => {
    const { ownerId, workspaceId } = await seedWorkspace()
    await voiceAudioCodesEndpointService.ensure({ workspaceId })
    await seedNumber({ workspaceId, provider: "audiocodes" })
    const twilio = await seedNumber({ workspaceId, provider: "twilio" })
    await voiceIntegrationService.disconnect({
      workspaceId,
      ownerId,
      ...twilio,
    })
    expect(
      await voiceAudioCodesEndpointService.find({ workspaceId }),
    ).not.toBeNull()
  })
})
