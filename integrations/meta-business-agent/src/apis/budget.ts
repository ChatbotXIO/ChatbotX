import {
  type MetaBusinessAgentCredentials,
  metaBusinessAgentClient,
} from "../lib/http-client"
import {
  type BudgetInput,
  type BudgetsResponse,
  budgetsResponseSchema,
} from "../schemas"

const BUDGET_PATH = "agent_budget"

/**
 * Budgets belong to the business portfolio, so `credentials.entityId` is the
 * portfolio id here, not a phone number id.
 */
export const getBudgets = (
  credentials: MetaBusinessAgentCredentials,
): Promise<BudgetsResponse> =>
  metaBusinessAgentClient.request(budgetsResponseSchema, {
    ...credentials,
    method: "get",
    path: BUDGET_PATH,
  })

/**
 * Replaces the whole set: a budget left out is removed and `[]` clears all.
 * Rows with a `budget_id` keep it; Meta rejects a duplicate
 * `(unit, window, scope, start, end)` with a 400.
 */
export const setBudgets = (
  credentials: MetaBusinessAgentCredentials,
  budgets: BudgetInput[],
): Promise<BudgetsResponse> =>
  metaBusinessAgentClient.request(budgetsResponseSchema, {
    ...credentials,
    method: "post",
    path: BUDGET_PATH,
    json: { budgets },
  })
