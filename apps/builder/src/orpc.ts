import {
  ChatbotXException,
  DestinationChoiceError,
  toPublicErrorMessage,
} from "@chatbotx.io/business/errors"
import { MetaConversionsRequestError } from "@chatbotx.io/business/meta-conversions/errors"
import { ModelNotfoundException } from "@chatbotx.io/database/errors"
import type {
  AccountApiTokenScope,
  WorkspaceApiTokenScope,
} from "@chatbotx.io/database/partials"
import { FlowAuthoringException } from "@chatbotx.io/flow-config"
import { SdkException } from "@chatbotx.io/sdk"
import { oo } from "@orpc/openapi"
import { ORPCError, onError, ValidationError } from "@orpc/server"
import { ActionValidationError } from "next-safe-action"
import { z } from "zod"
import { assertAccountScope } from "@/lib/account-token/require-account-scope"
import { logger } from "./lib/log"
import { forwardsErrorData } from "./lib/orpc/forwards-error-data"
import type { OperationObjectWithMcp } from "./lib/orpc/mcp-annotations"
import { commonApiErrors } from "./lib/orpc/orpc-error-helper"
import { tokenHasAnyScope } from "./lib/public-api/token-scope"
import { accountTokenAuthMiddleware } from "./middlewares/account-token-auth"
import { authMiddleware } from "./middlewares/auth"
import { channelApiTokenAuthMidddleware } from "./middlewares/channel-api-token-auth"
import { base } from "./middlewares/context"
import { apiIdempotencyMiddleware } from "./middlewares/idempotency"
import {
  mobileUserAuthMiddleware,
  mobileUserPasswordChangeAuthMiddleware,
} from "./middlewares/mobile-user-auth"
import { workspaceTokenAuthMidddleware } from "./middlewares/workspace-token-auth"

const CHANNEL_ERROR_FALLBACK = "The provider rejected the request."

/**
 * Translates domain errors thrown below a handler into the ORPCError the
 * client expects, or returns `undefined` when the error is not one we know.
 * `instanceof` (not `error.name`) so subclasses such as
 * `SlotUnavailableException` are mapped too. Channel/provider failures
 * (`SdkException` — e.g. `FacebookAdsException`) reuse the shared
 * `toPublicErrorMessage` helper so the provider's own message (Meta's
 * "(#100) …") reaches the UI instead of a generic 500 — a service must NOT
 * hand-roll its own error wrapping.
 */
/**
 * A `ChatbotXException` carrying `data` holds an i18n KEY in `message` (e.g.
 * `"validation.maxItemsReached"`), which server actions re-localize in their
 * own catch via `getTranslations()`. This interceptor is sync and has no
 * request-scoped translator, so it cannot localize — but it must never emit a
 * bare key to an API consumer. Fall back to the key plus its params so the
 * response is at least self-describing; a handler that wants real
 * localization should translate before the error reaches here.
 */
function toDisplayMessage(error: ChatbotXException): string {
  // Conversions errors carry plain English (never an i18n key); their `data`
  // is a machine-readable detail (`reason`, `by`/`eventId`), not message params.
  if (!error.data || error instanceof MetaConversionsRequestError) {
    return error.message
  }
  const params = Object.entries(error.data)
    .map(([key, value]) => `${key}=${value}`)
    .join(", ")
  return params ? `${error.message} (${params})` : error.message
}

function toKnownOrpcError(
  error: unknown,
): ORPCError<string, unknown> | undefined {
  if (error instanceof DestinationChoiceError) {
    return new ORPCError(error.code, {
      data: { fix: error.fix, options: error.options, url: error.url },
      message: error.message,
      status: error.httpStatusCode,
    })
  }

  if (error instanceof ChatbotXException) {
    return new ORPCError(error.code, {
      message: toDisplayMessage(error),
      status: error.httpStatusCode ?? 400,
      ...(forwardsErrorData(error) ? { data: error.data } : {}),
    })
  }

  if (error instanceof ModelNotfoundException) {
    return new ORPCError("notFound", { message: error.message, status: 404 })
  }

  if (error instanceof SdkException) {
    return new ORPCError("BAD_REQUEST", {
      message: toPublicErrorMessage(error, CHANNEL_ERROR_FALLBACK),
      status: error.httpStatusCode ?? 400,
    })
  }

  // A shared action helper called `returnValidationErrors` — a 4xx, not a
  // crash. Temporary until every handler calls the service directly.
  if (error instanceof ActionValidationError) {
    return new ORPCError("invalidRequestData", {
      message: error.message,
      status: 422,
      data: error.validationErrors,
    })
  }

  // `compileFlowSpec` (`@chatbotx.io/flow-config`) rejects an agent-authored
  // flow spec with every error it found (unknown template/flow names, an
  // unreachable step, a bad `goto` target, ...) — same 422 shape as
  // `ActionValidationError` above so a caller has one error contract to
  // handle, not two.
  if (error instanceof FlowAuthoringException) {
    return new ORPCError("invalidRequestData", {
      message: error.message,
      status: 422,
      data: error.errors,
    })
  }

  // oRPC's own input-schema parsing throws a raw ORPCError("BAD_REQUEST",
  // { cause: ValidationError }) before the handler runs, which would
  // otherwise bypass this mapper entirely and surface as a 400. Remap it to
  // 422 so every validation failure — schema-level or business-level — uses
  // the same status.
  if (
    error instanceof ORPCError &&
    error.code === "BAD_REQUEST" &&
    error.cause instanceof ValidationError
  ) {
    return new ORPCError("invalidRequestData", {
      message: error.message,
      status: 422,
      data: error.data,
    })
  }

  // Safety net for a raw `ZodError` a handler lets escape directly (e.g.
  // `someSchema.parse(...)` outside oRPC's own input validation) — same 422
  // shape as the mapped cases above, instead of falling through to a 500.
  if (error instanceof z.ZodError) {
    return new ORPCError("invalidRequestData", {
      message: error.message,
      status: 422,
      data: error.issues,
    })
  }

  return
}

const SERVER_ERROR_STATUS_THRESHOLD = 500

/**
 * `onError` interceptor shared by all three auth stacks below. A known error
 * is remapped to its client-facing `ORPCError`; anything else is left alone
 * (not logged here) so it falls through to the route handler's
 * `logUnexpectedOrpcErrorCallback` interceptor, which is the single place
 * unknown errors get logged at error level. A mapped 4xx is warn-logged here;
 * a mapped 5xx is left for that same route-level callback to error-log once,
 * instead of being warn-logged here too.
 */
export function mapKnownOrpcErrors(error: unknown) {
  const mapped = toKnownOrpcError(error)
  if (mapped) {
    if (mapped.status < SERVER_ERROR_STATUS_THRESHOLD) {
      // Expected client-facing 4xx — keep it out of error-level alerting.
      logger.warn({ err: error }, "oRPC handler rejected request")
    }
    throw mapped
  }
}

const withErrorMapping = base.use(onError(mapKnownOrpcErrors))

export const authorizedAPI = withErrorMapping.use(authMiddleware)

const publicAPI = withErrorMapping.errors(commonApiErrors)

/**
 * Enforces the resource-area axis on top of `workspaceTokenAuthMidddleware`.
 * `apiToken.scopes === null` means unrestricted ("All scopes") — every
 * existing and system-default token — so it always passes. A non-null array
 * is an explicit allow-list denied for anything outside it, including a
 * scope that ships after the token was created (least privilege; see the
 * WorkspaceApiToken.scopes doc).
 *
 * `scope` accepts an array for a route that legitimately spans more than
 * one resource area (e.g. the unified connections API, which covers both
 * `channels`- and `integrations`-kind connections) — the check is OR'd, a
 * token needs only one of the listed scopes, never all of them.
 */
const requireTokenScope = (
  scope: WorkspaceApiTokenScope | WorkspaceApiTokenScope[],
) =>
  base.middleware(async ({ context, next }) => {
    // apiToken is always set here in practice — this middleware is only ever
    // chained after workspaceTokenAuthMidddleware via
    // workspaceTokenAuthAPIForScope below — but the base context type marks
    // it optional (shared with authorizedAPI, which never sets it).
    const required = Array.isArray(scope) ? scope : [scope]
    if (!tokenHasAnyScope(context.apiToken?.scopes, required)) {
      throw new ORPCError("FORBIDDEN", {
        message: `Token is not authorized for the '${required.join("' or '")}' scope`,
      })
    }
    return await next()
  })

/**
 * All-of companion to `requireTokenScope` for a route whose answer spans two
 * resource areas (lead answers are ads data AND contact personal data). Chain
 * it through the `alsoRequire` option of `workspaceTokenAuthAPIForScope`, which
 * runs it before idempotency replay (a cached answer must never skip a scope
 * check). `x-mcp.scope` keeps the route's primary scope only, because MCP
 * renders an array as "or".
 */
const requireAllTokenScopes = (scopes: WorkspaceApiTokenScope[]) =>
  base.middleware(async ({ context, next }) => {
    const missing = scopes.find(
      (scope) => !tokenHasAnyScope(context.apiToken?.scopes, [scope]),
    )
    if (missing) {
      throw new ORPCError("FORBIDDEN", {
        message: `Token is not authorized for the '${missing}' scope`,
      })
    }
    return await next()
  })

/**
 * Every workspace-token endpoint must declare its resource scope — there is
 * no default. `oo.spec` proxies `requireTokenScope(scope)` so the OpenAPI
 * generator's `applyCustomOpenAPIOperation` (which walks
 * `contract["~orpc"].middlewares`) stamps `x-mcp.scope` on every operation
 * that chains through this middleware — one edit here instead of touching
 * every one of the ~70 scoped route files. By the time this extender runs,
 * `current` already reflects the route's own `.route({ spec: mcpSpec(...) })`
 * (applied earlier, during operation generation), so spreading
 * `current["x-mcp"]` before writing `scope` keeps a route's declared
 * `visibility` while `scope` always comes from this middleware — a route
 * can never spoof its own scope.
 */
export const workspaceTokenAuthAPIForScope = (
  scope: WorkspaceApiTokenScope | WorkspaceApiTokenScope[],
  alsoRequire: WorkspaceApiTokenScope[] = [],
) =>
  publicAPI
    .use(workspaceTokenAuthMidddleware)
    .use(
      oo.spec(requireTokenScope(scope), (current): OperationObjectWithMcp => {
        const existing = (current as OperationObjectWithMcp)["x-mcp"]
        return {
          ...current,
          "x-mcp": { ...existing, scope },
        }
      }),
    )
    .use(requireAllTokenScopes(alsoRequire))
    .use(apiIdempotencyMiddleware)

/**
 * Account-level operations (`/v1/workspaces`): an account API token acting as
 * its user. Like `workspaceTokenAuthAPIForScope`, every route declares what it
 * needs; the grant is explicit and never implied by another scope.
 */
const requireAccountScope = (scope: AccountApiTokenScope) =>
  base.middleware(async ({ context, next }) => {
    assertAccountScope(context.accountToken, scope)
    return await next()
  })

export const accountTokenAPIForScope = (scope: AccountApiTokenScope) =>
  publicAPI
    .use(accountTokenAuthMiddleware)
    .use(requireAccountScope(scope))
    .use(apiIdempotencyMiddleware)

export const channelApiTokenAPI = publicAPI
  .use(channelApiTokenAuthMidddleware)
  .use(apiIdempotencyMiddleware)

/**
 * User-level `/v1/me/*` operations for the native mobile app: a mobile access
 * JWT (audience `<builder>/api`) acting as the signed-in user, no workspace.
 * Refuses a user who still has a provisioned temporary password.
 */
export const mobileUserAPI = publicAPI
  .use(mobileUserAuthMiddleware)
  .use(apiIdempotencyMiddleware)

/** Same, but still callable while `mustChangePassword` is set: identity read and password change. */
export const mobileUserPasswordChangeAPI = publicAPI.use(
  mobileUserPasswordChangeAuthMiddleware,
)
