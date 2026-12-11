import {
  type WorkspaceOccasionValues,
  workspaceOccasionRepository,
} from "@chatbotx.io/database/repositories"
import type { WorkspaceOccasionModel } from "@chatbotx.io/database/types"
import {
  isCalendarDay,
  MAX_OWN_DATES,
  type OwnDate,
} from "@chatbotx.io/utils/post-occasions"
import {
  ChatbotXException,
  notFoundException,
  validationException,
} from "../errors"

export const OWN_DATES_LIMIT_CODE = "ownDatesLimitReached"

/** A leap year, so a yearly 29 February is accepted. */
const LEAP_YEAR = 2028

const toOwnDate = (row: WorkspaceOccasionModel): OwnDate => ({
  day: row.day,
  id: row.id,
  month: row.month,
  name: row.name,
  repeatsYearly: row.repeatsYearly,
  year: row.year,
})

/** Rejects a date the calendar does not have (31 April, 30 February). */
const checkedValues = (input: WorkspaceOccasionValues) => {
  const name = input.name.trim()
  if (name.length === 0) {
    throw validationException("name", "Give the date a name.")
  }
  const year = input.repeatsYearly ? null : input.year
  if (!(input.repeatsYearly || year)) {
    throw validationException(
      "year",
      "A date that does not repeat needs the year it falls in.",
    )
  }
  if (!isCalendarDay(year ?? LEAP_YEAR, input.month, input.day)) {
    throw validationException(
      "day",
      "That day does not exist in this month. Pick another day.",
    )
  }
  return { ...input, name, year }
}

class WorkspaceOccasionService {
  /** The workspace's own dates in calendar order; never another workspace's. */
  async list(workspaceId: string): Promise<OwnDate[]> {
    return (await workspaceOccasionRepository.list(workspaceId)).map(toOwnDate)
  }

  /** Adds a date; 409 `ownDatesLimitReached` at `MAX_OWN_DATES`. */
  async create(props: {
    values: WorkspaceOccasionValues
    workspaceId: string
  }): Promise<OwnDate> {
    const row = await workspaceOccasionRepository.createWithinLimit({
      max: MAX_OWN_DATES,
      values: checkedValues(props.values),
      workspaceId: props.workspaceId,
    })
    if (!row) {
      throw new ChatbotXException(
        `A workspace keeps at most ${MAX_OWN_DATES} own dates. Delete one first.`,
        OWN_DATES_LIMIT_CODE,
        409,
      )
    }
    return toOwnDate(row)
  }

  async update(props: {
    id: string
    values: WorkspaceOccasionValues
    workspaceId: string
  }): Promise<OwnDate> {
    const row = await workspaceOccasionRepository.update({
      id: props.id,
      values: checkedValues(props.values),
      workspaceId: props.workspaceId,
    })
    if (!row) {
      throw notFoundException("Own date not found.")
    }
    return toOwnDate(row)
  }

  /** Deleting a date that is already gone is not an error. */
  async delete(props: { id: string; workspaceId: string }): Promise<void> {
    await workspaceOccasionRepository.delete(props)
  }
}

export const workspaceOccasionService = new WorkspaceOccasionService()
