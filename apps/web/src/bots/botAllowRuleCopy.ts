import type { BotAllowRuleTarget } from "@t3tools/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

export function formatBotAllowRuleTarget(target: BotAllowRuleTarget, m: MessageResolver): string {
  switch (target.kind) {
    case "domain":
      return m(msg`Requests to ${{ domain: target.domain }}`);
    case "tool_send":
      return target.recipientScope === "exact"
        ? m(msg`${{ tool: target.toolName }} to ${{ recipient: target.recipient }}`)
        : m(msg`${{ tool: target.toolName }} to any recipient`);
    case "shell_command":
      return m(msg`Shell command · ${{ command: target.command }}`);
    case "delete_in_bot_folder":
      return m(msg`Delete ${{ path: target.relativePath }} in the bot folder`);
  }
}
