"use server"

import { createCredentialConnectAction } from "@/lib/integration-actions"
import { connectSeedanceSchema } from "../schema/request"

export const connectSeedanceAction = createCredentialConnectAction({
  name: "Seedance",
  // The settings page is super-admin only: the paid key is too.
  permission: "superAdmin",
  provider: "seedance",
  schema: connectSeedanceSchema,
})
