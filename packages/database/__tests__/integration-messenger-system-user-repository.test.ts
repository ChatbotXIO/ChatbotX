import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"
import type { DatabaseClient } from "../src/client"
import { integrationMessengerRepository } from "../src/repositories/integration-messenger/repository"

const dialect = new PgDialect()

const render = (clause: SQL | undefined) => {
  if (!clause) {
    throw new Error("expected a SQL clause")
  }
  return dialect.sqlToQuery(clause)
}

/** A client whose select chain records each `where` clause as rendered SQL and resolves to `rows`. */
const recordingClient = (rows: unknown[]) => {
  const wheres: { params: unknown[]; sql: string }[] = []
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: (clause: SQL) => {
      wheres.push(render(clause))
      return Object.assign(Promise.resolve(rows), {
        for: vi.fn(async () => rows),
      })
    },
  }
  return {
    tx: { select: () => chain } as unknown as DatabaseClient,
    wheres,
  }
}

describe("integrationMessengerRepository System User queries", () => {
  test("the owner's usage count is scoped to the owner's workspaces, the app and the System User login", async () => {
    const { tx, wheres } = recordingClient([{ count: 3 }])

    const count =
      await integrationMessengerRepository.countSystemUserPagesForOwnerApp(
        { ownerId: "owner-1", appId: "app-1" },
        tx,
      )

    expect(count).toBe(3)
    expect(wheres[0]?.sql).toContain('"ownerId" = $')
    expect(wheres[0]?.sql).toContain("->> 'clientId') = $")
    expect(wheres[0]?.sql).toContain("->> 'loginType'")
    expect(wheres[0]?.params).toEqual(
      expect.arrayContaining(["owner-1", "app-1", "systemUser"]),
    )
  })

  test("no rows counts as zero", async () => {
    const { tx } = recordingClient([])

    await expect(
      integrationMessengerRepository.countSystemUserPagesForOwnerApp(
        { ownerId: "owner-1", appId: "app-1" },
        tx,
      ),
    ).resolves.toBe(0)
  })

  test("the same-System-User read is scoped to one workspace, app and System User", async () => {
    const { tx, wheres } = recordingClient([])

    await integrationMessengerRepository.listBySystemUserInWorkspace(
      { workspaceId: "ws-1", appId: "app-1", systemUserId: "su-1" },
      tx,
    )

    expect(wheres[0]?.sql).toContain('"workspaceId" = $')
    expect(wheres[0]?.sql).toContain("->> 'systemUserId' = $")
    expect(wheres[0]?.params).toEqual(
      expect.arrayContaining(["ws-1", "app-1", "su-1", "systemUser"]),
    )
  })

  test("the row lock read is scoped by workspace as well as id", async () => {
    const { tx, wheres } = recordingClient([{ id: "int-1" }])

    const row = await integrationMessengerRepository.findByIdForUpdate(
      { id: "int-1", workspaceId: "ws-1" },
      tx,
    )

    expect(row).toEqual({ id: "int-1" })
    expect(wheres[0]?.params).toEqual(expect.arrayContaining(["int-1", "ws-1"]))
  })

  test("the refresh filter keeps a row that predates loginType and drops a System User one", () => {
    const { sql, params } = render(
      integrationMessengerRepository.autoRefreshableFilter(),
    )

    expect(sql).toContain("coalesce(")
    expect(sql).toContain("<> $")
    expect(params).toEqual(["facebookLogin", "systemUser"])
  })
})
