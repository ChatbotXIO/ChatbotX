import {
  type DatabaseClient,
  isUniqueViolationError,
} from "@chatbotx.io/database/client"
import type {
  ExternalAgentConnectorErrorCode,
  ExternalAgentConnectorStatus,
  ExternalAgentDataScope,
  ExternalAgentProvider,
} from "@chatbotx.io/database/partials"
import { externalAgentConnectorRepository } from "@chatbotx.io/database/repositories"
import type { ExternalAgentConnectorModel } from "@chatbotx.io/database/types"
import {
  generateExternalAgentToken,
  hashToken,
} from "../workspace-api-token/credentials"
import {
  externalAgentConnectorConflictException,
  externalAgentConnectorExistsException,
  externalAgentConnectorInvalidTransitionException,
} from "./errors"

/** A `pending` connector untouched this long was abandoned mid-connect (a crash). */
export const STALE_CONNECTOR_MS = 15 * 60 * 1000

/**
 * Status changes a connector may make. `revoking` only ends by deletion
 * (`finishRevoke`), so a connect or a stale caller can never revive it. An
 * `active` connector may fail: its smoke test runs once the token authenticates.
 */
const ALLOWED_EXTERNAL_AGENT_CONNECTOR_TRANSITIONS: Record<
  ExternalAgentConnectorStatus,
  readonly ExternalAgentConnectorStatus[]
> = {
  pending: ["pending", "active", "failed", "revoking"],
  active: ["active", "failed", "pending", "revoking"],
  failed: ["pending", "revoking"],
  revoking: ["revoking"],
}

/** A connector a new attempt may start from; a `revoking` one must be finished first. */
export type RotatableExternalAgentConnector = ExternalAgentConnectorModel & {
  status: Exclude<ExternalAgentConnectorStatus, "revoking">
}

/** The inbox a connector belongs to, for one provider. */
export type ExternalAgentConnectorTarget = {
  workspaceId: string
  inboxId: string
  provider: ExternalAgentProvider
}

export type IssueExternalAgentConnectorInput = ExternalAgentConnectorTarget & {
  dataScopes: ExternalAgentDataScope[]
}

/** The connector row plus its plaintext token, which exists only in this result. */
export type IssuedExternalAgentConnector = {
  connector: ExternalAgentConnectorModel
  token: string
}

/**
 * The provider-agnostic credential state machine of an issued external-agent
 * token. Every transition is a compare-and-set on the row version the caller
 * read (`status` + `attemptRevision`); the loser gets
 * `externalAgentConnectorConflictException`, never a silent no-op. The
 * provider-side steps (create the remote connector, tools, smoke test) belong
 * to the provider's own service, which drives these transitions.
 */
class ExternalAgentConnectorService {
  /** Inserts a `pending` connector with a freshly minted token. */
  async issue(
    input: IssueExternalAgentConnectorInput,
  ): Promise<IssuedExternalAgentConnector> {
    const credentials = await generateExternalAgentToken()
    try {
      const connector = await externalAgentConnectorRepository.insertPending({
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
        provider: input.provider,
        dataScopes: input.dataScopes,
        tokenHash: credentials.tokenHash,
        tokenPrefix: credentials.tokenPrefix,
      })
      return { connector, token: credentials.token }
    } catch (error) {
      if (isUniqueViolationError(error)) {
        throw externalAgentConnectorExistsException()
      }
      throw error
    }
  }

  /**
   * Starts a new attempt from `active`, `failed` or `pending`: `pending` with
   * `attemptRevision + 1` and a new token, so the previous token stops working
   * at once. A `revoking` connector is refused.
   */
  async rotate(
    connector: RotatableExternalAgentConnector,
  ): Promise<IssuedExternalAgentConnector> {
    const credentials = await generateExternalAgentToken()
    const updated = await this.transition(connector, {
      status: "pending",
      attemptRevision: connector.attemptRevision + 1,
      tokenHash: credentials.tokenHash,
      tokenPrefix: credentials.tokenPrefix,
      lastErrorCode: null,
    })
    return { connector: updated, token: credentials.token }
  }

  /** Saves the provider-side connector id while the attempt stays `pending`. */
  async recordExternalConnectorId(
    connector: ExternalAgentConnectorModel,
    externalConnectorId: string,
  ): Promise<ExternalAgentConnectorModel> {
    if (connector.status !== "pending") {
      throw externalAgentConnectorInvalidTransitionException(
        connector.status,
        "pending",
      )
    }
    return await this.transition(connector, {
      status: "pending",
      externalConnectorId,
    })
  }

  /**
   * `pending` → `active`: the token starts authenticating. Not yet verified:
   * `lastVerifiedAt` is set by `markVerified` once the smoke test passed.
   */
  async markActive(
    connector: ExternalAgentConnectorModel,
    now: Date = new Date(),
  ): Promise<ExternalAgentConnectorModel> {
    return await this.transition(connector, {
      status: "active",
      connectedAt: now,
      lastErrorCode: null,
    })
  }

  /** An `active` connector whose smoke test passed (or that was re-checked against the provider and found intact). */
  async markVerified(
    connector: ExternalAgentConnectorModel,
    now: Date = new Date(),
  ): Promise<ExternalAgentConnectorModel> {
    return await this.transition(connector, {
      status: connector.status,
      lastVerifiedAt: now,
    })
  }

  /** The attempt ended in an error: the token stays inert until a new attempt. */
  async markFailed(
    connector: ExternalAgentConnectorModel,
    errorCode: ExternalAgentConnectorErrorCode,
    now: Date = new Date(),
  ): Promise<ExternalAgentConnectorModel> {
    return await this.transition(connector, {
      status: "failed",
      lastFailedAt: now,
      lastErrorCode: errorCode,
    })
  }

  /**
   * → `revoking`. The token dies immediately: authentication only accepts
   * `active`, and nothing caches a positive lookup.
   */
  async beginRevoke(
    connector: ExternalAgentConnectorModel,
  ): Promise<ExternalAgentConnectorModel> {
    return await this.transition(connector, { status: "revoking" })
  }

  /** Deletes the row once the provider side is gone, only at the version read. */
  async finishRevoke(connector: ExternalAgentConnectorModel): Promise<void> {
    const deleted =
      await externalAgentConnectorRepository.deleteAtVersion(connector)
    if (!deleted) {
      throw externalAgentConnectorConflictException()
    }
  }

  /**
   * The inbox's channel was disconnected: its tokens die with it, in the
   * caller's transaction. The provider-side connector cannot be reached any
   * more (its channel credentials are gone), and with no row left nothing can
   * authenticate against it.
   */
  async deleteByInbox(inboxId: string, tx: DatabaseClient): Promise<void> {
    await externalAgentConnectorRepository.deleteByInbox(inboxId, tx)
  }

  /**
   * The connector a presented token belongs to, `null` unless it is `active`.
   * A direct indexed lookup on every request: a revoke is effective at once
   * because there is no positive cache to outlive it.
   */
  async findActiveByToken(
    token: string,
  ): Promise<ExternalAgentConnectorModel | null> {
    return await externalAgentConnectorRepository.findActiveByTokenHash(
      await hashToken(token),
    )
  }

  async getByInbox(
    target: ExternalAgentConnectorTarget,
  ): Promise<ExternalAgentConnectorModel | null> {
    return await externalAgentConnectorRepository.findByInbox(target)
  }

  async getById(id: string): Promise<ExternalAgentConnectorModel | null> {
    return await externalAgentConnectorRepository.findById(id)
  }

  /** Whether a `pending` connector was abandoned mid-connect (needs cleanup/retry). */
  isStalePending(
    connector: ExternalAgentConnectorModel,
    now: Date = new Date(),
  ): boolean {
    return (
      connector.status === "pending" &&
      this.isIdlePastStaleWindow(connector, now)
    )
  }

  /**
   * Whether a connector is stuck where only the cleanup job moves it on: an
   * abandoned `pending` one, or a `revoking` one whose job ran out of attempts
   * (the window outlasts the job's backoff, so a live job is never doubled).
   */
  isCleanupOverdue(
    connector: ExternalAgentConnectorModel,
    now: Date = new Date(),
  ): boolean {
    return (
      (connector.status === "pending" || connector.status === "revoking") &&
      this.isIdlePastStaleWindow(connector, now)
    )
  }

  private isIdlePastStaleWindow(
    connector: ExternalAgentConnectorModel,
    now: Date,
  ): boolean {
    return now.getTime() - connector.updatedAt.getTime() > STALE_CONNECTOR_MS
  }

  private async transition(
    from: ExternalAgentConnectorModel,
    patch: Parameters<
      typeof externalAgentConnectorRepository.transition
    >[0]["patch"],
  ): Promise<ExternalAgentConnectorModel> {
    if (
      !ALLOWED_EXTERNAL_AGENT_CONNECTOR_TRANSITIONS[from.status].includes(
        patch.status,
      )
    ) {
      throw externalAgentConnectorInvalidTransitionException(
        from.status,
        patch.status,
      )
    }
    const updated = await externalAgentConnectorRepository.transition({
      from,
      patch,
    })
    if (!updated) {
      throw externalAgentConnectorConflictException()
    }
    return updated
  }
}

export const externalAgentConnectorService = new ExternalAgentConnectorService()
