import { aiCreditUsageService } from "@chatbotx.io/business/ai-platform"
import {
  aiCreditBalanceResource,
  aiCreditUsageDetailQuery,
  aiCreditUsageExportResource,
  aiCreditUsageOverviewResource,
  aiCreditUsagePageQuery,
  aiCreditUsagePageResource,
  aiCreditUsageQuery,
  aiCreditUsageRowResource,
  aiCreditWorkspacePageResource,
  aiCreditWorkspaceQuery,
} from "@chatbotx.io/business/ai-platform/client"
import { possibleErrorsOnFindingResource } from "@/lib/orpc/orpc-error-helper"
import { resolveRequestTenantId } from "@/lib/tenant/request-tenant"
import { accountTokenAPIForScope } from "@/orpc"

const accountAPI = accountTokenAPIForScope("ai_credit_usage")

export const accountAiCreditUsagePublicRouter = {
  listWorkspaces: accountAPI
    .route({
      method: "GET",
      path: "/v1/account-ai-credit-usage/workspaces",
      summary: "List workspaces for AI credit report filters",
      description:
        "Account token with ai_credit_usage scope only. Returns at most 50 workspaces with retained calls paid by this account in the last 400 UTC days, independent of report filters. Search visible names or historical IDs; inaccessible names remain null. Follow nextCursor for more results. Workspace tokens cannot list account workspaces.",
      tags: ["Account AI Credit Usage"],
    })
    .input(aiCreditWorkspaceQuery)
    .output(aiCreditWorkspacePageResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await aiCreditUsageService.listWorkspaces(
          {
            kind: "personal",
            userId: context.user.id,
            tenantId: await resolveRequestTenantId(),
          },
          input,
        ),
    ),
  getBalance: accountAPI
    .route({
      method: "GET",
      path: "/v1/account-ai-credit-usage/balance",
      summary: "Get AI credit balance",
      description:
        "Account token with explicit ai_credit_usage scope only. Workspace tokens cannot read account balances. Balance is independent of report filters; null means no quota row. Exact decimal strings; remaining can be negative.",
      tags: ["Account AI Credit Usage"],
    })
    .output(aiCreditBalanceResource)
    .handler(
      async ({ context }) =>
        await aiCreditUsageService.getBalance({
          kind: "personal",
          userId: context.user.id,
          tenantId: await resolveRequestTenantId(),
        }),
    ),
  getOverview: accountAPI
    .route({
      method: "GET",
      path: "/v1/account-ai-credit-usage/overview",
      summary: "Get AI credit usage overview",
      description:
        "Account token with explicit ai_credit_usage scope only; payer is the authenticated account and tenant is resolved by the server. UTC dates are inclusive and limited to 400 calendar days. Credits are exact decimal strings from the charge ledger, never recalculated prices. Pending has no final charge. Settled does not imply business success; calls are not messages. Includes retained charges paid by this account across workspaces. Historical coverage before ledger rollout is unknown. No legacy usage is added.",
      tags: ["Account AI Credit Usage"],
    })
    .input(aiCreditUsageQuery)
    .output(aiCreditUsageOverviewResource)
    .handler(
      async ({ context, input }) =>
        await aiCreditUsageService.getOverview(
          {
            kind: "personal",
            userId: context.user.id,
            tenantId: await resolveRequestTenantId(),
          },
          input,
        ),
    ),
  listTransactions: accountAPI
    .route({
      method: "GET",
      path: "/v1/account-ai-credit-usage/transactions",
      summary: "List AI credit transactions",
      description:
        "Account token with explicit ai_credit_usage scope only; payer is the authenticated account and tenant is resolved by the server. UTC dates are inclusive and limited to 400 calendar days. Credits are exact decimal strings from the charge ledger, never recalculated prices. Pending has no final charge. Settled does not imply business success; calls are not messages. Includes retained charges paid by this account across workspaces. Historical coverage before ledger rollout is unknown. No legacy usage is added.",
      tags: ["Account AI Credit Usage"],
    })
    .input(aiCreditUsagePageQuery)
    .output(aiCreditUsagePageResource)
    .handler(
      async ({ context, input }) =>
        await aiCreditUsageService.listTransactions(
          {
            kind: "personal",
            userId: context.user.id,
            tenantId: await resolveRequestTenantId(),
          },
          input,
        ),
    ),
  getTransaction: accountAPI
    .route({
      method: "GET",
      path: "/v1/account-ai-credit-usage/transactions/{callId}",
      summary: "Get AI credit transaction",
      description:
        "Account token with explicit ai_credit_usage scope only; payer is the authenticated account and tenant is resolved by the server. UTC dates are inclusive and limited to 400 calendar days. Credits are exact decimal strings from the charge ledger, never recalculated prices. Pending has no final charge. Settled does not imply business success; calls are not messages. Includes retained charges paid by this account across workspaces. Historical coverage before ledger rollout is unknown. No legacy usage is added.",
      tags: ["Account AI Credit Usage"],
    })
    .input(aiCreditUsageDetailQuery)
    .output(aiCreditUsageRowResource.nullable())
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await aiCreditUsageService.getTransaction(
          {
            kind: "personal",
            userId: context.user.id,
            tenantId: await resolveRequestTenantId(),
          },
          input,
        ),
    ),
  exportTransactions: accountAPI
    .route({
      method: "GET",
      path: "/v1/account-ai-credit-usage/export",
      summary: "Export AI credit transactions",
      description:
        "Account token with explicit ai_credit_usage scope only; payer is the authenticated account and tenant is resolved by the server. UTC dates are inclusive and limited to 400 calendar days. Credits are exact decimal strings from the charge ledger, never recalculated prices. Pending has no final charge. Settled does not imply business success; calls are not messages. Includes retained charges paid by this account across workspaces. Historical coverage before ledger rollout is unknown. No legacy usage is added.",
      tags: ["Account AI Credit Usage"],
    })
    .input(aiCreditUsageQuery)
    .output(aiCreditUsageExportResource)
    .handler(
      async ({ context, input }) =>
        await aiCreditUsageService.exportTransactions(
          {
            kind: "personal",
            userId: context.user.id,
            tenantId: await resolveRequestTenantId(),
          },
          input,
        ),
    ),
}
