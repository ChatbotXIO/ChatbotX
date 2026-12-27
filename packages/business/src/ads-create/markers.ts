/**
 * The marker a create writes at the end of a vendor object's name
 * (`My campaign [cbx:<requestId>.<stepIndex>.<attempt>]`). It is how a lost
 * answer is found again: the recovery reads the vendor for the marker and
 * adopts the object, it never sends again after silence. Every attempt of a
 * step has its own marker and all of them are searched (`markerPrefixOf`).
 * The seller never sees it in our screens (`stripMarker`); Ads Manager shows it.
 */

const MARKER_PATTERN = /\s*\[cbx:[0-9A-Za-z]+\.\d+\.\d+\]\s*$/

export const markerOf = (
  requestId: string,
  stepIndex: number,
  attempt: number,
): string => `[cbx:${requestId}.${stepIndex}.${attempt}]`

/** What every attempt marker of one step starts with: the key a vendor read searches for. */
export const markerPrefixOf = (requestId: string, stepIndex: number): string =>
  `[cbx:${requestId}.${stepIndex}.`

/** The name that is sent to the vendor. */
export const markedNameOf = (input: {
  name: string
  requestId: string
  stepIndex: number
  attempt: number
}): string =>
  `${input.name} ${markerOf(input.requestId, input.stepIndex, input.attempt)}`

/** The seller's name: the marker removed. */
export const stripMarker = (name: string): string =>
  name.replace(MARKER_PATTERN, "")

/** True when `vendorName` is `name` carrying a marker of this step (any attempt): the exact-match rule of a lookup. */
export const carriesMarkerOf = (input: {
  vendorName: string
  name: string
  requestId: string
  stepIndex: number
}): boolean => {
  const prefix = markerPrefixOf(input.requestId, input.stepIndex)
  return (
    input.vendorName.startsWith(`${input.name} ${prefix}`) &&
    MARKER_PATTERN.test(input.vendorName) &&
    stripMarker(input.vendorName) === input.name
  )
}
