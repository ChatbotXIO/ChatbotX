// @vitest-environment node
import { describe, expect, test } from "vitest"
import { db, eq, sql } from "../../src/client"
import { customerAiUsageRepository as reports } from "../../src/repositories/platform-ai-charge/customer-usage"
import { userQuotaRepository } from "../../src/repositories/user-quota"
import {
  platformAiChargeModel as charges,
  userModel,
  userQuotaModel,
  workspaceModel,
} from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const rollback = new Error("rollback AI usage fixtures")
describe.skipIf(!realDatabaseUrl())(
  "customer AI credit reports (PostgreSQL)",
  () => {
    test("scopes decimal aggregates, pending/free, UTC, transfers, deletion and cursor ties", async () => {
      try {
        await db.transaction(async (tx) => {
          const [owner, other] = await tx
            .insert(userModel)
            .values(
              [0, 1].map((n) => ({
                email: `ai-usage-${crypto.randomUUID()}-${n}@example.test`,
              })),
            )
            .returning({ id: userModel.id })
          const [workspace] = await tx
            .insert(workspaceModel)
            .values({ name: "Original name", ownerId: owner.id, tenantId: "1" })
            .returning({ id: workspaceModel.id })
          const prefix = crypto.randomUUID()
          const base = {
            runId: prefix,
            tenantId: "1",
            workspaceId: workspace.id,
            ownerId: owner.id,
            keyOwnerId: null,
            quotaId: owner.id,
            free: false,
            provider: "openai" as const,
            model: "test",
            providerModelId: "test",
            pricing: { type: "perCall" as const, microUsdPerCall: 1 },
            markupBps: 0,
            feature: "chat",
            leaseUntil: new Date("2026-12-26T00:00:00Z"),
            createdAt: new Date("2026-12-01T00:00:00.001Z"),
            completedAt: new Date("2026-12-02T00:00:00Z"),
            status: "settled" as const,
          }
          await tx.insert(charges).values([
            { ...base, callId: `${prefix}-a`, creditsCharged: "0.100" },
            { ...base, callId: `${prefix}-b`, creditsCharged: "0.200" },
            {
              ...base,
              callId: `${prefix}-free`,
              free: true,
              keyOwnerId: owner.id,
              creditsCharged: "0.000",
            },
            {
              ...base,
              callId: `${prefix}-pending`,
              status: "pending",
              completedAt: null,
              creditsCharged: null,
            },
            {
              ...base,
              callId: `${prefix}-failed`,
              status: "failed",
              creditsCharged: "0.000",
            },
            {
              ...base,
              callId: `${prefix}-other-owner`,
              ownerId: other.id,
              creditsCharged: "70.000",
            },
            {
              ...base,
              callId: `${prefix}-other-tenant`,
              tenantId: "99999999",
              creditsCharged: "80.000",
            },
            {
              ...base,
              callId: `${prefix}-before`,
              createdAt: new Date("2026-11-30T23:59:59.999Z"),
              creditsCharged: "90.000",
            },
            {
              ...base,
              callId: `${prefix}-after`,
              createdAt: new Date("2026-12-02T00:00:00Z"),
              creditsCharged: "100.000",
            },
          ])
          const filter = {
            tenantId: "1",
            ownerId: owner.id,
            from: "2026-12-01",
            to: "2026-12-01",
          }
          await tx.execute(sql`SET LOCAL timezone = 'Asia/Ho_Chi_Minh'`)
          const report = await reports.overview(filter, tx)
          expect(report.total).toEqual({
            creditsCharged: "0.300",
            calls: 5,
            settled: 3,
            pending: 1,
            failed: 1,
            freeCalls: 1,
          })
          expect(report.days).toEqual([{ day: "2026-12-01", ...report.total }])
          expect(report.features).toEqual([
            { feature: "chat", ...report.total },
          ])
          expect(report.allocations).toEqual([
            {
              workspaceId: workspace.id,
              workspaceName: "Original name",
              creditsCharged: "0.300",
              calls: 5,
            },
          ])
          const first = await reports.list(filter, 2, undefined, tx)
          const second = await reports.list(
            filter,
            10,
            {
              createdAt: first[1].createdAt.toISOString(),
              callId: first[1].callId,
            },
            tx,
          )
          expect(
            new Set([...first, ...second].map((row) => row.callId)).size,
          ).toBe(5)
          expect(
            await reports.detail(filter, `${prefix}-other-owner`, tx),
          ).toBeNull()
          expect(
            await reports.detail(filter, `${prefix}-other-tenant`, tx),
          ).toBeNull()
          expect(
            await reports.detail(
              { ...filter, filterWorkspaceId: "99999999" },
              `${prefix}-a`,
              tx,
            ),
          ).toBeNull()
          expect(
            (await reports.overview({ ...filter, status: "pending" }, tx)).total
              .creditsCharged,
          ).toBe("0")
          await tx
            .update(workspaceModel)
            .set({ ownerId: other.id, name: "Private new owner name" })
            .where(eq(workspaceModel.id, workspace.id))
          const retained = await reports.overview(filter, tx)
          expect(retained.total.creditsCharged).toBe("0.300")
          expect(retained.allocations[0].workspaceName).toBeNull()
          expect(
            (await reports.detail(filter, `${prefix}-a`, tx))?.workspaceName,
          ).toBeNull()
          expect(
            (
              await reports.overview(
                {
                  ...filter,
                  ownerId: other.id,
                  filterWorkspaceId: workspace.id,
                },
                tx,
              )
            ).total.creditsCharged,
          ).toBe("70.000")
          await tx
            .delete(workspaceModel)
            .where(eq(workspaceModel.id, workspace.id))
          expect(
            (await reports.overview(filter, tx)).total.creditsCharged,
          ).toBe("0.300")
          expect(
            (await reports.list(filter, 50, undefined, tx)).every(
              (row) => row.workspaceName === null,
            ),
          ).toBe(true)
          const [secondWorkspace] = await tx
            .insert(workspaceModel)
            .values({ name: "Second owned", ownerId: owner.id, tenantId: "1" })
            .returning({ id: workspaceModel.id })
          await tx.insert(charges).values([
            {
              ...base,
              callId: `${prefix}-second`,
              workspaceId: secondWorkspace.id,
              creditsCharged: "1.000",
            },
            {
              ...base,
              callId: `${prefix}-private-options`,
              workspaceId: "899999999999999989",
              ownerId: other.id,
              creditsCharged: "1.000",
            },
            {
              ...base,
              callId: `${prefix}-tenant-options`,
              workspaceId: "899999999999999988",
              tenantId: "99999999",
              creditsCharged: "1.000",
            },
          ])
          const options = await reports.listWorkspaces(filter, {}, 51, tx)
          expect(options).toEqual([
            { workspaceId: workspace.id, workspaceName: null },
            { workspaceId: secondWorkspace.id, workspaceName: "Second owned" },
          ])
          expect(
            await reports.listWorkspaces(filter, { search: "Second" }, 51, tx),
          ).toEqual([options[1]])
          expect(
            await reports.listWorkspaces(
              filter,
              { search: "Private new owner name" },
              51,
              tx,
            ),
          ).toEqual([])
          expect(
            await reports.listWorkspaces(
              filter,
              { search: workspace.id },
              51,
              tx,
            ),
          ).toEqual([options[0]])
          const firstOption = await reports.listWorkspaces(filter, {}, 1, tx)
          expect(
            await reports.listWorkspaces(
              filter,
              { cursor: firstOption[0].workspaceId },
              51,
              tx,
            ),
          ).toEqual([options[1]])
          throw rollback
        })
      } catch (error) {
        if (error !== rollback) {
          throw error
        }
      }
    }, 30_000)

    test("quota combines Monthly + Lifetime exactly and resets do not rewrite recorded fees", async () => {
      try {
        await db.transaction(async (tx) => {
          const [owner] = await tx
            .insert(userModel)
            .values({ email: `ai-balance-${crypto.randomUUID()}@example.test` })
            .returning({ id: userModel.id })
          await tx.insert(userQuotaModel).values({
            userId: owner.id,
            aiCreditLimit: 1.000_001,
            aiCreditUsed: 0.100_001,
            monthlyAiCreditsLimit: 2,
            monthlyAiCreditsUsed: 0.2,
          })
          expect(await userQuotaRepository.getAiCredits(owner.id, tx)).toEqual({
            limit: "3.000001",
            used: "0.300001",
            remaining: "2.700000",
            monthly: {
              limit: "2.000000",
              used: "0.200000",
              remaining: "1.800000",
            },
            lifetime: {
              limit: "1.000001",
              used: "0.100001",
              remaining: "0.900000",
            },
          })
          await tx
            .update(userQuotaModel)
            .set({ monthlyAiCreditsUsed: 0 })
            .where(eq(userQuotaModel.userId, owner.id))
          expect(
            (await userQuotaRepository.getAiCredits(owner.id, tx))?.remaining,
          ).toBe("2.900000")
          await tx
            .update(userQuotaModel)
            .set({ aiCreditLimit: 0, monthlyAiCreditsLimit: 0 })
            .where(eq(userQuotaModel.userId, owner.id))
          expect(await userQuotaRepository.getAiCredits(owner.id, tx)).toEqual({
            limit: "0.000000",
            used: "0.100001",
            remaining: "-0.100001",
            monthly: {
              limit: "0.000000",
              used: "0.000000",
              remaining: "0.000000",
            },
            lifetime: {
              limit: "0.000000",
              used: "0.100001",
              remaining: "-0.100001",
            },
          })
          throw rollback
        })
      } catch (error) {
        if (error !== rollback) {
          throw error
        }
      }
    }, 30_000)
  },
)
