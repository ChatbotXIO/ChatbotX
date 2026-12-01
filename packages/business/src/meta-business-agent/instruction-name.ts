/** Meta's limit for a skill title, which must match `^[a-z0-9]+(-[a-z0-9]+)*$`. */
export const INSTRUCTION_NAME_MAX_LENGTH = 64
const EMPTY_NAME_FALLBACK = "instruction"

const COMBINING_MARKS = /[̀-ͯ]/g
const NON_SLUG_RUN = /[^a-z0-9]+/g
const EDGE_DASHES = /^-+|-+$/g
const COLLISION_SUFFIX = /^(.+)-(\d+)$/

const slugify = (value: string): string =>
  value
    .normalize("NFD")
    .replace(COMBINING_MARKS, "")
    .replaceAll("đ", "d")
    .replaceAll("Đ", "d")
    .toLowerCase()
    .replace(NON_SLUG_RUN, "-")
    .replace(EDGE_DASHES, "")

/** Cuts to `maxLength` without leaving a trailing dash. */
const truncate = (slug: string, maxLength: number): string =>
  slug.slice(0, maxLength).replace(EDGE_DASHES, "")

const baseSlug = (name: string): string =>
  truncate(slugify(name), INSTRUCTION_NAME_MAX_LENGTH) || EMPTY_NAME_FALLBACK

/**
 * Turns a readable name into Meta's slug: no accents (đ becomes d), lowercase,
 * runs of other characters become one dash, at most 64 characters, `instruction`
 * when nothing is left. A slug already used on the number gets `-2`, `-3`...
 * within the same limit. Pass every OTHER instruction's name in `takenNames`
 * (an update excludes the instruction being renamed).
 */
export const normalizeInstructionName = (
  name: string,
  takenNames: readonly string[],
): string => {
  const base = baseSlug(name)
  const taken = new Set(takenNames)
  let candidate = base
  for (let suffix = 2; taken.has(candidate); suffix += 1) {
    const ending = `-${suffix}`
    candidate = `${truncate(base, INSTRUCTION_NAME_MAX_LENGTH - ending.length)}${ending}`
  }
  return candidate
}

/**
 * Whether `candidate` is what `normalizeInstructionName` makes of `name` on this
 * number: the base slug itself or the base with a `-N` collision suffix (cut to
 * fit like the suffixed form is). Used to recognise an instruction a lost
 * create already applied, whichever free name it landed on.
 */
export const isInstructionNameVariant = (
  candidate: string,
  name: string,
): boolean => {
  const base = baseSlug(name)
  if (candidate === base) {
    return true
  }
  const suffixed = COLLISION_SUFFIX.exec(candidate)
  if (!suffixed) {
    return false
  }
  const ending = `-${suffixed[2]}`
  return (
    suffixed[1] === truncate(base, INSTRUCTION_NAME_MAX_LENGTH - ending.length)
  )
}
