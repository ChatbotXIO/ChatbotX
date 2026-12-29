import {
  adsApprovalCategories,
  adsApprovalCategorySchema,
  adsStagedChangeStateSchema,
} from "@chatbotx.io/database/partials"
import { z } from "zod"
import { bulkUpdateEntitiesInputSchema } from "./entity-bulk-schema"
import { updateEntityInputSchema } from "./entity-change-schema"
import { deleteEntityInputSchema } from "./entity-structure-schema"
import { updateEntityStatusInputSchema } from "./schema"

export const approvalPolicySchema = z.object({
  requiredFor: z
    .array(adsApprovalCategorySchema)
    .describe(
      "Which kinds of change need a second person's approval. `money`: a budget, spend cap or bid that is raised (or not provably lowered), removing a spend cap, and turning ads on. `delete`: deleting a campaign, ad set or ad. Empty (the default): no approval is required and every call works as before.",
    ),
})
export type ApprovalPolicy = z.infer<typeof approvalPolicySchema>

export const setApprovalPolicyInputSchema = z.object({
  requiredFor: z
    .array(adsApprovalCategorySchema)
    .max(adsApprovalCategories.length)
    .describe(
      "The full list of kinds that need approval (replaces the saved one); `[]` switches approval off.",
    ),
})
export type SetApprovalPolicyInput = z.infer<
  typeof setApprovalPolicyInputSchema
>

/** The operations a staged change can stand for, each with exactly the input its direct call takes. */
export const stagedOperations = [
  "updateEntity",
  "bulkUpdateEntities",
  "updateEntityStatus",
  "deleteEntity",
] as const
export const stagedOperationSchema = z.enum(stagedOperations)
export type StagedOperation = z.infer<typeof stagedOperationSchema>

const stageVariants = [
  z.object({
    operation: z
      .literal("updateEntity")
      .describe(
        "Which write this stands for: `updateEntity`, `bulkUpdateEntities`, `updateEntityStatus` or `deleteEntity`.",
      ),
    input: updateEntityInputSchema.describe(
      "Exactly the input of `ads.updateEntity` (its `previewToken` from `ads.previewChange` included: staging spends it).",
    ),
  }),
  z.object({
    operation: z
      .literal("bulkUpdateEntities")
      .describe(
        "Which write this stands for: `updateEntity`, `bulkUpdateEntities`, `updateEntityStatus` or `deleteEntity`.",
      ),
    input: bulkUpdateEntitiesInputSchema.describe(
      "Exactly the input of `ads.bulkUpdateEntities` (its `previewToken` from `ads.previewBulkChange` included).",
    ),
  }),
  z.object({
    operation: z
      .literal("updateEntityStatus")
      .describe(
        "Which write this stands for: `updateEntity`, `bulkUpdateEntities`, `updateEntityStatus` or `deleteEntity`.",
      ),
    input: updateEntityStatusInputSchema.describe(
      "Exactly the input of `ads.updateEntityStatus`. Only `status: active` is ever staged.",
    ),
  }),
  z.object({
    operation: z
      .literal("deleteEntity")
      .describe(
        "Which write this stands for: `updateEntity`, `bulkUpdateEntities`, `updateEntityStatus` or `deleteEntity`.",
      ),
    input: deleteEntityInputSchema.describe(
      "Exactly the input of `ads.deleteEntity` (its `previewToken` from `ads.previewDeleteEntity` included).",
    ),
  }),
] as const

export const stageChangeInputSchema = z.discriminatedUnion(
  "operation",
  stageVariants,
)

/** The builder's twin takes the workspace in the path. */
export const stageChangeWorkspaceInputSchema = z.discriminatedUnion(
  "operation",
  [
    stageVariants[0].extend({ workspaceId: z.string() }),
    stageVariants[1].extend({ workspaceId: z.string() }),
    stageVariants[2].extend({ workspaceId: z.string() }),
    stageVariants[3].extend({ workspaceId: z.string() }),
  ],
)
export type StageChangeInput = z.infer<typeof stageChangeInputSchema>

/** Why staging or deciding did not happen. */
export const approvalCodes = z.enum([
  "permissionMissing",
  "approvalNotRequired",
  "previewRequired",
  "providerUnavailable",
  "notFound",
  "selfApproval",
  "alreadyDecided",
  "expired",
])
export type ApprovalCode = z.infer<typeof approvalCodes>

export const stageChangeOutputSchema = z.object({
  id: z
    .string()
    .nullable()
    .describe(
      "The staged change's id (poll `ads.listStagedChanges` with it); null when refused.",
    ),
  state: adsStagedChangeStateSchema
    .nullable()
    .describe(
      "`pending` when staged (or the same change was already waiting).",
    ),
  expiresAt: z.iso
    .datetime()
    .nullable()
    .describe(
      "A change nobody approved by then is `expired`: 7 days after staging.",
    ),
  isAlreadyWaiting: z
    .boolean()
    .describe(
      "True when the same change was already waiting (its id is returned).",
    ),
  refused: approvalCodes
    .nullable()
    .describe(
      "Why nothing was staged: `approvalNotRequired` (the policy does not cover this change: call it directly), `permissionMissing`, `previewRequired` (the preview token is missing, used, expired or for another input), `providerUnavailable`.",
    ),
})
export type StageChangeOutput = z.infer<typeof stageChangeOutputSchema>

export const listStagedChangesInputSchema = z.object({
  id: z.string().optional().describe("Only this staged change (to poll one)."),
  state: z
    .array(adsStagedChangeStateSchema)
    .max(6)
    .optional()
    .describe("Only these states; left out, every state."),
  mine: z.boolean().optional().describe("Only the changes this caller staged."),
  cursor: z.string().optional().describe("`nextCursor` of the previous page."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe("Items per page (1 to 100, default 50)."),
})
export type ListStagedChangesInput = z.infer<
  typeof listStagedChangesInputSchema
>

export const stagedChangeSchema = z.object({
  id: z.string(),
  operation: stagedOperationSchema,
  category: adsApprovalCategorySchema,
  network: z.string(),
  level: z.string(),
  input: z
    .record(z.string(), z.unknown())
    .describe(
      "What will be done: the input of the direct call (without its preview token).",
    ),
  objects: z
    .array(
      z.object({
        id: z.string(),
        name: z
          .string()
          .nullable()
          .describe(
            "The object's name in our synced copy now; null when we do not hold it.",
          ),
        currency: z
          .string()
          .nullable()
          .describe(
            "Its ad account's currency, for the amounts in `input`; null when we do not hold it.",
          ),
      }),
    )
    .describe(
      "The objects the change touches (the ids in `input`), with their names and currencies for a reader.",
    ),
  state: adsStagedChangeStateSchema,
  proposedByYou: z.boolean(),
  canDecide: z
    .boolean()
    .describe(
      "True when it is waiting, someone else staged it, and this caller holds the permission the change needs (delete: a superAdmin or an `adsAdmin` token; money: `ads`).",
    ),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable(),
  resultCode: z.string().nullable(),
  result: z
    .record(z.string(), z.unknown())
    .nullable()
    .describe(
      "The answer of the write once it ran (the output of the direct call).",
    ),
  resultRequestId: z
    .string()
    .nullable()
    .describe("The write's request: its rows are in `ads.listChanges`."),
})
export type StagedChange = z.infer<typeof stagedChangeSchema>

export const listStagedChangesOutputSchema = z.object({
  items: z.array(stagedChangeSchema),
  nextCursor: z.string().nullable(),
})
export type ListStagedChangesOutput = z.infer<
  typeof listStagedChangesOutputSchema
>

export const decideStagedChangeInputSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(32)
    .describe("The staged change's id, as `ads.stageChange` returned it."),
  decision: z
    .enum(["approve", "reject"])
    .describe(
      "`approve` runs the change now; `reject` drops it (the proposer may withdraw its own).",
    ),
  confirmSpend: z
    .boolean()
    .optional()
    .describe(
      "Approving only: set it true only after a person confirmed the spend warnings (as `confirmSpend` of the direct call): the approver, not the proposer, confirms them. Without it a raise that carries a warning stays `pending` with `resultCode` `confirmSpendRequired`.",
    ),
})
export type DecideStagedChangeInput = z.infer<
  typeof decideStagedChangeInputSchema
>

export const decideStagedChangeOutputSchema = z.object({
  id: z.string(),
  state: adsStagedChangeStateSchema.nullable(),
  result: z
    .record(z.string(), z.unknown())
    .nullable()
    .describe(
      "Approving: the answer of the write (the output of the direct call), null when it was sent back to `pending`.",
    ),
  resultCode: z.string().nullable(),
  refused: approvalCodes
    .nullable()
    .describe(
      "Why the decision was not taken: `selfApproval` (the proposer cannot approve), `permissionMissing`, `alreadyDecided`, `expired`, `notFound`.",
    ),
})
export type DecideStagedChangeOutput = z.infer<
  typeof decideStagedChangeOutputSchema
>
