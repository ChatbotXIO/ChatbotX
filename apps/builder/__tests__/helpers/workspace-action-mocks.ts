import { vi } from "vitest"

/**
 * The constant module mocks every workspace-scoped server-action suite needs to
 * get past the action client's auth bootstrap (tenant, audit, rate limit,
 * headers, logger, translations, access denial). Use each from a `vi.mock`
 * factory, e.g. `vi.mock("@/lib/log", async () => (await import("./helpers/workspace-action-mocks")).logMock())`,
 * so the hoisting rules hold. Mocks a suite asserts on stay in that suite.
 */
export const requestTenantMock = () => ({
  resolveRequestTenantId: async () => "root-tenant",
  canOpenWorkspaceOnHost: () => true,
  filterWorkspacesForHost: <T>(items: T[]) => items,
})

export const auditMock = () => ({
  getAuditActor: () => undefined,
  withAuditContext: (_actor: unknown, fn: () => unknown) => fn(),
})

export const guestRateLimitMock = () => ({
  getGuestClientIp: () => "203.0.113.9",
})

export const nextHeadersMock = () => ({
  headers: async () =>
    new Headers({ "user-agent": "vitest", "x-forwarded-for": "203.0.113.9" }),
})

export const logMock = () => ({
  logger: { error: vi.fn(), warn: vi.fn() },
})

export const nextIntlServerMock = () => ({
  getTranslations: async () => (key: string) => key,
})

/** `checkWorkspaceOwnerAccess` is the suite's own mock; the denial exception just carries its reason. */
export const authorizeWorkspaceAccessMock = (
  checkWorkspaceOwnerAccess: () => unknown,
) => ({
  checkWorkspaceOwnerAccess,
  workspaceAccessDenialException: (reason: string) => new Error(reason),
})
