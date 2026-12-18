type IntegrationSmsRelation = { auth?: unknown; service?: unknown }

/**
 * Strips the SMS credentials from each row's eager-loaded `integrationSms`
 * (its `auth` pointer and the whole `service` relation, which carries the
 * encrypted Twilio Auth Token) before the row can reach a client, cache or
 * log. Rows loaded without the relation pass through unchanged. The static
 * type is kept as-is (the fields are optional on the model types); the
 * runtime value never has them.
 */
export const projectIntegrationSms = <T extends object>(rows: T[]): T[] =>
  rows.map((row) => {
    const relation = (row as { integrationSms?: IntegrationSmsRelation | null })
      .integrationSms
    if (!relation) {
      return row
    }
    const { auth: _auth, service: _service, ...safe } = relation
    return { ...row, integrationSms: safe }
  })
