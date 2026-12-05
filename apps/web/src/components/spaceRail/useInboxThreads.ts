import { useQuietThreadShells, useServerConfigs } from "~/state/entities";
import { needsYouThreads } from "./InboxDrawer.logic";

export function useInboxThreads() {
  const threads = useQuietThreadShells();
  const serverConfigs = useServerConfigs();
  return needsYouThreads(threads, (environmentId) => serverConfigs.get(environmentId)?.settings);
}
