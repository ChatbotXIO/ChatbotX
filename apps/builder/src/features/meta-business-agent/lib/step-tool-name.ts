/** Meta names a connector tool `integration_<connectorId>_<connectorName>__<toolName>`. */
const META_TOOL_NAME = /^integration_\d+_(.+?)__(.+)$/

/**
 * A readable name for a tool step: `<connectorName> › <toolName>`. A name that
 * is not in Meta's format (or has an empty part) is returned as it is.
 */
export const readableStepToolName = (rawName: string): string => {
  const match = META_TOOL_NAME.exec(rawName)
  return match ? `${match[1]} › ${match[2]}` : rawName
}
