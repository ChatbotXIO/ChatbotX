#!/usr/bin/env node
import type { Argv } from "yargs"
import yargs from "yargs"
import { hideBin } from "yargs/helpers"
import packageJson from "../package.json"
import { collectCliParams, registerActionArgs } from "./command-args"
import { setConfig } from "./commands/config"
import type { CliConfig, ConfigOptions } from "./config"
import { getConfig } from "./config"
import { executeDynamicCommand } from "./dynamic-executor"
import { type DynamicTool, loadOpenApiSpecForCli } from "./openapi-loader"

const buildActionCommandString = (
  action: string,
  tool: DynamicTool,
): string => {
  const positionals = tool.pathParamNames.map((p) => `<${p}>`).join(" ")
  return positionals ? `${action} ${positionals}` : action
}

const buildActionHandler =
  (tool: DynamicTool, config: CliConfig) =>
  async (argv: Record<string, unknown>): Promise<void> => {
    await executeDynamicCommand(tool, collectCliParams(tool, argv), config)
  }

type ActionEntry = { tool: DynamicTool; name: string }
type GroupEntry = {
  actions: Record<string, ActionEntry>
  subgroups: Record<string, Record<string, ActionEntry>>
}

const registerActionsOnCli = (
  groupCli: Argv,
  actions: Record<string, ActionEntry>,
  config: CliConfig,
): void => {
  for (const [actionName, { tool, name }] of Object.entries(actions)) {
    const commandStr = buildActionCommandString(actionName, tool)
    groupCli.command(
      commandStr,
      name,
      (actionCli: Argv) => registerActionArgs(actionCli, tool),
      async (argv) =>
        buildActionHandler(tool, config)(argv as Record<string, unknown>),
    )
  }
}

const registerGroupCommand = (
  cli: ReturnType<typeof yargs>,
  groupName: string,
  group: GroupEntry,
  config: CliConfig,
): void => {
  cli.command(groupName, `${groupName} commands`, (groupCli: Argv) => {
    registerActionsOnCli(groupCli, group.actions, config)
    for (const [subgroupName, actions] of Object.entries(group.subgroups)) {
      groupCli.command(
        subgroupName,
        `${subgroupName} commands`,
        (subgroupCli: Argv) => {
          registerActionsOnCli(subgroupCli, actions, config)
          return subgroupCli.demandCommand(1, "You need at least one action")
        },
      )
    }
    return groupCli.demandCommand(1, "You need at least one action")
  })
}

const registerConfigCommand = (cli: ReturnType<typeof yargs>): void => {
  cli.command(
    "config",
    "Configuration commands",
    (configCli: Argv<ConfigOptions>) =>
      configCli
        .command(
          "set",
          "Set or update API key and API URL",
          (setCli: Argv<ConfigOptions>) =>
            setCli
              .option("apiKey", {
                describe: "ChatbotX API key",
                type: "string",
              })
              .option("apiUrl", {
                describe: "ChatbotX API URL",
                type: "string",
              })
              .option("workspace", {
                describe:
                  "Workspace id sent as x-workspace-id (account API tokens)",
                type: "string",
              })
              .option("allowSelfSignedCert", {
                describe: "Disable TLS cert validation (local dev only)",
                type: "boolean",
              }),
          (argv) => {
            setConfig(argv as Parameters<typeof setConfig>[0] & ConfigOptions)
          },
        )
        .demandCommand(1, "You need at least one action"),
  )
}

const toolsToCommands = (tools: DynamicTool[]): Record<string, GroupEntry> => {
  const grouped: Record<string, GroupEntry> = {}

  for (const tool of tools) {
    const parts = tool.commandName.split(":")
    const group = parts[0]

    if (!grouped[group]) {
      grouped[group] = { actions: {}, subgroups: {} }
    }

    if (parts.length === 3) {
      const [, subgroup, action] = parts
      if (!grouped[group].subgroups[subgroup]) {
        grouped[group].subgroups[subgroup] = {}
      }
      if (grouped[group].subgroups[subgroup][action]) {
        process.stderr.write(
          `Warning: duplicate command name "${tool.commandName}" — skipping\n`,
        )
        continue
      }
      grouped[group].subgroups[subgroup][action] = {
        tool,
        name: tool.description,
      }
    } else {
      const action = parts.slice(1).join(":")
      if (grouped[group].actions[action]) {
        process.stderr.write(
          `Warning: duplicate command name "${tool.commandName}" — skipping\n`,
        )
        continue
      }
      grouped[group].actions[action] = { tool, name: tool.description }
    }
  }

  return grouped
}

const main = async (): Promise<void> => {
  const cli = yargs(hideBin(process.argv))
    .scriptName("chatbotx")
    .usage("$0 <group> <action> [options]")
    .option("apiKey", {
      describe: "ChatbotX API key (global)",
      type: "string",
      global: true,
    })
    .option("apiUrl", {
      describe: "ChatbotX API URL (global)",
      type: "string",
      global: true,
    })
    .option("workspace", {
      describe:
        "Workspace id sent as x-workspace-id; needed when authenticating with an account API token (global)",
      type: "string",
      global: true,
    })
    .option("allowSelfSignedCert", {
      describe: "Disable TLS cert validation (local dev only)",
      type: "boolean",
      global: true,
    })
    .option("refresh-spec", {
      describe: "Force refresh the cached OpenAPI spec",
      type: "boolean",
      global: true,
      default: false,
    })

  registerConfigCommand(cli)

  // Read flags directly from process.argv to avoid a second yargs instance
  // that would intercept --help and exit before commands are registered.
  const rawArgs = process.argv.slice(2)
  const readFlag = (name: string): string | undefined => {
    const prefix = `--${name}=`
    const inline = rawArgs.find((arg) => arg.startsWith(prefix))
    if (inline !== undefined) {
      return inline.slice(prefix.length)
    }
    const idx = rawArgs.indexOf(`--${name}`)
    return idx !== -1 && idx + 1 < rawArgs.length ? rawArgs[idx + 1] : undefined
  }
  const configOverrides: ConfigOptions = {
    apiKey: readFlag("apiKey"),
    apiUrl: readFlag("apiUrl"),
    workspaceId: readFlag("workspace"),
  }
  const forceRefresh = rawArgs.includes("--refresh-spec")

  let config: CliConfig
  try {
    config = getConfig(configOverrides)
  } catch (err) {
    // Only an unset key/url is "not configured yet"; anything else (such as a
    // malformed workspace id) must reach the user instead of vanishing.
    if (!(err instanceof Error && err.message.startsWith("Missing API"))) {
      process.stderr.write(
        `${err instanceof Error ? err.message : String(err)}\n`,
      )
      process.exitCode = 1
      return
    }
    // Config not set yet — only config command will work
    await cli
      .demandCommand(1, "You need at least one command")
      .help()
      .alias("h", "help")
      .version(packageJson.version)
      .alias("v", "version")
      .parseAsync()
    return
  }

  const tools = await loadOpenApiSpecForCli(config.apiUrl, forceRefresh)
  const grouped = toolsToCommands(tools)

  for (const [groupName, actions] of Object.entries(grouped)) {
    registerGroupCommand(cli, groupName, actions, config)
  }

  await cli
    .demandCommand(1, "You need at least one command")
    .help()
    .alias("h", "help")
    .version(packageJson.version)
    .alias("v", "version")
    .parseAsync()
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown CLI error"
  process.stderr.write(`${message}\n`)
  process.exitCode = 1
})
