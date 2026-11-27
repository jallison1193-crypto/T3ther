import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type BotAllowRule,
  type BotAllowRuleId,
  type EnvironmentId,
  type ProjectId,
  resolveBotAllowRules,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useClientSettings } from "~/hooks/useSettings";
import type { MessageResolver } from "~/i18n/messages";
import type { EnvironmentPresentation } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDateTimeTimestamp } from "~/timestampFormat";
import { formatBotAllowRuleTarget } from "./botAllowRuleCopy";

function reportRuleError(title: string, failure: unknown, m: MessageResolver) {
  const description =
    failure instanceof Error
      ? (thrownErrorMessage(failure, m) ?? failure.message)
      : String(failure);
  toastManager.add(stackedThreadToast({ type: "error", title, description }));
}

export function BotAllowRulesSettings({
  environmentId,
  projectId,
  connected,
  rules,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly connected: boolean;
  readonly rules: ReadonlyArray<BotAllowRule>;
}) {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const canRemove = useAtomValue(
    serverEnvironment.removeBotAllowRule.permissionAtom(environmentId),
  );
  const canClear = useAtomValue(serverEnvironment.clearBotAllowRules.permissionAtom(environmentId));
  const remove = useAtomCommand(serverEnvironment.removeBotAllowRule, { reportFailure: false });
  const clear = useAtomCommand(serverEnvironment.clearBotAllowRules, { reportFailure: false });
  const [saving, setSaving] = useState(false);

  const revoke = async (ruleId?: BotAllowRuleId) => {
    if (saving || !connected || (ruleId === undefined ? !canClear : !canRemove)) return;
    setSaving(true);
    const result =
      ruleId === undefined
        ? await clear({ environmentId, input: { projectId } })
        : await remove({ environmentId, input: { projectId, ruleId } });
    setSaving(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportRuleError(gt("Could not remove bot allow rules"), squashAtomCommandFailure(result), m);
    }
  };

  return (
    <SettingsSection
      {...setting("bot-allow-rules")}
      headerAction={
        canClear && rules.length > 0 ? (
          <Button
            variant="outline"
            size="xs"
            disabled={saving || !connected}
            onClick={() => void revoke()}
          >
            <T>Remove all</T>
          </Button>
        ) : null
      }
    >
      {rules.length === 0 ? (
        <SettingsRow title={gt("No saved allow rules")} />
      ) : (
        rules.map((rule) => {
          const target = formatBotAllowRuleTarget(rule.target, m);
          return (
            <SettingsRow
              key={rule.id}
              title={<span className="whitespace-pre-wrap wrap-anywhere">{target}</span>}
              description={
                rule.lastUsedAt
                  ? gt("Last used {date}", {
                      date: formatDateTimeTimestamp(rule.lastUsedAt, timestampFormat),
                    })
                  : gt("Never used")
              }
              control={
                canRemove ? (
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={saving || !connected}
                    aria-label={gt("Remove rule for {target}", { target })}
                    onClick={() => void revoke(rule.id)}
                  >
                    <T>Remove</T>
                  </Button>
                ) : null
              }
            />
          );
        })
      )}
    </SettingsSection>
  );
}

export function AllBotAllowRulesSettings({
  environments,
}: {
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  return (
    <SettingsSection {...setting("bot-allow-rules")}>
      <SettingsRow
        title={gt("Manage saved allow rules")}
        description={gt("Open a bot below to see the actions it can take without asking.")}
      />
      {environments.map((environment) => (
        <ClearEnvironmentBotAllowRules key={environment.environmentId} environment={environment} />
      ))}
    </SettingsSection>
  );
}

function ClearEnvironmentBotAllowRules({
  environment,
}: {
  readonly environment: EnvironmentPresentation;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, label, connection, serverConfig } = environment;
  const canClear = useAtomValue(serverEnvironment.clearBotAllowRules.permissionAtom(environmentId));
  const clear = useAtomCommand(serverEnvironment.clearBotAllowRules, { reportFailure: false });
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const hasRules = Object.values(serverConfig?.settings.projectSettingsOverrides ?? {}).some(
    (override) => resolveBotAllowRules(override.bot).length > 0,
  );
  const canSubmit = canClear && connection.phase === "connected" && hasRules && !saving;

  const confirm = async () => {
    if (!canSubmit) return;
    setSaving(true);
    const result = await clear({ environmentId, input: {} });
    setSaving(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportRuleError(gt("Could not remove bot allow rules"), squashAtomCommandFailure(result), m);
      return;
    }
    setConfirmOpen(false);
  };

  return (
    <SettingsRow
      title={label}
      description={
        hasRules
          ? gt("Remove saved allow rules from every bot in this environment.")
          : gt("No saved allow rules")
      }
      control={
        canClear ? (
          <>
            <Button
              variant="outline"
              size="xs"
              disabled={!canSubmit}
              onClick={() => setConfirmOpen(true)}
            >
              <T>Remove all bot rules</T>
            </Button>
            <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
              <AlertDialogPopup>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {gt("Remove all bot allow rules on {environment}?", { environment: label })}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    <T>Affected actions will need approval again.</T>
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogClose render={<Button variant="outline" />}>
                    <T>Cancel</T>
                  </AlertDialogClose>
                  <Button
                    variant="destructive"
                    disabled={!canSubmit}
                    onClick={() => void confirm()}
                  >
                    <T>Remove all bot rules</T>
                  </Button>
                </AlertDialogFooter>
              </AlertDialogPopup>
            </AlertDialog>
          </>
        ) : null
      }
    />
  );
}
