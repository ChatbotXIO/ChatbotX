import type { getChildLogger } from "@chatbotx.io/logger"

type IndependentStep = {
  name: string
  run: () => Promise<unknown>
}

/**
 * Runs every step in order, whether or not an earlier one failed. Each failure is
 * logged with its step name; the run then fails once, with all of them.
 */
export const runIndependentSteps = async (
  log: ReturnType<typeof getChildLogger>,
  label: string,
  steps: readonly IndependentStep[],
): Promise<void> => {
  const errors: unknown[] = []
  for (const step of steps) {
    try {
      await step.run()
    } catch (err) {
      log.error({ err, step: step.name }, `${label} step failed`)
      errors.push(err)
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, `${label} failed`)
  }
}
