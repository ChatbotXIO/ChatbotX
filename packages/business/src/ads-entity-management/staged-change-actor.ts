import type { AdsStagedChangeModel } from "@chatbotx.io/database/types"
import { type AdsWriteActor, actorHasPerson, actorScopeOf } from "./write-claim"

/** The actor as a staged change stores it (the same identity the write history uses). */
export const stagedActorOf = (actor: AdsWriteActor) => {
  const { actorKind, actorId } = actorScopeOf(actor)
  return { kind: actorKind, id: actorId }
}

/** The person behind an actor when known: a member, or an MCP client's user. A plain API token is only itself. */
export const personOf = (actor: AdsWriteActor): string | null =>
  actor.via === "builder" ? actor.userId : (actor.personId ?? null)

/** Whether the caller is who staged the change: the same member or token, or the same person behind two identities. */
export function isProposer(
  row: Pick<
    AdsStagedChangeModel,
    "proposerKind" | "proposerId" | "proposerPersonId"
  >,
  actor: AdsWriteActor,
): boolean {
  const { kind, id } = stagedActorOf(actor)
  const person = personOf(actor)
  return (
    (row.proposerKind === kind && row.proposerId === id) ||
    (person !== null && row.proposerPersonId === person)
  )
}

/**
 * Whether a second PERSON is proven for this approval: both the approver and
 * the stored proposer name one person (a change staged by a credential with no
 * person, which only older rows can be, can be rejected but never approved).
 */
export const isSecondPerson = (
  row: Pick<
    AdsStagedChangeModel,
    "proposerKind" | "proposerId" | "proposerPersonId"
  >,
  actor: AdsWriteActor,
): boolean =>
  actorHasPerson(actor) &&
  row.proposerPersonId !== null &&
  !isProposer(row, actor)

/** The key of the write one approval attempt makes: a retry of the same attempt replays its answer, a new attempt (after the change went back to `pending`) is a new request. */
export const approvalKeyOf = (
  row: Pick<AdsStagedChangeModel, "id" | "attempts">,
) => `staged:${row.id}:${row.attempts}`
