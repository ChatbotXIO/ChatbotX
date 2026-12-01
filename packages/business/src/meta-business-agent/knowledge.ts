import { notFoundException } from "../errors"
import { logger } from "../logger"
import {
  isMetaBusinessAgentFailure,
  isMetaBusinessAgentFailureCode,
  metaBusinessAgentBusinessInfoResetException,
  metaBusinessAgentOutcomeUnknownException,
  metaBusinessAgentUnavailableException,
} from "./errors"
import {
  isInstructionNameVariant,
  normalizeInstructionName,
} from "./instruction-name"
import {
  callMeta,
  invalidateOverview,
  META_BUSINESS_AGENT_LOCKS,
  type MetaBusinessAgentRequest,
  requireTarget,
  runLockedWrite,
} from "./runtime"
import {
  type BusinessInfo,
  type BusinessInfoPatch,
  clearsContactField,
  type Faq,
  type FaqInput,
  type FaqPatch,
  type Instruction,
  type InstructionInput,
  type InstructionPatch,
  toBusinessInfo,
  toFaq,
  toInstruction,
  toMetaBusinessInfo,
  toMetaSkillInput,
} from "./schema"
import type { MetaBusinessAgentTarget } from "./target"

/**
 * A create or update whose answer never arrived (timeout, 5xx) may still have
 * been applied. It is never sent again: the list is read and the item matched
 * exactly. One match is the result; none means Meta did not apply it (the
 * caller may retry); several cannot be told apart; a list that fails too leaves
 * the outcome unknown.
 */
const reconcileUnknownOutcome = async <TItem>(
  error: unknown,
  list: () => Promise<TItem[]>,
  isMatch: (item: TItem) => boolean,
): Promise<TItem> => {
  if (!(isMetaBusinessAgentFailure(error) && error.outcomeUnknown)) {
    throw error
  }
  let items: TItem[]
  try {
    items = await list()
  } catch (listError) {
    // Neither the write's answer nor the list arrived: it may or may not have
    // been applied, and only a later create's own list check can tell.
    logger.warn(
      { err: listError },
      "Could not reconcile an unknown Meta Business Agent knowledge write",
    )
    throw metaBusinessAgentOutcomeUnknownException()
  }
  const matches = items.filter(isMatch)
  if (matches.length === 1 && matches[0]) {
    return matches[0]
  }
  throw matches.length === 0
    ? metaBusinessAgentUnavailableException()
    : metaBusinessAgentOutcomeUnknownException()
}

/**
 * The item a create already produced, found by the pre-create list: exactly one
 * match is the result, none means create. Several cannot be told apart (an
 * earlier ambiguous outcome, or genuine duplicates), so the result stays unknown
 * instead of pointing at an arbitrary one.
 */
const findExistingCreate = <TItem>(
  items: TItem[],
  isMatch: (item: TItem) => boolean,
): TItem | null => {
  const matches = items.filter(isMatch)
  if (matches.length > 1) {
    throw metaBusinessAgentOutcomeUnknownException()
  }
  return matches[0] ?? null
}

/** Sends the change once; an unknown outcome is reconciled by listing, never re-sent. */
const writeOnce = async <TItem>(
  send: () => Promise<TItem>,
  list: () => Promise<TItem[]>,
  isMatch: (item: TItem) => boolean,
): Promise<TItem> => {
  try {
    return await send()
  } catch (error) {
    return await reconcileUnknownOutcome(error, list, isMatch)
  }
}

/**
 * The items an unknown-outcome UPDATE of `targetId` may be reconciled with: the
 * target itself, or, only when the target is gone (Meta may give an edited item a
 * new id), an item that was not on the number before the write. An item that
 * already existed under another id is never the result: its content may match
 * by coincidence while the update was not applied.
 */
const updateCandidates = <TItem extends { id: string }>(
  items: TItem[],
  idsBeforeWrite: ReadonlySet<string>,
  targetId: string,
): TItem[] => {
  const isTargetPresent = items.some((item) => item.id === targetId)
  return items.filter(
    (item) =>
      item.id === targetId || !(isTargetPresent || idsBeforeWrite.has(item.id)),
  )
}

/** Deleting what is already gone is the goal reached. */
const deleteIfPresent = async (remove: () => Promise<void>): Promise<void> => {
  try {
    await remove()
  } catch (error) {
    if (!isMetaBusinessAgentFailureCode(error, "notFound")) {
      throw error
    }
  }
}

const listFaqs = async (
  target: MetaBusinessAgentTarget,
  request: MetaBusinessAgentRequest,
) => (await request.gateway.listFaqs(target)).map(toFaq)

const listInstructions = async (
  target: MetaBusinessAgentTarget,
  request: MetaBusinessAgentRequest,
) => (await request.gateway.listSkills(target)).map(toInstruction)

const findOrThrow = <TItem extends { id: string }>(
  items: TItem[],
  id: string,
): TItem => {
  const found = items.find((item) => item.id === id)
  if (!found) {
    throw notFoundException("Not found")
  }
  return found
}

const takenInstructionNames = (items: Instruction[], exceptId?: string) =>
  items.filter((item) => item.id !== exceptId).map((item) => item.name)

/** A write-back is repeated only when repeating can help: a concurrent write or an unknown outcome. */
const isWriteBackRetryable = (error: unknown): boolean =>
  isMetaBusinessAgentFailure(error) &&
  (error.outcomeUnknown || error.code === "conflict")

/**
 * Emptying a `contact_info` field needs a reset (see `clearsContactField`), which
 * leaves nothing at Meta until the write-back lands. So the body was already
 * accepted by a first PUT, and the write-back is sent as it is: never re-merged
 * against Meta's state (that state is empty once the reset ran). Any failure from
 * the reset onwards is reported as `businessInfoReset`, which the conflict retry
 * of `updateBusinessInfo` does not match.
 */
const resetAndWriteBack = async (
  target: MetaBusinessAgentTarget,
  request: MetaBusinessAgentRequest,
  body: ReturnType<typeof toMetaBusinessInfo>,
) => {
  try {
    await request.gateway.deleteBusinessInfo(target)
  } catch (error) {
    // Refused (400/409): nothing was reset, so the plain failure stands.
    if (!(isMetaBusinessAgentFailure(error) && error.outcomeUnknown)) {
      throw error
    }
  }
  try {
    try {
      return await request.gateway.putBusinessInfo(target, body)
    } catch (error) {
      if (!isWriteBackRetryable(error)) {
        throw error
      }
      return await request.gateway.putBusinessInfo(target, body)
    }
  } catch (err) {
    logger.error(
      { err, inboxId: request.inboxId },
      "Meta Business Agent business info was reset and could not be written back",
    )
    throw metaBusinessAgentBusinessInfoResetException()
  }
}

/**
 * Reads the current info, applies the patch and PUTs the merged whole (Meta keeps
 * what a PUT omits, so every field is sent). That PUT validates the content and
 * sets the top-level fields. Only when it succeeded and a contact field has to be
 * emptied does the reset follow, then the same body again.
 */
const mergeAndPutBusinessInfo = async (
  target: MetaBusinessAgentTarget,
  request: MetaBusinessAgentRequest,
  patch: BusinessInfoPatch,
): Promise<BusinessInfo> => {
  const current = toBusinessInfo(await request.gateway.getBusinessInfo(target))
  // A patch changes only the fields it names; null clears one.
  const merged: BusinessInfo = { ...current, ...patch }
  const body = toMetaBusinessInfo(merged)
  const accepted = await request.gateway.putBusinessInfo(target, body)
  return toBusinessInfo(
    clearsContactField(current, merged)
      ? await resetAndWriteBack(target, request, body)
      : accepted,
  )
}

/** One locked knowledge write; the cached overview is dropped whatever the outcome. */
const writeKnowledge = async <TResult>(
  request: MetaBusinessAgentRequest,
  write: (target: MetaBusinessAgentTarget) => Promise<TResult>,
): Promise<TResult> => {
  const target = await requireTarget(request)
  try {
    return await runLockedWrite(
      META_BUSINESS_AGENT_LOCKS.knowledge(request.inboxId),
      "write",
      () => write(target),
    )
  } finally {
    await invalidateOverview(request.inboxId)
  }
}

const updateBusinessInfo = (
  request: MetaBusinessAgentRequest,
  patch: BusinessInfoPatch,
): Promise<BusinessInfo> =>
  writeKnowledge(request, async (target) => {
    try {
      return await mergeAndPutBusinessInfo(target, request, patch)
    } catch (error) {
      if (!isMetaBusinessAgentFailureCode(error, "conflict")) {
        throw error
      }
      // Meta changed it between our read and write: re-read and re-apply the
      // original patch once; a second conflict is reported.
      return await mergeAndPutBusinessInfo(target, request, patch)
    }
  })

const getBusinessInfo = async (
  request: MetaBusinessAgentRequest,
): Promise<BusinessInfo> => {
  const target = await requireTarget(request)
  return await callMeta("read", async () =>
    toBusinessInfo(await request.gateway.getBusinessInfo(target)),
  )
}

const isSameFaq = (faq: Faq, expected: Pick<Faq, "question" | "answer">) =>
  faq.question === expected.question && faq.answer === expected.answer

const hasSameInstructionContent = (
  item: Instruction,
  expected: Pick<Instruction, "whenToUse" | "instructions">,
) =>
  item.whenToUse === expected.whenToUse &&
  item.instructions === expected.instructions

const listFaqItems = async (
  request: MetaBusinessAgentRequest,
): Promise<Faq[]> => {
  const target = await requireTarget(request)
  return await callMeta("read", () => listFaqs(target, request))
}

/**
 * A create is never repeated blindly: the idempotency middleware releases its key
 * on any error, so a retry of a create whose answer and reconciling list were both
 * lost would POST again. The list is read first, under the knowledge lock, and an
 * item that already matches every submitted field is the result.
 */
const createFaq = (
  request: MetaBusinessAgentRequest,
  input: FaqInput,
): Promise<Faq> =>
  writeKnowledge(request, async (target) => {
    const isSubmitted = (faq: Faq) => isSameFaq(faq, input)
    const existing = findExistingCreate(
      await listFaqs(target, request),
      isSubmitted,
    )
    if (existing) {
      return existing
    }
    return await writeOnce(
      async () => toFaq(await request.gateway.createFaq(target, input)),
      () => listFaqs(target, request),
      isSubmitted,
    )
  })

/** The result may carry a new id: Meta can re-create an edited FAQ. */
const updateFaq = (
  request: MetaBusinessAgentRequest,
  faqId: string,
  patch: FaqPatch,
): Promise<Faq> =>
  writeKnowledge(request, async (target) => {
    const before = await listFaqs(target, request)
    const current = findOrThrow(before, faqId)
    const idsBeforeWrite = new Set(before.map((faq) => faq.id))
    const merged: FaqInput = {
      question: patch.question ?? current.question,
      answer: patch.answer ?? current.answer,
    }
    return await writeOnce(
      async () => toFaq(await request.gateway.updateFaq(target, faqId, merged)),
      async () =>
        updateCandidates(
          await listFaqs(target, request),
          idsBeforeWrite,
          faqId,
        ),
      (faq) => isSameFaq(faq, merged),
    )
  })

const deleteFaq = (
  request: MetaBusinessAgentRequest,
  faqId: string,
): Promise<void> =>
  writeKnowledge(request, (target) =>
    deleteIfPresent(() => request.gateway.deleteFaq(target, faqId)),
  )

const listInstructionItems = async (
  request: MetaBusinessAgentRequest,
): Promise<Instruction[]> => {
  const target = await requireTarget(request)
  return await callMeta("read", () => listInstructions(target, request))
}

/**
 * The name is normalised to Meta's slug and made unique among the number's
 * instructions. An instruction that already carries the submitted slug and every
 * other submitted field is the result (see `createFaq`), so a retried create never
 * produces a renamed `-2` copy.
 */
const createInstruction = (
  request: MetaBusinessAgentRequest,
  input: InstructionInput,
): Promise<Instruction> =>
  writeKnowledge(request, async (target) => {
    const existing = await listInstructions(target, request)
    const hasSubmittedContent = (item: Instruction) =>
      hasSameInstructionContent(item, input)
    // Any free name an earlier, lost attempt may have landed on (`base`, `base-2`...).
    const duplicate = findExistingCreate(
      existing,
      (item) =>
        isInstructionNameVariant(item.name, input.name) &&
        hasSubmittedContent(item),
    )
    if (duplicate) {
      return duplicate
    }
    const prepared: InstructionInput = {
      ...input,
      name: normalizeInstructionName(
        input.name,
        takenInstructionNames(existing),
      ),
    }
    return await writeOnce(
      async () =>
        toInstruction(
          await request.gateway.createSkill(target, toMetaSkillInput(prepared)),
        ),
      () => listInstructions(target, request),
      (item) => item.name === prepared.name && hasSubmittedContent(item),
    )
  })

/** Renaming keeps the id; when Meta returns a new one, the result carries it. */
const updateInstruction = (
  request: MetaBusinessAgentRequest,
  instructionId: string,
  patch: InstructionPatch,
): Promise<Instruction> =>
  writeKnowledge(request, async (target) => {
    const existing = await listInstructions(target, request)
    const current = findOrThrow(existing, instructionId)
    const idsBeforeWrite = new Set(existing.map((item) => item.id))
    const merged: InstructionInput = {
      name:
        patch.name === undefined
          ? current.name
          : normalizeInstructionName(
              patch.name,
              takenInstructionNames(existing, instructionId),
            ),
      whenToUse: patch.whenToUse ?? current.whenToUse,
      instructions: patch.instructions ?? current.instructions,
    }
    return await writeOnce(
      async () =>
        toInstruction(
          await request.gateway.updateSkill(
            target,
            instructionId,
            toMetaSkillInput(merged),
          ),
        ),
      async () =>
        updateCandidates(
          await listInstructions(target, request),
          idsBeforeWrite,
          instructionId,
        ),
      (item) =>
        item.name === merged.name && hasSameInstructionContent(item, merged),
    )
  })

const deleteInstruction = (
  request: MetaBusinessAgentRequest,
  instructionId: string,
): Promise<void> =>
  writeKnowledge(request, (target) =>
    deleteIfPresent(() => request.gateway.deleteSkill(target, instructionId)),
  )

/** Business info, FAQs and instructions: what the agent knows and how it behaves. */
export const metaBusinessAgentKnowledgeOperations = {
  getBusinessInfo,
  updateBusinessInfo,
  listFaqs: listFaqItems,
  createFaq,
  updateFaq,
  deleteFaq,
  listInstructions: listInstructionItems,
  createInstruction,
  updateInstruction,
  deleteInstruction,
}
