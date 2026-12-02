import { z } from "zod"

export const decisionProviderKinds = z.enum([
  "typesafe",
  "systemOneCompatible",
  "openrouterDecision",
])
export type DecisionProviderKind = z.infer<typeof decisionProviderKinds>

export const decisionCredentialSources = z.enum(["workspace", "platform"])
export type DecisionCredentialSource = z.infer<typeof decisionCredentialSources>

export const decisionConnectionStatuses = z.enum(["enabled", "disabled"])
export type DecisionConnectionStatus = z.infer<
  typeof decisionConnectionStatuses
>

export const decisionConnectionTestStatuses = z.enum(["passed", "failed"])
export type DecisionConnectionTestStatus = z.infer<
  typeof decisionConnectionTestStatuses
>

export const decisionProfileStatuses = z.enum(["enabled", "disabled"])
export type DecisionProfileStatus = z.infer<typeof decisionProfileStatuses>

export type DecisionProfileContractJsonValue =
  | boolean
  | null
  | number
  | string
  | DecisionProfileContractJson
  | DecisionProfileContractJsonValue[]

export type DecisionProfileContractJson = {
  [key: string]: DecisionProfileContractJsonValue
}

export type DecisionProfileThresholdConfigJson =
  | { minimum: number; type: "choice_confidence" }
  | { operator: "gt" | "gte" | "lt" | "lte"; type: "score"; value: number }
  | { minimum: number; type: "noul_true_probability" }

/** Storage JSON stays independent of client-safe configuration contracts. */
export type GlobalRouterConfigJson = unknown
