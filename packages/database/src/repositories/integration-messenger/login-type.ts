import type { AnyPgColumn } from "drizzle-orm/pg-core"
import { type SQL, sql } from "../../client"
import { messengerLoginTypes } from "../../partials"

/** `auth.metadata.loginType` of a Messenger auth column; a row that predates the field is `facebookLogin`. */
export const messengerLoginTypeSql = (authColumn: AnyPgColumn): SQL =>
  sql`coalesce(${authColumn} -> 'metadata' ->> 'loginType', ${messengerLoginTypes.enum.facebookLogin})`

/** `WHERE` fragment: the Messenger auth column belongs to a Page connected with a System User token. */
export const isSystemUserLoginSql = (authColumn: AnyPgColumn): SQL =>
  sql`${messengerLoginTypeSql(authColumn)} = ${messengerLoginTypes.enum.systemUser}`

/** `WHERE` fragment: the Messenger auth column does not belong to a System User Page. */
export const isNotSystemUserLoginSql = (authColumn: AnyPgColumn): SQL =>
  sql`${messengerLoginTypeSql(authColumn)} <> ${messengerLoginTypes.enum.systemUser}`
