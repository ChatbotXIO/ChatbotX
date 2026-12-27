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
import { resolveRequestTenantId } from "@/lib/tenant/request-tenant"
import { authorizedAPI } from "@/orpc"

export const aiCreditUsageAPI = {
  listWorkspaces: authorizedAPI
    .route({ method: "GET", path: "/account/ai-credit-usage/workspaces" })
    .input(aiCreditWorkspaceQuery)
    .output(aiCreditWorkspacePageResource)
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
  getBalance: authorizedAPI
    .route({ method: "GET", path: "/account/ai-credit-usage/balance" })
    .output(aiCreditBalanceResource)
    .handler(
      async ({ context }) =>
        await aiCreditUsageService.getBalance({
          kind: "personal",
          userId: context.user.id,
          tenantId: await resolveRequestTenantId(),
        }),
    ),
  getOverview: authorizedAPI
    .route({ method: "GET", path: "/account/ai-credit-usage/overview" })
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
  listTransactions: authorizedAPI
    .route({ method: "GET", path: "/account/ai-credit-usage/transactions" })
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
  getTransaction: authorizedAPI
    .route({
      method: "GET",
      path: "/account/ai-credit-usage/transactions/{callId}",
    })
    .input(aiCreditUsageDetailQuery)
    .output(aiCreditUsageRowResource.nullable())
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
  exportTransactions: authorizedAPI
    .route({ method: "GET", path: "/account/ai-credit-usage/export" })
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
