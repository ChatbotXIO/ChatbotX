/**
 * Columns of the `integration*` tables that hold credentials. `service` is the
 * SMS relation that carries the encrypted Twilio Auth Token.
 */
const SECRET_INTEGRATION_KEYS: ReadonlySet<string> = new Set([
  "auth",
  "capiAccessToken",
  "inboundToken",
  "service",
])

const withoutSecrets = (relation: object) =>
  Object.fromEntries(
    Object.entries(relation).filter(
      ([key]) => !SECRET_INTEGRATION_KEYS.has(key),
    ),
  )

/**
 * Strips the credentials from every eager-loaded `integration*` relation of
 * each inbox, so a row can be handed to a client component or an API response.
 * It covers all channels by key prefix: a new channel relation is protected
 * without another edit here. The static type is kept as-is; the runtime value
 * never has the secret columns.
 */
export const projectIntegrationSecrets = <T extends object>(rows: T[]): T[] =>
  rows.map(
    (row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) =>
          key.startsWith("integration") && value && typeof value === "object"
            ? [key, withoutSecrets(value)]
            : [key, value],
        ),
      ) as T,
  )
