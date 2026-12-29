import {
  adsCreateOwnerships,
  adsCreateRequestStates,
  adsCreateStepStates,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

const requestId = z
  .string()
  .min(1)
  .describe("The create request id (`requestId` of the call that made it).")

export const getCreateRequestInputSchema = z.object({ requestId })
export type GetCreateRequestInput = z.infer<typeof getCreateRequestInputSchema>

export const resumeCreateInputSchema = z.object({ requestId })
export type ResumeCreateInput = z.infer<typeof resumeCreateInputSchema>

export const removeCreatedPartsInputSchema = z.object({
  requestId,
  confirm: z
    .literal(true)
    .describe(
      "Must be true: removing deletes, at the network, the parts THIS request made (never an object it reused). It cannot be undone. Show the person the parts first (`ads.getCreateRequest`).",
    ),
})
export type RemoveCreatedPartsInput = z.infer<
  typeof removeCreatedPartsInputSchema
>

export const createRequestStepSchema = z.object({
  stepIndex: z.number().int().nonnegative(),
  kind: z.string(),
  name: z.string().describe("The name without our marker."),
  state: z
    .enum(adsCreateStepStates)
    .describe(
      "`intent`: not sent yet; `sent`: sent, the answer is not known yet; `created`: the network answered with the object; `adopted`: the answer was lost and the object was found by its marker; `refused`: the network refused it and it will be tried again; `failed`: refused for good, `ads.resumeCreate` tries again; `unknown`: no proof either way, it is NEVER sent again (look in the network's own tool); `ambiguous`: several objects carry our marker, nothing is done until a person looks; `removed`: cleaned up.",
    ),
  ownership: z
    .enum(adsCreateOwnerships)
    .describe(
      "`createdHere`: this request made it (cleanup may delete it); `reused`: the network returned an object that already existed (never deleted by us).",
    ),
  vendorObjectId: z.string().nullable(),
  code: z.string().nullable(),
  notFoundYet: z
    .boolean()
    .describe(
      "For a screen only: two reads did not find an object that may still appear. It never means the object does not exist and never allows a second send: check the network's own tool for an object named like this one.",
    ),
})

export const createRequestSchema = z.object({
  requestId: z.string(),
  kind: z.string(),
  network: z.string(),
  adAccountId: z.string(),
  state: z
    .enum(adsCreateRequestStates)
    .describe(
      "`queued`/`running`: being worked on, poll again; `needsAttention`: a person must act (`ads.resumeCreate`, `ads.removeCreatedParts`, or look in the network's tool); `done`: every part exists; `stopped`: cleaned up, never worked on again.",
    ),
  steps: z.array(createRequestStepSchema),
  canResume: z.boolean(),
  canRemove: z.boolean(),
  lookAgain: z
    .boolean()
    .describe(
      "Some part is unknown: `ads.resumeCreate` reads the network for it again (it never sends it again).",
    ),
  code: z
    .string()
    .nullable()
    .describe("Why the request waits for a person, when it does."),
})
export type CreateRequestView = z.infer<typeof createRequestSchema>

export const removeCreatedPartsOutputSchema = createRequestSchema.extend({
  removed: z.array(
    z.object({
      stepIndex: z.number().int(),
      kind: z.string(),
      name: z.string(),
      vendorObjectId: z.string().nullable(),
    }),
  ),
  kept: z.array(
    z.object({
      stepIndex: z.number().int(),
      kind: z.string(),
      name: z.string(),
      reason: z
        .enum(["reused", "inUse", "failed", "unresolved"])
        .describe(
          "`reused`: it existed before this request; `inUse`: the network says something still uses it; `failed`: the network refused the delete (try again); `unresolved`: it may exist but was never confirmed (look in the network's tool).",
        ),
    }),
  ),
})
export type RemoveCreatedPartsOutput = z.infer<
  typeof removeCreatedPartsOutputSchema
>
