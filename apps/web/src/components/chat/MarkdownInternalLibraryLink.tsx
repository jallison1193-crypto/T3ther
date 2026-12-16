import { useNavigate, useRouter } from "@tanstack/react-router";
import type { ComponentProps } from "react";

import { isElectron } from "../../env";

export function MarkdownInternalLibraryLink({
  routeHref,
  onClick,
  onAuxClick,
  href: _href,
  target: _target,
  rel: _rel,
  download: _download,
  ping: _ping,
  ...props
}: ComponentProps<"a"> & { readonly routeHref: string }) {
  const navigate = useNavigate();
  const router = useRouter();
  return (
    <a
      {...props}
      href={router.history.createHref(routeHref)}
      onAuxClick={(event) => {
        onAuxClick?.(event);
        // The desktop shell would open a window or the system browser for these.
        if (isElectron) event.preventDefault();
      }}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
        if (event.button !== 0 || (modified && !isElectron)) return;
        event.preventDefault();
        event.stopPropagation();
        void navigate({ href: routeHref });
      }}
    />
  );
}
