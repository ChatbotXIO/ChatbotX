import { ChatbotXException } from "@chatbotx.io/business/errors"
import { base } from "@/middlewares/context"

/**
 * A `ChatbotXException` whose `data.retryAfterSeconds` says how long to wait
 * (a busy lock, Meta rate limiting the number) answers with a `Retry-After`
 * header too. Chain it on a router's base procedure: it sees the exception
 * before the error mapping turns it into an `ORPCError`.
 */
export const setRetryAfterOnError = base.middleware(
  async ({ context, next }) => {
    try {
      return await next()
    } catch (error) {
      const retryAfterSeconds =
        error instanceof ChatbotXException
          ? error.data?.retryAfterSeconds
          : undefined
      if (retryAfterSeconds !== undefined) {
        context.resHeaders?.set("Retry-After", String(retryAfterSeconds))
      }
      throw error
    }
  },
)
