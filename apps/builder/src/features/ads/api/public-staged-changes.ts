import {
  decideAdsStagedChange,
  getApprovalPolicy,
  listAdsStagedChanges,
  setApprovalPolicy,
  stageAdsChange,
} from "@chatbotx.io/business/ads-entity-management"
import {
  approvalPolicySchema,
  decideStagedChangeInputSchema,
  decideStagedChangeOutputSchema,
  listStagedChangesInputSchema,
  listStagedChangesOutputSchema,
  setApprovalPolicyInputSchema,
  stageChangeInputSchema,
  stageChangeOutputSchema,
} from "@chatbotx.io/business/ads-entity-management/approval-schema"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { tokenHasAnyScope } from "@/lib/public-api/token-scope"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  ADS_DECIDE_STAGED_CHANGE_PATH,
  ADS_STAGED_CHANGES_PATH,
} from "../lib/api-paths"

// A token holding only `adsAdmin` can delete directly, so it must be able to stage and decide a delete too: the call needs either scope, and what it may do is decided per kind of change below.
const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope(["ads", "adsAdmin"])
const adminTokenAuthAPI = workspaceTokenAuthAPIForScope("adsAdmin")

type TokenContext = {
  apiCredentialId?: string
  oauthPrincipal?: { subject: string }
  accountToken?: { userId: string }
  apiToken?: {
    scopes: Parameters<typeof tokenHasAnyScope>[0]
    permission: string
  }
}

/** The same identity `ads.updateEntity` and the other write calls use for a token (an MCP client acts for its user). */
const credentialOf = (context: TokenContext): string =>
  context.oauthPrincipal
    ? `${context.apiCredentialId ?? "oauth"}:${context.oauthPrincipal.subject}`
    : (context.apiCredentialId ?? "token")

/**
 * The person behind a token, when the credential is one person's: an MCP
 * client's user, an account token's user. A workspace token is only itself (it
 * has no individual identity), so the rule "not the proposer" compares
 * credentials for it.
 */
const personOf = (context: TokenContext): string | undefined =>
  context.oauthPrincipal?.subject ?? context.accountToken?.userId

const actorOf = (context: TokenContext) =>
  ({
    via: "token",
    credentialId: credentialOf(context),
    personId: personOf(context),
  }) as const

/** A delete (so its staging and decision) is the admin's: the `adsAdmin` scope; a money change needs the `ads` scope. A read-only token holds neither. */
const callerOf = (context: TokenContext) => {
  const isFull = context.apiToken?.permission !== "read_only"
  return {
    canAdmin:
      isFull && tokenHasAnyScope(context.apiToken?.scopes, ["adsAdmin"]),
    canWriteAds: isFull && tokenHasAnyScope(context.apiToken?.scopes, ["ads"]),
  }
}

const STAGE_EXAMPLE = {
  operation: "updateEntity",
  input: {
    network: "meta",
    level: "adSet",
    id: "120212345678900001",
    change: { kind: "budget", amount: "50.00" },
    expected: "30.00",
    previewToken: "00000000-0000-4000-8000-000000000000",
  },
} as const

/** `ads.stageChange`, `ads.listStagedChanges`, `ads.decideStagedChange`, `ads.getApprovalPolicy`, `ads.setApprovalPolicy`: the builder's twins are in `staged-changes.ts`. */
export const adsStagedChangesPublicRouter = {
  stageChange: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: ADS_STAGED_CHANGES_PATH,
      summary: "Stage ad change for approval",
      description:
        "When the workspace requires a second person's approval for a kind of change (`ads.getApprovalPolicy`: `money` or `delete`; off by default), the direct call (`ads.updateEntity`, `ads.bulkUpdateEntities`, `ads.updateEntityStatus` with `active`, `ads.deleteEntity`) is refused with `approvalRequired` and nothing is sent. Call this with the SAME input instead (`operation` names the call, `input` is exactly what the direct call takes, its `previewToken` included: it is spent here). Nothing is sent to the network until a different person approves (`ads.decideStagedChange`). Poll `ads.listStagedChanges` with the returned `id`: `pending`, then `applied` (the answer of the write is in `result`), `failed` (`resultCode`, for example `stale`: the object moved since you looked), `rejected` or `expired` (7 days). Staging the same change while it waits returns the waiting one (`isAlreadyWaiting`). `approvalNotRequired` means the policy does not cover this change: call it directly. A delete needs the `adsAdmin` scope here too. Needs the `ads` scope, a full-access token and a credential that names one person (an MCP client or an account token): a plain workspace token cannot stage (`permissionMissing`), because whoever holds it could then approve as a member.",
      tags: ["Ads"],
    })
    .input(stageChangeInputSchema.meta({ examples: [STAGE_EXAMPLE] }))
    .output(stageChangeOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      stageAdsChange(
        { ...input, workspaceId: context.workspace.id },
        actorOf(context),
        callerOf(context),
      ),
    ),

  listStagedChanges: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: ADS_STAGED_CHANGES_PATH,
      summary: "List ad changes waiting for approval",
      description:
        "The staged changes of the workspace, newest first (page with `nextCursor`). Filter by `id` (poll one), `state` and `mine`. Each item says what will be done (`input`), its `state`, whether you staged it (`proposedByYou`) and whether you may decide it now (`canDecide`: it is waiting, someone else staged it, and your token holds the permission the change needs: `ads` for money, `adsAdmin` for a delete). `result` is the write's answer once it ran, `resultRequestId` its rows in `ads.listChanges`. Needs the `ads` scope; a read-only token works.",
      tags: ["Ads"],
    })
    .input(listStagedChangesInputSchema)
    .output(listStagedChangesOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      listAdsStagedChanges(
        { ...input, workspaceId: context.workspace.id },
        { actor: actorOf(context), caller: callerOf(context) },
      ),
    ),

  decideStagedChange: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: ADS_DECIDE_STAGED_CHANGE_PATH,
      summary: "Approve or reject staged ad change",
      description:
        "`approve` runs the change now through the normal write pipeline: the object is read live again, a value other than the one the proposer saw is `stale` (nothing sent), the spend guard rails and the 24-hour ledger are judged again, and the write is recorded in `ads.listChanges`. The proposer cannot approve its own change (`selfApproval`: the same member or token, or the same person behind two identities such as an MCP client and an account token; a workspace token has no individual identity, so it can reject but never approve: approve as a member, an MCP client or an account token, else `permissionMissing`). You must hold the permission the change needs (`ads` for money, `adsAdmin` for a delete, else `permissionMissing`). Set `confirmSpend` only after a person confirmed the spend warnings: a raise that carries one stays `pending` with `resultCode` `confirmSpendRequired` without it. Of two decisions at once exactly one wins (`alreadyDecided`); an expired change is `expired`. Repeating your own decision returns the same answer. `reject` records you as the decider and sends nothing. Needs the `ads` scope and a full-access token.",
      tags: ["Ads"],
    })
    .input(decideStagedChangeInputSchema)
    .output(decideStagedChangeOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      decideAdsStagedChange(
        { ...input, workspaceId: context.workspace.id },
        actorOf(context),
        callerOf(context),
      ),
    ),

  getApprovalPolicy: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/approval-policy",
      summary: "Get which ad changes need approval",
      description:
        "`requiredFor` lists the kinds of change that need a second person's approval: `money` (a budget, spend cap or bid that is raised or not provably lowered, removing a spend cap, any schedule change, turning ads on) and `delete`. Empty (the default) means every call works directly. Needs the `ads` scope; a read-only token works.",
      tags: ["Ads"],
    })
    .output(approvalPolicySchema)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context }) => getApprovalPolicy(context.workspace.id)),

  setApprovalPolicy: adminTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/ads/approval-policy",
      summary: "Set which ad changes need approval",
      description:
        "Replaces the list of kinds that need a second person's approval (`[]` switches approval off). Changes already waiting stay waiting. Needs the `adsAdmin` scope and a full-access token.",
      tags: ["Ads"],
    })
    .input(setApprovalPolicyInputSchema)
    .output(approvalPolicySchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      setApprovalPolicy(context.workspace.id, input),
    ),
}
