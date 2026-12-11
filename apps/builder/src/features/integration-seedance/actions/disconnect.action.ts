"use server"

import { integrationSeedanceService } from "@chatbotx.io/business"
import { createDisconnectAction } from "@/lib/integration-actions"

export const disconnectSeedanceAction = createDisconnectAction(
  integrationSeedanceService,
  { name: "Seedance", provider: "seedance", permission: "superAdmin" },
)
