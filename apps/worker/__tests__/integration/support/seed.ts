import { db } from "@chatbotx.io/database/client"
import {
  aiEmbeddingModel,
  aiFileModel,
  appointmentCalendarModel,
  appointmentModel,
  attachmentModel,
  contactInboxModel,
  contactModel,
  conversationModel,
  inboxModel,
  inboxTeamMemberModel,
  inboxTeamModel,
  integrationInstagramModel,
  integrationMessengerModel,
  integrationSmtpModel,
  integrationThreadsModel,
  integrationTiktokModel,
  integrationVoiceModel,
  integrationWebchatModel,
  integrationWhatsappModel,
  integrationZaloModel,
  integrationZaloPersonalModel,
  messageModel,
  questionnaireModel,
  questionnaireSubmissionModel,
  userModel,
  userQuotaModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"

let counter = 0
const nextCounter = (): number => {
  counter += 1
  return counter
}

/** Unique, readable suffix so seeded emails/ids never collide across tests. */
export const uniq = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${nextCounter()}`

/** A unique, digits-only id (page ids, PSIDs, phone ids are numeric strings). */
export const numericId = (): string =>
  `${Date.now()}${String(nextCounter()).padStart(4, "0")}${Math.floor(
    Math.random() * 1000,
  )
    .toString()
    .padStart(3, "0")}`

export const seedUser = async (name: string | null = "Test User") => {
  const [user] = await db
    .insert(userModel)
    .values({ id: createId(), email: `${uniq("user")}@example.test`, name })
    .returning()
  if (!user) {
    throw new Error("seedUser failed")
  }
  return user
}

/** A workspace with its owner (also an `owner` member). */
export const seedWorkspace = async () => {
  const owner = await seedUser("Owner")
  const [workspace] = await db
    .insert(workspaceModel)
    .values({ id: createId(), name: uniq("ws"), ownerId: owner.id })
    .returning()
  if (!workspace) {
    throw new Error("seedWorkspace failed")
  }
  await db.insert(workspaceMemberModel).values({
    id: createId(),
    workspaceId: workspace.id,
    userId: owner.id,
    role: "owner",
  })
  return { owner, workspace }
}

export const seedAiCredits = async (
  userId: string,
  limit: number,
  monthlyLimit = 0,
) => {
  await db.insert(userQuotaModel).values({
    userId,
    aiCreditLimit: limit,
    monthlyAiCreditsLimit: monthlyLimit,
  })
}

export const seedSiblingWorkspace = async (ownerId: string) => {
  const [workspace] = await db
    .insert(workspaceModel)
    .values({ ownerId, name: uniq("ws"), aiPlatformEnabled: true })
    .returning({ id: workspaceModel.id })
  return workspace.id
}

export async function seedPendingChunk(workspaceId: string, modelKey: string) {
  const runId = createId()
  const startedAt = new Date(0).toISOString()
  const [file] = await db
    .insert(aiFileModel)
    .values({
      name: "prices.csv",
      path: uniq("prices.csv"),
      size: 10,
      mimeType: "text/csv",
      workspaceId,
      embeddingModelKey: modelKey,
      processingRun: {
        id: runId,
        status: "processing",
        queuedAt: startedAt,
        startedAt,
        heartbeatAt: startedAt,
        finishedAt: null,
        error: null,
      },
    })
    .returning({ id: aiFileModel.id })
  const [chunk] = await db
    .insert(aiEmbeddingModel)
    .values({
      workspaceId,
      aiFileId: file.id,
      content: "test price",
      chunkIndex: 0,
      status: "pending",
    })
    .returning({ id: aiEmbeddingModel.id })
  return { aiFileId: file.id, aiEmbeddingId: chunk.id, runId }
}

export const seedAgent = async (workspaceId: string, name: string | null) => {
  const user = await seedUser(name)
  await db.insert(workspaceMemberModel).values({
    id: createId(),
    workspaceId,
    userId: user.id,
    role: "agent",
  })
  return user
}

const oauth2Auth = (
  accessToken: string,
  metadata: Record<string, unknown>,
) => ({
  authType: "oauth2",
  clientId: "e2e-app",
  clientSecret: "e2e-secret",
  redirectUrl: "https://example.test/callback",
  tokens: { accessToken },
  metadata,
})

export type SeededChannel = {
  inboxId: string
  channel: "messenger" | "instagram" | "whatsapp" | "threads" | "tiktok"
  identifier: string
}

export const seedMessengerChannel = async (
  workspaceId: string,
  pageId: string,
): Promise<SeededChannel> => {
  const inboxId = createId()
  await db.insert(inboxModel).values({
    id: inboxId,
    name: `Page ${pageId}`,
    channel: "messenger",
    sourceId: pageId,
    workspaceId,
  })
  await db.insert(integrationMessengerModel).values({
    id: createId(),
    auth: oauth2Auth("page-token", {
      pageId,
      pageName: `Page ${pageId}`,
      version: "v23.0",
    }),
    pageId,
    name: `Page ${pageId}`,
    conversationStarters: [],
    persistentMenus: [],
    personas: [],
    workspaceId,
    inboxId,
  })
  return { inboxId, channel: "messenger", identifier: pageId }
}

export const seedInstagramChannel = async (
  workspaceId: string,
  igId: string,
): Promise<SeededChannel> => {
  const inboxId = createId()
  await db.insert(inboxModel).values({
    id: inboxId,
    name: `IG ${igId}`,
    channel: "instagram",
    sourceId: igId,
    workspaceId,
  })
  await db.insert(integrationInstagramModel).values({
    id: createId(),
    auth: oauth2Auth("ig-token", {
      igId,
      igName: `ig_${igId}`,
      pageId: `page-${igId}`,
      version: "v23.0",
    }),
    igId,
    pageId: `page-${igId}`,
    name: `IG ${igId}`,
    username: `ig_${igId}`,
    conversationStarters: [],
    persistentMenus: [],
    workspaceId,
    inboxId,
  })
  return { inboxId, channel: "instagram", identifier: igId }
}

/** Instagram connected through Facebook Login: same table, `type: "facebook"`. */
export const seedInstagramFacebookChannel = async (
  workspaceId: string,
  igId: string,
): Promise<SeededChannel> => {
  const inboxId = createId()
  await db.insert(inboxModel).values({
    id: inboxId,
    name: `IG FB ${igId}`,
    channel: "instagram",
    sourceId: igId,
    workspaceId,
  })
  await db.insert(integrationInstagramModel).values({
    id: createId(),
    type: "facebook",
    auth: oauth2Auth("ig-fb-token", {
      igId,
      igName: `ig_${igId}`,
      pageId: `page-${igId}`,
      version: "v23.0",
    }),
    igId,
    pageId: `page-${igId}`,
    name: `IG FB ${igId}`,
    username: `ig_${igId}`,
    conversationStarters: [],
    persistentMenus: [],
    workspaceId,
    inboxId,
  })
  return { inboxId, channel: "instagram", identifier: igId }
}

export const seedThreadsChannel = async (
  workspaceId: string,
  threadsUserId: string,
): Promise<SeededChannel> => {
  const inboxId = createId()
  await db.insert(inboxModel).values({
    id: inboxId,
    name: `Threads ${threadsUserId}`,
    channel: "threads",
    sourceId: threadsUserId,
    workspaceId,
  })
  await db.insert(integrationThreadsModel).values({
    id: createId(),
    auth: oauth2Auth("threads-token", {
      threadsUserId,
      username: `threads_${threadsUserId}`,
      version: "v1.0",
    }),
    threadsUserId,
    username: `threads_${threadsUserId}`,
    name: `Threads ${threadsUserId}`,
    workspaceId,
    inboxId,
  })
  return { inboxId, channel: "threads", identifier: threadsUserId }
}

export const seedTiktokChannel = async (
  workspaceId: string,
  openId: string,
  scopes: string[],
  options: { refreshToken?: string } = {},
): Promise<SeededChannel> => {
  const inboxId = createId()
  await db.insert(inboxModel).values({
    id: inboxId,
    name: `TikTok ${openId}`,
    channel: "tiktok",
    sourceId: openId,
    workspaceId,
  })
  await db.insert(integrationTiktokModel).values({
    id: createId(),
    auth: {
      ...oauth2Auth("tiktok-token", {
        openId,
        username: `tiktok_${openId}`,
        displayName: `TikTok ${openId}`,
        scopes,
      }),
      tokens: {
        accessToken: "tiktok-token",
        ...(options.refreshToken ? { refreshToken: options.refreshToken } : {}),
      },
    },
    openId,
    name: `TikTok ${openId}`,
    workspaceId,
    inboxId,
  })
  return { inboxId, channel: "tiktok", identifier: openId }
}

export type SeededContact = {
  contactId: string
  contactInboxId: string
  conversationId: string
  sourceId: string
}

/** A contact already known on `channel`, with its inbox row and conversation. */
export const seedContact = async (input: {
  workspaceId: string
  inboxId: string
  channel: string
  sourceId: string
  firstName?: string
}): Promise<SeededContact> => {
  const contactId = createId()
  const contactInboxId = createId()
  const conversationId = createId()
  await db.insert(contactModel).values({
    id: contactId,
    workspaceId: input.workspaceId,
    // `fullName` is generated from the name columns by the database.
    firstName: input.firstName ?? "Seeded",
  })
  await db.insert(contactInboxModel).values({
    id: contactInboxId,
    originalContactId: contactId,
    contactId,
    inboxId: input.inboxId,
    channel: input.channel,
    source: "direct",
    sourceId: input.sourceId,
  })
  await db.insert(conversationModel).values({
    id: conversationId,
    workspaceId: input.workspaceId,
    contactId,
  })
  return {
    contactId,
    contactInboxId,
    conversationId,
    sourceId: input.sourceId,
  }
}

export const seedWhatsappChannel = async (
  workspaceId: string,
  phoneNumberId: string,
): Promise<SeededChannel> => {
  const inboxId = createId()
  const wabaId = `waba-${phoneNumberId}`
  await db.insert(inboxModel).values({
    id: inboxId,
    name: `WA ${phoneNumberId}`,
    channel: "whatsapp",
    sourceId: phoneNumberId,
    workspaceId,
  })
  await db.insert(integrationWhatsappModel).values({
    id: createId(),
    auth: oauth2Auth("wa-token", {
      wabaId,
      businessId: `biz-${phoneNumberId}`,
      phoneNumber: {
        id: phoneNumberId,
        verified_name: "E2E",
        code_verification_status: "VERIFIED",
        display_phone_number: "15550001111",
        quality_rating: "GREEN",
        platform_type: "CLOUD_API",
        throughput: {},
        webhook_configuration: {},
      },
      webhookUrl: "https://example.test/webhook",
      isManual: true,
    }),
    phoneNumberId,
    wabaId,
    businessId: `biz-${phoneNumberId}`,
    name: `WA ${phoneNumberId}`,
    workspaceId,
    inboxId,
  })
  return { inboxId, channel: "whatsapp", identifier: phoneNumberId }
}

export const seedTeam = async (
  workspaceId: string,
  name: string,
  userIds: string[],
) => {
  const teamId = createId()
  await db.insert(inboxTeamModel).values({ id: teamId, workspaceId, name })
  for (const userId of userIds) {
    await db
      .insert(inboxTeamMemberModel)
      .values({ id: createId(), inboxTeamId: teamId, userId })
  }
  return teamId
}

export const seedQuestionnaire = async (workspaceId: string) => {
  const id = createId()
  await db
    .insert(questionnaireModel)
    .values({ id, workspaceId, name: uniq("questionnaire") })
  return id
}

export const seedSubmission = async (input: {
  workspaceId: string
  questionnaireId: string
  contactId: string
  status: "inProgress" | "completed" | "cancelled" | "failed" | "timeout"
  totalPoints: number | null
  completedAt: Date | null
}) => {
  const id = createId()
  await db.insert(questionnaireSubmissionModel).values({ id, ...input })
  return id
}

export const seedCalendar = async (workspaceId: string) => {
  const id = createId()
  await db.insert(appointmentCalendarModel).values({
    id,
    workspaceId,
    name: uniq("calendar"),
    timezone: "UTC",
    locationType: "onlineMeeting",
    publicLinkSlug: uniq("slug"),
  })
  return id
}

export const seedAppointment = async (input: {
  workspaceId: string
  calendarId: string
  contactId: string
  startAt: Date
  status?: "scheduled" | "cancelled"
  createdAt?: Date
  deletedAt?: Date | null
}) => {
  const id = createId()
  await db.insert(appointmentModel).values({
    id,
    workspaceId: input.workspaceId,
    calendarId: input.calendarId,
    contactId: input.contactId,
    startAt: input.startAt,
    endAt: new Date(input.startAt.getTime() + 30 * 60_000),
    inviteeTimezone: "UTC",
    locationType: "onlineMeeting",
    status: input.status ?? "scheduled",
    ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    deletedAt: input.deletedAt ?? null,
  })
  return id
}

export const seedMessage = async (input: {
  workspaceId: string
  conversationId: string
  contactInboxId: string
  direction: "incoming" | "outgoing"
  text: string | null
  createdAt: Date
  attachment?: { fileType: "image" | "file"; originPath: string }
}) => {
  const id = createId()
  await db.insert(messageModel).values({
    id,
    createdAt: input.createdAt,
    workspaceId: input.workspaceId,
    conversationId: input.conversationId,
    contactInboxId: input.contactInboxId,
    messageType: input.direction,
    contentType: "text",
    senderType: input.direction === "incoming" ? "contact" : "bot",
    text: input.text,
  })
  if (input.attachment) {
    await db.insert(attachmentModel).values({
      id: createId(),
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      messageId: id,
      messageCreatedAt: input.createdAt,
      fileType: input.attachment.fileType,
      mimeType: "image/png",
      originPath: input.attachment.originPath,
    })
  }
  return id
}

/** A webchat channel: the inbox and its integration row, as connecting the widget creates them. */
export const seedWebchatChannel = async (
  workspaceId: string,
): Promise<{ inboxId: string }> => {
  const inboxId = createId()
  await db.insert(inboxModel).values({
    id: inboxId,
    name: "Site chat",
    channel: "webchat",
    sourceId: `web-${inboxId}`,
    workspaceId,
  })
  await db.insert(integrationWebchatModel).values({
    id: createId(),
    auth: {},
    authorizedDomains: [],
    conversationStarters: [],
    persistentMenus: [],
    brandColor: "#111111",
    inboxId,
    name: "Site chat",
    workspaceId,
  })
  return { inboxId }
}

/** A Zalo Official Account, as connecting it stores it (`oaId` rides next to the OAuth tokens). */
export const seedZaloChannel = async (
  workspaceId: string,
  oaId: string,
  clientId: string,
): Promise<{ inboxId: string }> => {
  const inboxId = createId()
  await db.insert(inboxModel).values({
    id: inboxId,
    name: `Zalo OA ${oaId}`,
    channel: "zalo",
    sourceId: oaId,
    workspaceId,
  })
  await db.insert(integrationZaloModel).values({
    id: createId(),
    auth: {
      ...oauth2Auth("zalo-token", { version: "v4", oaName: `OA ${oaId}` }),
      clientId,
      tokens: {
        accessToken: "zalo-token",
        refreshToken: "zalo-refresh",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
      oaId,
    },
    oaId,
    name: `OA ${oaId}`,
    workspaceId,
    inboxId,
  })
  return { inboxId }
}

/**
 * A personal Zalo account. The encrypted session is a placeholder: the inbound
 * path never opens it (only the live socket and sends do).
 */
export const seedZaloPersonalChannel = async (
  workspaceId: string,
  zaloUserId: string,
): Promise<{ inboxId: string }> => {
  const inboxId = createId()
  await db.insert(inboxModel).values({
    id: inboxId,
    name: `Zalo ${zaloUserId}`,
    channel: "zaloPersonal",
    sourceId: zaloUserId,
    workspaceId,
  })
  await db.insert(integrationZaloPersonalModel).values({
    id: createId(),
    auth: {
      authType: "custom",
      zaloUserId,
      session: { v: 1, iv: "iv", text: "text", tag: "tag" },
    },
    zaloUserId,
    name: `Zalo ${zaloUserId}`,
    workspaceId,
    inboxId,
  })
  return { inboxId }
}

/** An email inbox (SMTP credentials; `id === inboxId === sourceId`, as the connect service writes it). */
export const seedSmtpChannel = async (
  workspaceId: string,
  fromAddress: string,
): Promise<{ inboxId: string }> => {
  const inboxId = createId()
  await db.insert(inboxModel).values({
    id: inboxId,
    name: fromAddress,
    channel: "smtp",
    sourceId: inboxId,
    workspaceId,
  })
  await db.insert(integrationSmtpModel).values({
    id: inboxId,
    auth: {
      authType: "custom",
      provider: "sendgrid",
      host: "smtp.sendgrid.net",
      port: 587,
      username: "apikey",
      password: "e2e-password",
    },
    name: fromAddress,
    fromAddress,
    workspaceId,
    inboxId,
  })
  return { inboxId }
}

/** A Twilio voice number; the Auth Token is whatever the caller already encrypted. */
export const seedVoiceChannel = async (
  workspaceId: string,
  phoneNumber: string,
  auth: {
    accountSid: string
    authTokenEncrypted: string
    webhookBaseUrl: string
  },
): Promise<{ inboxId: string }> => {
  const inboxId = createId()
  await db.insert(inboxModel).values({
    id: inboxId,
    name: phoneNumber,
    channel: "voice",
    sourceId: phoneNumber,
    workspaceId,
  })
  await db.insert(integrationVoiceModel).values({
    id: createId(),
    auth: { authType: "custom", provider: "twilio", ...auth },
    name: phoneNumber,
    provider: "twilio",
    phoneNumber,
    workspaceId,
    inboxId,
  })
  return { inboxId }
}
