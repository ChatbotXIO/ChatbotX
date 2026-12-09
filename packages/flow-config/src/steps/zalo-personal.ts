import { createId, zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  errorStateDefaultFn,
  errorStateSchema,
  successStateDefaultFn,
  successStateSchema,
} from "../states"
import { baseStepSchema } from "./base"
import { stepTypes } from "./step-action"

/** Zalo keeps a friend request greeting short. */
export const ZALO_FRIEND_REQUEST_MESSAGE_MAX = 150

const friendRequestMessage = z
  .string()
  .trim()
  .max(ZALO_FRIEND_REQUEST_MESSAGE_MAX)
  .describe(
    "Greeting sent with the friend request (required by Zalo). Variables like {{first_name}} are filled in.",
  )

/** A Find/Add ZaloUser message; the channel splits longer text anyway. */
export const ZALO_FIND_USER_MESSAGE_MAX = 2000

/**
 * Find/Add ZaloUser: looks a phone number up on Zalo with a personal Zalo
 * account. Success = a Zalo user owns the number; error = none does, or Zalo
 * refused the lookup. Optionally befriends the user, creates them as a
 * contact of the account's inbox, sends them a text message from the account
 * (which also creates the contact), and saves their Zalo id / name / avatar
 * to custom fields of the contact running the flow.
 */
export const zaloPersonalFindUserStepSchema = baseStepSchema
  .extend({
    stepType: z
      .literal(stepTypes.enum.zaloPersonalFindUser)
      .describe('Step type discriminator: "zaloPersonalFindUser".'),
    inboxId: zodBigintAsString()
      .nullable()
      .describe(
        "Zalo personal inbox to search with (inboxes.list, channel zaloPersonal); null = the inbox of the conversation running the flow.",
      ),
    phoneNumber: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe(
        "Phone number to look up; may be a variable such as {{phone_number}}.",
      ),
    addFriend: z
      .boolean()
      .describe("Send a friend request to the user when found."),
    friendRequestMessage,
    createContact: z
      .boolean()
      .describe(
        "Create the found user as a contact of the Zalo personal inbox (no message is sent; see `sendMessage`).",
      ),
    // Defaults keep steps saved before these fields existed valid.
    sendMessage: z
      .boolean()
      .default(false)
      .describe(
        "Send `message` to the found user from the Zalo personal account. Creates the user as a contact of the account's inbox first, as `createContact` does; the message shows in that contact's conversation.",
      ),
    message: z
      .string()
      .trim()
      .max(ZALO_FIND_USER_MESSAGE_MAX)
      .default("")
      .describe(
        "Text sent when `sendMessage` is true. Variables like {{first_name}} are filled in from the contact running the flow.",
      ),
    zaloUserIdFieldId: zodBigintAsString()
      .nullable()
      .describe("Custom field to save the found Zalo user id into."),
    zaloNameFieldId: zodBigintAsString()
      .nullable()
      .describe("Custom field to save the found Zalo name into."),
    zaloAvatarFieldId: zodBigintAsString()
      .nullable()
      .describe("Custom field to save the found avatar URL into."),
    states: z.tuple([successStateSchema, errorStateSchema]),
  })
  .refine((step) => !step.addFriend || step.friendRequestMessage.length > 0, {
    message: "A friend request needs a message",
    path: ["friendRequestMessage"],
  })
  .refine((step) => !step.sendMessage || step.message.length > 0, {
    message: "Enter the message to send",
    path: ["message"],
  })

export type ZaloPersonalFindUserStepSchema = z.infer<
  typeof zaloPersonalFindUserStepSchema
>

export const zaloPersonalFindUserStepDefaultFn =
  (): ZaloPersonalFindUserStepSchema => ({
    id: createId(),
    stepType: stepTypes.enum.zaloPersonalFindUser,
    inboxId: null,
    phoneNumber: "",
    addFriend: false,
    friendRequestMessage: "",
    createContact: false,
    sendMessage: false,
    message: "",
    zaloUserIdFieldId: null,
    zaloNameFieldId: null,
    zaloAvatarFieldId: null,
    states: [successStateDefaultFn(), errorStateDefaultFn()],
  })

export const zaloPersonalFriendTargets = z.enum(["currentContact", "otherUser"])
export type ZaloPersonalFriendTarget = z.infer<typeof zaloPersonalFriendTargets>

/**
 * ZaloUser Request Friend: sends a friend request from the conversation's
 * personal Zalo account, to the contact running the flow or to another Zalo
 * user id. Success = Zalo accepted the request; error = it did not, or the
 * flow does not run on a personal Zalo conversation.
 */
export const zaloPersonalFriendRequestStepSchema = baseStepSchema
  .extend({
    stepType: z
      .literal(stepTypes.enum.zaloPersonalFriendRequest)
      .describe('Step type discriminator: "zaloPersonalFriendRequest".'),
    target: zaloPersonalFriendTargets.describe(
      "`currentContact`: the contact running the flow. `otherUser`: the Zalo user id in `zaloUserId`.",
    ),
    zaloUserId: z
      .string()
      .trim()
      .max(200)
      .describe(
        "Zalo user id for `otherUser`; may be a variable such as a custom field holding one.",
      ),
    message: friendRequestMessage.min(1),
    states: z.tuple([successStateSchema, errorStateSchema]),
  })
  .refine((step) => step.target !== "otherUser" || step.zaloUserId.length > 0, {
    message: "Enter the Zalo user id to send the request to",
    path: ["zaloUserId"],
  })

export type ZaloPersonalFriendRequestStepSchema = z.infer<
  typeof zaloPersonalFriendRequestStepSchema
>

export const zaloPersonalFriendRequestStepDefaultFn =
  (): ZaloPersonalFriendRequestStepSchema => ({
    id: createId(),
    stepType: stepTypes.enum.zaloPersonalFriendRequest,
    target: "currentContact",
    zaloUserId: "",
    message: "",
    states: [successStateDefaultFn(), errorStateDefaultFn()],
  })
