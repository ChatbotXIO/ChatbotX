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

/**
 * The targets of a thread: a network that takes thread parts gets the head as
 * its text and the other pieces as parts; any other network gets one post, the
 * pieces joined (`joined`). A part is never dropped.
 */
export const threadTargets = <Provider extends string>(props: {
  destinationIds: readonly string[]
  joined: string
  providerOf: ReadonlyMap<string, Provider>
  takesParts: (provider: Provider) => boolean
  thread: readonly string[]
}): { destinationId: string; parts?: { text: string }[]; text: string }[] => {
  const [head = "", ...rest] = props.thread
  return props.destinationIds.map((destinationId) => {
    const provider = props.providerOf.get(destinationId)
    return provider && props.takesParts(provider)
      ? {
          destinationId,
          parts: rest.map((text) => ({ text })),
          text: head,
        }
      : { destinationId, text: props.joined }
  })
}

/**
 * The draft as it is stored: the first destination's text is the post's shared
 * text, and a destination with the same words carries none of its own. A copy
 * would stay behind when the seller edits the shared text, and the old words
 * would be published. A destination with thread parts keeps its own head.
 */
export const followSharedText = <
  Target extends { parts?: readonly unknown[]; text?: string | null },
>(draft: {
  targets: readonly Target[]
  text: string
}): { targets: (Omit<Target, "text"> & { text?: string })[]; text: string } => {
  const isPlain = (target: Target) => !target.parts?.length
  const text =
    draft.targets.find((target) => isPlain(target) && target.text)?.text ??
    draft.text
  return {
    targets: draft.targets.map(({ text: own, ...target }) => {
      const follows = !(own && (target.parts?.length || own !== text))
      return follows ? target : { ...target, text: own }
    }),
    text,
  }
}
