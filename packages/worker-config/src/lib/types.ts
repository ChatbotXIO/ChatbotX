import { z } from "zod"

export const queueNames = z.enum([
  "integration",
  "chat",
  "aiAgent",
  "heavy",
  "schedule",
  "trigger",
  "webhook",
  "default",
  "sequenceScheduler",
  "broadcast",
  "quota",
  "notification",
  "callTranscription",
  "profileSnapshot",
  "whatsappVoipSignaling",
  "low",
  "leaderboard",
  "marketingMessage",
  "template",
  "contactInfoCapture",
  "adsAttribution",
  "adsSync",
  "postPublish",
  "channelPostExport",
  "temporaryFileDelivery",
  "postStudio",
  "mediaNormalize",
  "webhookDelivery",
])

export type QueueName = z.infer<typeof queueNames>
