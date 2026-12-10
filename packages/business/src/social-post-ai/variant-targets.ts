/**
 * One target per destination, each with the text the AI wrote for that
 * destination's network; a network the AI wrote nothing for gets `fallbackText`.
 */
export const targetsFromVariants = <Provider extends string>(props: {
  destinationIds: readonly string[]
  fallbackText: string
  providerOf: ReadonlyMap<string, Provider>
  variants: readonly { provider: Provider; text: string }[]
}): { destinationId: string; text: string }[] =>
  props.destinationIds.map((destinationId) => ({
    destinationId,
    text:
      props.variants.find(
        (variant) => variant.provider === props.providerOf.get(destinationId),
      )?.text ?? props.fallbackText,
  }))
