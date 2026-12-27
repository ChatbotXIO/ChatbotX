// @vitest-environment node

import { describe, expect, test } from "vitest"
import { db, eq } from "../../src/client"
import { platformAiCredentialRepository } from "../../src/repositories/platform-ai-credential"
import {
  platformAiModel,
  platformAiProviderModel,
  userModel,
} from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const rollback = new Error("Rollback deactivation fixtures")

describe.skipIf(!realDatabaseUrl())("AI Platform deactivation storage", () => {
  test("deactivate/reactivate preserves keys, defaults and model prices without affecting another owner", async () => {
    await expect(
      db.transaction(async (tx) => {
        const [owner, other] = await tx
          .insert(userModel)
          .values([
            { email: `deactivate-a-${crypto.randomUUID()}@example.test` },
            { email: `deactivate-b-${crypto.randomUUID()}@example.test` },
          ])
          .returning({ id: userModel.id })
        const secret = {
          v: 1 as const,
          iv: "test-iv",
          text: "test-secret",
          tag: "test-tag",
        }
        const props = { userId: owner.id, provider: "openai" as const }
        await tx.insert(platformAiProviderModel).values([
          {
            ...props,
            secret,
            isActive: true,
            defaultModels: { chat: "test-model" },
          },
          { userId: other.id, provider: "gemini", secret, isActive: true },
        ])
        const [model] = await tx
          .insert(platformAiModel)
          .values({
            ...props,
            modelKey: "test-model",
            name: "Test model",
            providerModelId: "test-model",
            capabilities: ["chat"],
            isEnabled: true,
            pricing: {
              type: "token",
              inputMicroUsdPer1M: 100_000,
              outputMicroUsdPer1M: 200_000,
            },
          })
          .returning()
        const before = await platformAiCredentialRepository.findByOwnerProvider(
          props,
          tx,
        )
        await expect(
          platformAiCredentialRepository.findActiveProviderByOwner(
            owner.id,
            tx,
          ),
        ).resolves.toBe("openai")
        await expect(
          platformAiCredentialRepository.deactivate(props, tx),
        ).resolves.toBe(true)
        await expect(
          platformAiCredentialRepository.findActiveProviderByOwner(
            owner.id,
            tx,
          ),
        ).resolves.toBeUndefined()
        const after = await platformAiCredentialRepository.findByOwnerProvider(
          props,
          tx,
        )
        expect(after).toEqual({
          ...before,
          isActive: false,
          updatedAt: expect.any(Date),
        })
        const [keptModel] = await tx
          .select()
          .from(platformAiModel)
          .where(eq(platformAiModel.id, model.id))
        expect(keptModel).toEqual(model)
        await expect(
          platformAiCredentialRepository.deactivate(props, tx),
        ).resolves.toBe(false)
        await expect(
          platformAiCredentialRepository.findActiveProviderByOwner(
            other.id,
            tx,
          ),
        ).resolves.toBe("gemini")
        await platformAiCredentialRepository.setActive(props, tx)
        await expect(
          platformAiCredentialRepository.findActiveProviderByOwner(
            owner.id,
            tx,
          ),
        ).resolves.toBe("openai")
        const restored =
          await platformAiCredentialRepository.findByOwnerProvider(props, tx)
        expect(restored).toEqual({ ...before, updatedAt: expect.any(Date) })
        // A stale action for a different provider must not disable this one.
        await expect(
          platformAiCredentialRepository.deactivate(
            { userId: owner.id, provider: "gemini" },
            tx,
          ),
        ).resolves.toBe(false)
        await expect(
          platformAiCredentialRepository.findActiveProviderByOwner(
            owner.id,
            tx,
          ),
        ).resolves.toBe("openai")
        throw rollback
      }),
    ).rejects.toBe(rollback)
  })
})
