import type { BotAllowRuleTarget } from "@t3tools/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

export function formatBotAllowRuleTarget(target: BotAllowRuleTarget, m: MessageResolver): string {
  switch (target.kind) {
    case "domain":
      return m(msg("Requests to {domain}", { domain: target.domain }));
    case "tool_send":
      return target.recipientScope === "exact"
        ? m(msg("{tool} to {recipient}", { tool: target.toolName, recipient: target.recipient }))
        : m(msg("{tool} to any recipient", { tool: target.toolName }));
    case "shell_command":
      return m(msg("Shell command · {command}", { command: target.command }));
    case "delete_in_bot_folder":
      return m(msg("Delete {path} in the bot folder", { path: target.relativePath }));
  }
}
