import type { EnvironmentId } from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { filterNonBotProjects, keepBotProjectsSeparate } from "../../bots/bots.logic";
import { useClientSettings } from "../../hooks/useSettings";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects } from "../../state/entities";

export function useSettingsProjectGroups(options?: { readonly includeBots?: boolean }) {
  const allProjects = useProjects();
  // Avoid object selector identities that rebuild groups and every settings row on each write.
  const sidebarProjectGroupingMode = useClientSettings(
    (settings) => settings.sidebarProjectGroupingMode,
  );
  const sidebarProjectGroupingOverrides = useClientSettings(
    (settings) => settings.sidebarProjectGroupingOverrides,
  );
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const environmentsById = new Map(environments.map((entry) => [entry.environmentId, entry]));
  const getServerSettings = (environmentId: EnvironmentId) =>
    environmentsById.get(environmentId)?.serverConfig?.settings;
  const includeBots = options?.includeBots === true;
  const projects = includeBots ? allProjects : filterNonBotProjects(allProjects, getServerSettings);
  const m = useMessages();
  return buildSidebarProjectSnapshots(
    {
      projects,
      settings: {
        sidebarProjectGroupingMode,
        sidebarProjectGroupingOverrides: includeBots
          ? keepBotProjectsSeparate(projects, sidebarProjectGroupingOverrides, getServerSettings)
          : sidebarProjectGroupingOverrides,
      },
      primaryEnvironmentId,
      resolveEnvironmentLabel: (id) => environmentsById.get(id)?.label ?? null,
    },
    m,
  ).sort((a, b) => a.displayName.localeCompare(b.displayName));
}
