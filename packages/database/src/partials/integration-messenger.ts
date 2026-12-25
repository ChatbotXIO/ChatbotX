import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { uploadModes } from "./shared"

/**
 * How a Messenger Page was connected: Facebook Login (`facebookLogin`) or a
 * pasted Meta System User token (`systemUser`). Stored in the satellite row's
 * `auth.metadata.loginType`; a row with none predates the field and is
 * `facebookLogin`. Lives here so SQL filters and the integration share it.
 */
export const messengerLoginTypes = z.enum(["facebookLogin", "systemUser"])
export type MessengerLoginType = z.infer<typeof messengerLoginTypes>

/**
 * `messengerLoginTypes` as the public API spells it (`connectedWith` on a
 * Messenger channel resource). The one mapping from the stored value.
 */
export const messengerConnectedWith = z.enum(["facebook_login", "system_user"])
export type MessengerConnectedWith = z.infer<typeof messengerConnectedWith>

/** What a System User token update did to one Page. */
export const systemUserPageOutcomes = z.enum([
  "updated",
  "subscriptionFailed",
  "notListed",
  "missingTask",
  "missingPageToken",
  "conflict",
  "quotaExceeded",
  "failed",
])
export type SystemUserPageOutcome = z.infer<typeof systemUserPageOutcomes>

/** Why a listed Page cannot be connected with the token. */
export const systemUserPageUnavailableReasons = systemUserPageOutcomes.extract([
  "missingPageToken",
  "missingTask",
])
export type SystemUserPageUnavailableReason = z.infer<
  typeof systemUserPageUnavailableReasons
>

/** One Page's result of a System User connect. */
export const systemUserConnectOutcomes = z.enum([
  "connected",
  "alreadyConnected",
  "connectedInAnotherWorkspace",
  "notListed",
  "missingTask",
  "missingPageToken",
  "quotaExceeded",
  "failed",
])
export type SystemUserConnectOutcome = z.infer<typeof systemUserConnectOutcomes>

/** A problem on a Page that did connect. */
export const systemUserConnectWarnings = z.enum([
  "subscriptionFailed",
  "followUpFailed",
])
export type SystemUserConnectWarning = z.infer<typeof systemUserConnectWarnings>

/** Which Meta app a System User token belongs to: the platform's (or the reseller's) or the account's own. */
export const systemUserAppSources = z.enum(["platform", "ownApp"])
export type SystemUserAppSource = z.infer<typeof systemUserAppSources>

/** Which Pages a pasted token replaces: the one, or every Page of the workspace connected with the same System User. */
export const systemUserTokenTargets = z.enum(["page", "same_system_user"])
export type SystemUserTokenTarget = z.infer<typeof systemUserTokenTargets>

/** What a Page's permissions become; a side Meta or an earlier capture did not report is null, and so is the diff. */
export const systemUserPermissionDiff = z.object({
  previous: z.array(z.string()).nullable(),
  granted: z.array(z.string()).nullable(),
  added: z.array(z.string()).nullable(),
  removed: z.array(z.string()).nullable(),
})
export type SystemUserPermissionDiff = z.infer<typeof systemUserPermissionDiff>

export const MESSENGER_CONNECTED_WITH_BY_LOGIN_TYPE = {
  facebookLogin: messengerConnectedWith.enum.facebook_login,
  systemUser: messengerConnectedWith.enum.system_user,
} as const satisfies Record<MessengerLoginType, MessengerConnectedWith>

export const messengerPersistentMenuTypes = z.enum(["flow", "url"])

export const messengerPersistentMenuSchema = z.discriminatedUnion("type", [
  z.object({
    label: z.string().min(1).describe("Button text shown to the user."),
    type: z
      .literal(messengerPersistentMenuTypes.enum.flow)
      .describe("Item action: `flow` runs a flow when tapped."),
    flowId: zodBigintAsString().describe(
      "Flow to run when the item is tapped. Get it from `flows.list`.",
    ),
  }),
  z.object({
    label: z.string().min(1).describe("Button text shown to the user."),
    type: z
      .literal(messengerPersistentMenuTypes.enum.url)
      .describe("Item action: `url` opens a web link when tapped."),
    url: z.url().describe("Absolute URL to open (https recommended)."),
  }),
])
export type MessengerPersistentMenu = z.infer<
  typeof messengerPersistentMenuSchema
>

export const messengerPersonaSchema = z.object({
  // Stable local id (createId). Referenced by the "Set Persona" flow step and
  // stored on ContactInbox.personaId. Stays constant across edits, unlike the
  // Facebook persona id which is recreated whenever the persona changes.
  id: z.string(),
  // Facebook persona id, populated after the persona is registered with Facebook
  // on save. Empty until then; a renamed/re-pictured persona gets a new one.
  facebookPersonaId: z.string().optional(),
  isDefault: z.boolean(),
  name: z.string(),
  profilePicture: z.object({
    id: zodBigintAsString(),
    url: z.url(),
    mode: uploadModes,
  }),
})
export type MessengerPersona = z.infer<typeof messengerPersonaSchema>

export const messengerConversationStarterSchema = z.object({
  question: z.string(),
  flowId: zodBigintAsString(),
})
export type MessengerConversationStarter = z.infer<
  typeof messengerConversationStarterSchema
>

export const messengerTemplateStatusSchema = z.enum([
  "APPROVED",
  "PENDING",
  "REJECTED",
])
export type MessengerTemplateStatus = z.infer<
  typeof messengerTemplateStatusSchema
>

export const messengerTemplateParameterFormatSchema = z.enum([
  "POSITIONAL",
  "NAMED",
])
export type MessengerTemplateParameterFormat = z.infer<
  typeof messengerTemplateParameterFormatSchema
>
