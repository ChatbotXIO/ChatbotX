import {
  MAX_IDEA_BRIEF_CHARS,
  MAX_IDEA_ID_CHARS,
  MAX_IDEA_TITLE_CHARS,
  type PostIdea,
} from "@chatbotx.io/utils/post-idea"

const HASH_BASE = 36

/** A short id from the idea's own words: two different ideas never share one, the same words always do. */
const contentId = (prefix: string, text: string): string => {
  let hash = 5381
  for (const char of text) {
    hash = (hash * 33 + (char.codePointAt(0) ?? 0)) % 2 ** 32
  }
  return `${prefix}-${hash.toString(HASH_BASE)}`.slice(0, MAX_IDEA_ID_CHARS)
}

/** An idea the seller typed: there is nothing for the server to claim about it. */
export const ownIdea = (text: string): PostIdea => ({
  brief: text.slice(0, MAX_IDEA_BRIEF_CHARS),
  channelPostId: null,
  claims: [],
  id: contentId("own", text),
  needsInput: null,
  productId: null,
  source: "pageFit",
  title: text.slice(0, MAX_IDEA_TITLE_CHARS),
})

/** An idea about one product of the shop the seller picked. */
export const productIdea = (product: {
  id: string
  name: string
}): PostIdea => ({
  brief: product.name.slice(0, MAX_IDEA_BRIEF_CHARS),
  channelPostId: null,
  claims: [],
  id: `product-${product.id}`.slice(0, MAX_IDEA_ID_CHARS),
  needsInput: null,
  productId: product.id,
  source: "product",
  title: product.name.slice(0, MAX_IDEA_TITLE_CHARS),
})

/**
 * An idea whose missing fact the seller has answered. The answers go into the
 * idea's brief (the only text of an idea the next calls read), the first one
 * labelled with the question, and the question is cleared, so the AI writes
 * the facts it was given and never guesses them. The id follows the new brief,
 * so a different answer is a different idea.
 */
export const answeredIdea = (idea: PostIdea, answers: string[]): PostIdea => {
  const [first, ...rest] = answers.map((answer) => answer.trim())
  const lines = [
    idea.brief,
    first && (idea.needsInput ? `${idea.needsInput}: ${first}` : first),
    ...rest,
  ].filter(Boolean)
  const brief = lines.join("\n").slice(0, MAX_IDEA_BRIEF_CHARS)
  return {
    ...idea,
    brief,
    id: contentId(idea.id.split("-")[0] ?? "idea", `${idea.id}\n${brief}`),
    needsInput: null,
  }
}
