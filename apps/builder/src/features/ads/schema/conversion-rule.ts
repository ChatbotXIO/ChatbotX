import {
  adsConversionRuleResource,
  createAdsConversionRuleInput,
  listAdsConversionRulesInput,
  toggleAdsConversionRuleInput,
  updateAdsConversionRuleInput,
} from "@chatbotx.io/business/ads-conversion/schema"
import { z } from "zod"

export const createAdsConversionRuleRequest = createAdsConversionRuleInput.omit(
  {
    workspaceId: true,
  },
)
export type CreateAdsConversionRuleRequest = z.infer<
  typeof createAdsConversionRuleRequest
>

export const updateAdsConversionRuleRequest = updateAdsConversionRuleInput.omit(
  {
    workspaceId: true,
  },
)
export type UpdateAdsConversionRuleRequest = z.infer<
  typeof updateAdsConversionRuleRequest
>

export const toggleAdsConversionRuleRequest = toggleAdsConversionRuleInput.omit(
  {
    workspaceId: true,
  },
)
export type ToggleAdsConversionRuleRequest = z.infer<
  typeof toggleAdsConversionRuleRequest
>

export const listAdsConversionRulesRequest = listAdsConversionRulesInput
export const listAdsConversionRulesResponse = z.object({
  data: z.array(adsConversionRuleResource),
})
export type ListAdsConversionRulesResponse = z.infer<
  typeof listAdsConversionRulesResponse
>
