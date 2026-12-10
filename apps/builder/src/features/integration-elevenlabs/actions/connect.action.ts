"use server"

import { createCredentialConnectAction } from "@/lib/integration-actions"
import { connectElevenLabsSchema } from "../schema/request"

export const connectElevenLabsAction = createCredentialConnectAction({
  name: "ElevenLabs",
  // The settings page is super-admin only: the paid key is too.
  permission: "superAdmin",
  provider: "elevenlabs",
  schema: connectElevenLabsSchema,
})
