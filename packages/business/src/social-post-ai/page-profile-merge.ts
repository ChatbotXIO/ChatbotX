import type {
  PageProfileData,
  PageProfileField,
} from "@chatbotx.io/database/partials"

const EMPTY_FIELD: PageProfileField = {
  editedByUser: false,
  sources: [],
  value: "",
}

/** What a page with nothing to build from holds. */
export const EMPTY_PAGE_PROFILE_DATA: PageProfileData = {
  commonQuestions: { sources: [], value: [] },
  contact: EMPTY_FIELD,
  language: null,
  languages: [],
  sells: EMPTY_FIELD,
  voice: EMPTY_FIELD,
}

/** A field the seller edited is theirs and is never replaced by a rebuild. */
const keepEdited = (
  current: PageProfileField | undefined,
  built: PageProfileField,
): PageProfileField => (current?.editedByUser ? current : built)

/** A rebuild's result laid over the stored profile: edited fields stay, the rest is replaced. */
export const mergePageProfile = (
  current: PageProfileData | null,
  built: PageProfileData,
): PageProfileData =>
  current
    ? {
        ...built,
        contact: keepEdited(current.contact, built.contact),
        sells: keepEdited(current.sells, built.sells),
        voice: keepEdited(current.voice, built.voice),
      }
    : built
