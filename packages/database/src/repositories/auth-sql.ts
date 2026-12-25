import { type SQL, sql } from "../client"

/** The app (`auth.clientId`) a Messenger or Instagram auth column was made with. */
export const authClientIdSql = (authColumn: unknown): SQL =>
  sql`(${authColumn} ->> 'clientId')`
