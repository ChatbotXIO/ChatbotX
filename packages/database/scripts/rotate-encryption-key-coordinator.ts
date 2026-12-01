/**
 * Runs every encryption-key rotation group and reports each one on its own.
 * The run succeeds only when every group finished without errors: a failure in
 * one group (say AI credentials) never blocks the others, but it does keep
 * the overall status failed, so `ENCRYPTION_KEY_PREV` must stay set.
 */
export type RotationGroupResult = {
  errors: number
  rotated: number
  scanned: number
  skippedChanged: number
  toRotate: number
}

export type RotationGroupName =
  | "platformCredentials"
  | "platformAiCredentials"
  | "connectionAuthorizations"
  | "socialAccountTokens"

export type RotationGroups = Record<
  RotationGroupName,
  () => Promise<RotationGroupResult>
>

export type RotationReport = {
  failed: boolean
  results: Partial<Record<RotationGroupName, RotationGroupResult>>
}

const emptyFailure: RotationGroupResult = {
  errors: 1,
  rotated: 0,
  scanned: 0,
  skippedChanged: 0,
  toRotate: 0,
}

export const runEncryptionKeyRotation = async (
  groups: RotationGroups,
): Promise<RotationReport> => {
  const report: RotationReport = { failed: false, results: {} }
  for (const name of Object.keys(groups) as RotationGroupName[]) {
    let result: RotationGroupResult
    try {
      result = await groups[name]()
    } catch (error) {
      console.error(`[${name}] Rotation group failed:`, error)
      result = emptyFailure
    }
    report.results[name] = result
    if (result.errors > 0) {
      report.failed = true
    }
    console.log(
      `${name}: scanned ${result.scanned}, to rotate ${result.toRotate}, rotated ${result.rotated}, changed meanwhile ${result.skippedChanged}, errors ${result.errors}.`,
    )
  }
  return report
}
