import type { ArgumentsCamelCase } from "yargs"
import {
  setAllowSelfSignedCert,
  setApiKey,
  setApiUrl,
  setWorkspaceId,
} from "../config"

type ConfigSetArgs = {
  apiKey?: string
  apiUrl?: string
  workspace?: string
  allowSelfSignedCert?: boolean
}

export const setConfig = (argv: ArgumentsCamelCase<ConfigSetArgs>): void => {
  const apiKey = typeof argv.apiKey === "string" ? argv.apiKey : undefined
  const apiUrl = typeof argv.apiUrl === "string" ? argv.apiUrl : undefined
  const workspace =
    typeof argv.workspace === "string" ? argv.workspace : undefined
  const allowSelfSignedCert =
    typeof argv.allowSelfSignedCert === "boolean"
      ? argv.allowSelfSignedCert
      : undefined

  if (typeof argv.workspace === "string" && argv.workspace.trim() === "") {
    throw new Error("Workspace id is empty; pass a numeric id to --workspace")
  }

  if (!(apiKey || apiUrl || workspace || allowSelfSignedCert !== undefined)) {
    throw new Error(
      "Provide at least one option: --apiKey, --apiUrl, --workspace, or --allowSelfSignedCert",
    )
  }

  if (apiKey) {
    setApiKey(apiKey)
  }

  if (apiUrl) {
    setApiUrl(apiUrl)
  }

  if (workspace) {
    setWorkspaceId(workspace)
  }

  if (allowSelfSignedCert !== undefined) {
    setAllowSelfSignedCert(allowSelfSignedCert)
  }

  const saved: string[] = []

  if (apiKey) {
    saved.push("apiKey")
  }

  if (apiUrl) {
    saved.push("apiUrl")
  }

  if (workspace) {
    saved.push("workspace")
  }

  if (allowSelfSignedCert !== undefined) {
    saved.push("allowSelfSignedCert")
  }

  process.stdout.write(`Config saved: ${saved.join(", ")}.\n`)
}
