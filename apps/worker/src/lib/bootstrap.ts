import { lookup } from "node:dns/promises"
import { assertLicenseAtStartup } from "@chatbotx.io/business/license-startup"
import { registerBackupResolver } from "@chatbotx.io/utils/net/guarded-get"

async function bootstrapApp(): Promise<void> {
  registerBackupResolver(async (hostname) => {
    const records = await lookup(hostname, { all: true })
    return records.map(({ address }) => address)
  })
  await assertLicenseAtStartup()
}

let bootstrapPromise: Promise<void> | null = null

export async function ensureBootstrapped(): Promise<void> {
  if (!bootstrapPromise) {
    bootstrapPromise = Promise.resolve().then(() => bootstrapApp())
  }

  await bootstrapPromise
}
