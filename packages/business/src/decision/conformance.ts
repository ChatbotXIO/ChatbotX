import type { DecisionProviderKind } from "@chatbotx.io/database/partials"
import { normalizeDecisionProviderResponse } from "./adapters"
import { postDecisionRequest } from "./transport"

export type DecisionConformanceResult = {
  code: string
  latencyMs: number
  model: string
  status: "failed" | "passed"
}

const conformanceContract = {
  inputs: [{ key: "currentMessage" as const, required: true as const }],
  questions: [
    {
      instructions: "Classify the test input.",
      key: "choice_test",
      label: "Choice",
      options: [
        { description: "First test choice.", label: "One", value: "one" },
        { description: "Second test choice.", label: "Two", value: "two" },
      ],
      type: "choice" as const,
    },
    {
      instructions: "Score the test input.",
      key: "score_test",
      label: "Score",
      levels: [
        { description: "Low test score.", label: "1", value: 1 },
        { description: "High test score.", label: "2", value: 2 },
      ],
      type: "score" as const,
    },
    {
      instructions: "Evaluate the test input.",
      key: "noul_test",
      label: "Noul",
      type: "noul" as const,
    },
  ],
}

/**
 * Sends one conformance evaluation through `post` and validates the normalized
 * response. The single source of the contract and the pass/fail rule, shared by
 * a saved connection's test and the admin key check. Never throws: transport or
 * contract failures resolve to `status: "failed"`.
 */
export const runConformanceProbe = async (input: {
  model: string
  post: (body: object) => Promise<{ body: string; status: number }>
}): Promise<DecisionConformanceResult> => {
  const startedAt = Date.now()
  try {
    const response = await input.post({
      model: input.model,
      questions: Object.fromEntries(
        conformanceContract.questions.map((question) => [
          question.key,
          question,
        ]),
      ),
      state: { currentMessage: "Decision connection conformance test" },
    })
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Decision provider returned status ${response.status}`)
    }
    normalizeDecisionProviderResponse({
      contract: conformanceContract,
      raw: JSON.parse(response.body),
    })
    return {
      code: "ok",
      latencyMs: Date.now() - startedAt,
      model: input.model,
      status: "passed",
    }
  } catch {
    return {
      code: "failed",
      latencyMs: Date.now() - startedAt,
      model: input.model,
      status: "failed",
    }
  }
}

/**
 * Checks an unsaved provider key without reading a DecisionConnection row and
 * without platform admission, so the admin AI Router settings can check a key
 * before it is saved — and before any model policy exists for it (admission
 * would refuse a model with no policy row). Deliberate; keep it that way.
 */
export const runDecisionConformanceTest = (input: {
  authorization: string
  endpoint: string | null
  model: string
  providerKind: DecisionProviderKind
}): Promise<DecisionConformanceResult> =>
  runConformanceProbe({
    model: input.model,
    post: (body) =>
      postDecisionRequest({
        authorization: input.authorization,
        body,
        endpoint: input.endpoint,
        providerKind: input.providerKind,
      }),
  })
