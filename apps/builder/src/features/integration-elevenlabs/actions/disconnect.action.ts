"use server"

import { integrationElevenLabsService } from "@chatbotx.io/business"
import { createDisconnectAction } from "@/lib/integration-actions"

export const disconnectElevenLabsAction = createDisconnectAction(
  integrationElevenLabsService,
  { name: "ElevenLabs", provider: "elevenlabs", permission: "superAdmin" },
)
