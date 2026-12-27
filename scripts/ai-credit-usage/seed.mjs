import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "../..")
const database = createRequire(`${root}/packages/database/package.json`)
const builder = createRequire(`${root}/apps/builder/package.json`)
const { Pool } = database("pg")
const { hashPassword } = builder("better-auth/crypto")
const url = new URL(process.env.DATABASE_URL)
// Local Docker examples use 0.0.0.0; connect explicitly through loopback.
if (url.hostname === "0.0.0.0") {
  url.hostname = "127.0.0.1"
}
if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
  throw new Error("Fixtures require a local database")
}
const newId = () => (randomBytes(8).readBigUInt64BE() / 2n).toString()
const file =
  process.env.AI_CREDIT_FIXTURE ?? "/tmp/ai-credit-usage-fixture.json"
if (!process.argv.includes("--cleanup") && existsSync(file)) {
  throw new Error(
    "Fixture file already exists; clean up that run or choose another AI_CREDIT_FIXTURE",
  )
}
const pool = new Pool({ connectionString: url.href, max: 1 })
const client = await pool.connect()
try {
  await client.query("BEGIN")
  if (process.argv.includes("--cleanup")) {
    const fixture = JSON.parse(readFileSync(file, "utf8"))
    for (const person of fixture.users) {
      const check = await client.query(
        'SELECT id FROM "User" WHERE id=$1 AND email=$2',
        [person.id, person.email],
      )
      if (
        check.rowCount !== 1 ||
        !person.email.endsWith("@ai-credit-e2e.invalid")
      ) {
        throw new Error("Fixture identity mismatch")
      }
    }
    await client.query('DELETE FROM "PlatformAiCharge" WHERE "runId"=$1', [
      fixture.runId,
    ])
    await client.query(
      'DELETE FROM "Workspace" WHERE id = ANY($1::bigint[]) AND name LIKE $2',
      [fixture.workspaces.map((w) => w.id), "AI Credit E2E%"],
    )
    await client.query('DELETE FROM "User" WHERE id = ANY($1::bigint[])', [
      fixture.users.map((u) => u.id),
    ])
    await client.query("COMMIT")
    unlinkSync(file)
    console.log("Only fixture records removed")
  } else {
    const runId = `ai-credit-e2e-${randomUUID()}`
    const password = randomBytes(24).toString("base64url")
    const hash = await hashPassword(password)
    const users = []
    for (const role of ["owner", "other", "reader", "denied"]) {
      const email = `${role}-${runId}@ai-credit-e2e.invalid`
      const {
        rows: [user],
      } = await client.query(
        'INSERT INTO "User" (id,name,email,"emailVerified","tenantId") VALUES ($3,$1,$2,true,1) RETURNING id::text',
        [`AI Credit E2E ${role}`, email, newId()],
      )
      await client.query(
        'INSERT INTO "Account" (id,"accountId","providerId",password,"userId","tenantId") VALUES ($4,$1,\'credential\',$2,$3,1)',
        [user.id, hash, user.id, newId()],
      )
      users.push({ ...user, email, role })
    }
    const [owner, other, reader, denied] = users
    for (const person of users) {
      if (person.role === "reader") {
        continue
      }
      const {
        rows: [quota],
      } = await client.query(
        `INSERT INTO "UserQuota" (id,"userId","planName","planStatus","aiCreditLimit","aiCreditUsed","monthlyAiCreditsLimit","monthlyAiCreditsUsed") VALUES ($2,$1,'AI Credit E2E','active',100.000001,25.100001,50,10.2) RETURNING id::text`,
        [person.id, newId()],
      )
      person.quotaId = quota.id
    }
    await client.query(
      'UPDATE "UserQuota" SET "aiCreditLimit"=0,"aiCreditUsed"=0,"monthlyAiCreditsLimit"=0,"monthlyAiCreditsUsed"=0,"planStatus"=\'expired\' WHERE "userId"=$1',
      [other.id],
    )
    await client.query(
      'UPDATE "UserQuota" SET "aiCreditLimit"=0,"aiCreditUsed"=1,"monthlyAiCreditsLimit"=0,"monthlyAiCreditsUsed"=0 WHERE "userId"=$1',
      [denied.id],
    )
    const workspaces = []
    for (const [name, payer] of [
      ["Owned", owner],
      ["Transferred", other],
      ["Member", other],
    ]) {
      const {
        rows: [w],
      } = await client.query(
        'INSERT INTO "Workspace" (id,name,"ownerId","tenantId","aiPlatformEnabled") VALUES ($3,$1,$2,1,false) RETURNING id::text',
        [`AI Credit E2E ${name}`, payer.id, newId()],
      )
      workspaces.push({ ...w, name })
      await client.query(
        'INSERT INTO "WorkspaceMember" (id,"workspaceId","userId",role,permissions) VALUES ($4,$1,$2,\'owner\',$3)',
        [
          w.id,
          payer.id,
          JSON.stringify({ superAdmin: true, analytics: true, flows: true }),
          newId(),
        ],
      )
    }
    const [owned, transferred, member] = workspaces
    for (const [person, w, permissions] of [
      [owner, member, { analytics: true, flows: false }],
      [reader, owned, { analytics: true, flows: false }],
      [denied, owned, { analytics: false, flows: true }],
    ]) {
      await client.query(
        'INSERT INTO "WorkspaceMember" (id,"workspaceId","userId",role,permissions) VALUES ($4,$1,$2,\'agent\',$3)',
        [w.id, person.id, JSON.stringify(permissions), newId()],
      )
    }
    const today = new Date().toISOString().slice(0, 10)
    const yesterday = new Date(Date.parse(today) - 86_400_000)
      .toISOString()
      .slice(0, 10)
    const rows = [
      ["paid", owned.id, owner.id, "settled", "1.123", false, "chat"],
      ["paid2", owned.id, owner.id, "settled", "2.234", false, "embedding"],
      ["pending", owned.id, owner.id, "pending", null, false, "chat"],
      ["free", owned.id, owner.id, "settled", "0.000", true, "chat"],
      ["failed", owned.id, owner.id, "failed", "0.000", false, "chat"],
      [
        "old-owner",
        transferred.id,
        owner.id,
        "settled",
        "3.333",
        false,
        "chat",
      ],
      [
        "deleted",
        "899999999999999990",
        owner.id,
        "settled",
        "4.444",
        false,
        "chat",
      ],
      ["member", member.id, other.id, "settled", "99.999", false, "chat"],
      [
        "new-owner",
        transferred.id,
        other.id,
        "settled",
        "88.888",
        false,
        "chat",
      ],
    ]
    for (let i = 0; i < 55; i++) {
      rows.push([
        `page-${i}`,
        owned.id,
        owner.id,
        "settled",
        "0.001",
        false,
        "chat",
      ])
    }
    for (const [
      suffix,
      workspaceId,
      ownerId,
      status,
      amount,
      free,
      feature,
    ] of rows) {
      await client.query(
        `INSERT INTO "PlatformAiCharge" ("callId","runId","workspaceId","ownerId","tenantId","keyOwnerId","quotaId",free,provider,model,"providerModelId",pricing,"markupBps",feature,status,"creditsCharged","leaseUntil","createdAt","completedAt") VALUES ($1,$2,$3,$4,1,$5,$12,$6,'openai','e2e','e2e','{"type":"perCall","microUsdPerCall":1}',0,$7,$8,$9,now()+interval '1 day',$10,$11)`,
        [
          `${runId}-${suffix}`,
          runId,
          workspaceId,
          ownerId,
          free ? ownerId : null,
          free,
          feature,
          status,
          amount,
          `${yesterday}T12:00:00Z`,
          status === "pending" ? null : `${yesterday}T12:00:01Z`,
          free ? null : users.find((user) => user.id === ownerId).quotaId,
        ],
      )
    }
    await client.query("COMMIT")
    const fixture = {
      runId,
      password,
      users,
      workspaces,
      today,
      yesterday,
      expected: {
        personal: "11.189",
        workspace: "3.412",
        balance: "114.700000",
        calls: 62,
      },
    }
    writeFileSync(file, JSON.stringify(fixture, null, 2), { mode: 0o600 })
    console.log(
      `Seeded ${users.length} isolated users, ${workspaces.length} workspaces and ${rows.length} recorded calls; credentials saved privately in fixture file`,
    )
  }
} catch (error) {
  await client.query("ROLLBACK")
  throw error
} finally {
  client.release()
  await pool.end()
}
