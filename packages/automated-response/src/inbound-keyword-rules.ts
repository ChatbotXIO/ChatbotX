import { automatedResponseService } from "./utils"

/** The workspace's enabled Contact (inbound) Keyword rules, oldest first. */
export const findInboundKeywordRules = async (workspaceId: string) =>
  (await automatedResponseService.getAll(workspaceId)).filter(
    (rule) => rule.type === "inbound",
  )
