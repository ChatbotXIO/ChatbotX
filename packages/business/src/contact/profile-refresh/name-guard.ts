import { type SQL, sql } from "@chatbotx.io/database/client"
import { contactModel } from "@chatbotx.io/database/schema"
import type { ContactModel } from "@chatbotx.io/database/types"
import { PROFILE_NAME_BLANK_CHARACTERS } from "./rules"

/** The name parts a channel reports for a contact. */
export type ChannelNames = Partial<
  Pick<ContactModel, "firstName" | "lastName" | "displayName">
>

/**
 * Which stored names a channel's names may replace:
 * - `guessedOnly`: only first and last names that are still a split of the
 *   stored full name made by a guess (they join back into it) while the channel
 *   gives other parts. Nothing else is touched.
 * - `notEdited`: any name no member has edited (see `namesNotEditedSql`).
 */
export type NameGuardMode = "guessedOnly" | "notEdited"

/**
 * First and last name are one pair from one source: a channel that gives either
 * gives both (the missing one as empty). One that gives neither leaves the
 * stored parts alone.
 */
const givesNameParts = (names: ChannelNames): boolean =>
  names.firstName != null || names.lastName != null

type StoredNameParts = Pick<ContactModel, "firstName" | "lastName">

const text = (value: string | null | undefined): SQL =>
  sql`${value ?? null}::text`

/** First and last name joined the way the Contact trigger joins them; null when both are empty. */
const joinNameParts = ({
  firstName,
  lastName,
}: StoredNameParts): string | null => {
  if (firstName === null || firstName === undefined) {
    return lastName ?? null
  }
  return lastName === null || lastName === undefined
    ? firstName
    : `${firstName} ${lastName}`
}

const storedPartsSql = (): SQL => sql`(CASE
  WHEN ${contactModel.firstName} IS NULL THEN ${contactModel.lastName}
  WHEN ${contactModel.lastName} IS NULL THEN ${contactModel.firstName}
  ELSE ${contactModel.firstName} || ' ' || ${contactModel.lastName}
END)`

/**
 * No name at all: the full name every reader shows (`displayName`, else first +
 * last) is blank in JavaScript's sense. The SQL twin of `hasEmptyProfileName`.
 */
export const nameEmptySql = (): SQL =>
  sql`btrim(coalesce(${contactModel.fullName}, ''), ${PROFILE_NAME_BLANK_CHARACTERS}) = ''`

const partsEqualSql = (names: ChannelNames): SQL => sql`(
  ${contactModel.firstName} IS NOT DISTINCT FROM ${text(names.firstName)}
  AND ${contactModel.lastName} IS NOT DISTINCT FROM ${text(names.lastName)}
)`

/**
 * The names write guard, decided inside the UPDATE so a member's edit made
 * while the channel lookup was in flight always wins. The names count as not
 * edited by a member when no name exists yet, or when
 * - the stored full name is empty or the channel's, AND
 * - the stored first and last name equal the channel's, or join into the
 *   channel's full name (a guessed split of it).
 * A member editing a part drops the full name (Contact trigger) and a member
 * typing a full name differs from the channel's, so each fails this test.
 */
export const namesNotEditedSql = (
  names: ChannelNames,
  mode: NameGuardMode,
): SQL => {
  const displayName = text(names.displayName)
  const hasParts = givesNameParts(names)
  if (mode === "guessedOnly") {
    // Without channel parts there is nothing to correct them with.
    if (!hasParts) {
      return sql`false`
    }
    return sql`(
      ${contactModel.displayName} = ${displayName}
      AND ${storedPartsSql()} = ${contactModel.displayName}
      AND NOT ${partsEqualSql(names)}
    )`
  }
  const partsEqual = hasParts ? sql`${partsEqualSql(names)} OR ` : sql``
  return sql`(
    ${nameEmptySql()}
    OR (
      (${contactModel.displayName} IS NULL OR ${contactModel.displayName} = ${displayName})
      AND (${partsEqual}${storedPartsSql()} = ${displayName})
    )
  )`
}

/**
 * `column = value` for each name the channel gave; with a `guard`, `column =
 * CASE WHEN guard THEN value ELSE column END` (the `notEdited` write, where
 * other columns may land while the names stay).
 */
export const guardedNameAssignments = (
  names: ChannelNames,
  guard?: SQL,
): Partial<Record<keyof ChannelNames, SQL>> => {
  const assign = (column: SQL, value: string | null | undefined) =>
    guard
      ? sql`CASE WHEN ${guard} THEN ${text(value)} ELSE ${column} END`
      : text(value)
  return {
    ...(givesNameParts(names) && {
      firstName: assign(sql`${contactModel.firstName}`, names.firstName),
      lastName: assign(sql`${contactModel.lastName}`, names.lastName),
    }),
    ...(names.displayName !== undefined && {
      displayName: assign(sql`${contactModel.displayName}`, names.displayName),
    }),
  }
}

/**
 * Whether the stored first and last name still look like a guessed split of the
 * stored full name that the channel's parts would correct: the JavaScript twin
 * of the `guessedOnly` guard, a cheap check before any write. Generic: no
 * channel-specific splitting rule.
 */
export const hasGuessedNames = (
  contact: Pick<ContactModel, "firstName" | "lastName" | "displayName">,
  names: ChannelNames,
): boolean =>
  givesNameParts(names) &&
  contact.displayName !== null &&
  contact.displayName === names.displayName &&
  joinNameParts(contact) === contact.displayName &&
  !(
    (contact.firstName ?? null) === (names.firstName ?? null) &&
    (contact.lastName ?? null) === (names.lastName ?? null)
  )
