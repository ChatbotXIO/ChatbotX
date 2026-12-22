import { type AnyColumn, and, type SQL, sql } from "drizzle-orm"

/**
 * The SQL expressions of contact keyword search. The schema indexes them
 * (`Contact_name_phone_trgm_idx`) and the keyword query repeats them verbatim, so
 * PostgreSQL can answer the `LIKE` from the index. Keep this module free of
 * schema imports: the schema imports it.
 *
 * Changing either expression, or the function behind the fold, changes what the
 * index stores: the index has to be rebuilt in the same migration.
 */

/**
 * Immutable wrapper over `unaccent` + `lower`, created by the migration that
 * adds the index. `unaccent` itself is only STABLE, so it cannot be indexed
 * directly. The wrapper pins the dictionary, which is what makes the IMMUTABLE
 * promise true.
 */
export const CONTACT_SEARCH_FOLD_FUNCTION = "contact_search_fold"

/** Lowercased, accent-free form of a name; `Nguyễn` -> `nguyen`. */
export const contactSearchFold = (value: AnyColumn | SQL): SQL =>
  sql`${sql.raw(CONTACT_SEARCH_FOLD_FUNCTION)}(${value})`

/** A stored phone number reduced to its ASCII digits. */
export const contactSearchPhoneDigits = (phoneNumber: AnyColumn): SQL =>
  sql`regexp_replace(${phoneNumber}, '[^0-9]', '', 'g')`

/**
 * `%<keyword>%` for a `LIKE` against `contactSearchFold(column)`. The keyword is
 * folded and escaped in SQL, in that order: the fold maps full-width `％ ＿ ＼`
 * to ASCII `% _ \`, so escaping before folding would let them act as wildcards.
 */
export const contactSearchFoldedContains = (keyword: string): SQL =>
  sql`'%' || replace(replace(replace(${contactSearchFold(sql`${keyword}`)}, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%'`

const WHITESPACE_PATTERN = /\s+/
const COMBINING_MARKS = /\p{M}/gu
// Each word adds two LIKE checks; cap them so a pasted sentence can't build a
// huge predicate.
const MAX_KEYWORD_WORDS = 6

/**
 * A typed keyword as every contact search reads it: full-width digits and
 * letters become ASCII (NFKC), surrounding spaces go. The shared helpers apply
 * it themselves, so no caller can forget it.
 */
export const normalizeContactSearchKeyword = (keyword: string): string =>
  keyword.normalize("NFKC").trim()

/**
 * The distinct words of a name keyword, lowercased, at most six. A word that is
 * empty once its combining marks are gone (a stray accent) is dropped: it folds
 * to the empty string and would match every named contact.
 */
export const contactSearchWords = (keyword: string): string[] => {
  const words = normalizeContactSearchKeyword(keyword)
    .toLowerCase()
    .split(WHITESPACE_PATTERN)
    .filter(
      (word) => word.normalize("NFKC").replace(COMBINING_MARKS, "") !== "",
    )
  return [...new Set(words)].slice(0, MAX_KEYWORD_WORDS)
}

/**
 * Every word matches the first name, the last name or the full name as the
 * channel gave it (any order, accent- and case-insensitive). No word left (an
 * empty keyword, or only stray accents) matches nothing, never everything.
 */
export const contactNamesMatch = (
  firstName: AnyColumn,
  lastName: AnyColumn,
  displayName: AnyColumn,
  words: string[],
): SQL => {
  if (words.length === 0) {
    return sql`FALSE`
  }
  const wordMatches = words.map((word) => {
    const pattern = contactSearchFoldedContains(word)
    return sql`(${contactSearchFold(firstName)} LIKE ${pattern} OR ${contactSearchFold(lastName)} LIKE ${pattern} OR ${contactSearchFold(displayName)} LIKE ${pattern})`
  })
  return and(...wordMatches) ?? sql`FALSE`
}

/** The phone's digits contain the needle (see `phoneSearchNeedle`). */
export const contactPhoneMatches = (
  phoneNumber: AnyColumn,
  needle: string,
): SQL => sql`${contactSearchPhoneDigits(phoneNumber)} LIKE ${`%${needle}%`}`
