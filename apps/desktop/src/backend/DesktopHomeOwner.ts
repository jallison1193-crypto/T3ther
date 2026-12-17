// oxlint-disable effecttsgo/node-builtin-import -- Probes the server's native SQLite ownership lock, an SSH-launched server's command line, and a Windows service owner.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeUtil from "node:util";

import { AuthAdministrativeClientScopes, ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { m } from "../i18n/messages.ts";
import { BACKEND_QUIT_STOP_TIMEOUT } from "./DesktopBackendManager.ts";

// The fields of the server's `server-runtime.json` that identify the owner of a T3 home.
const HomeOwnerRuntimeState = Schema.Struct({
  pid: Schema.Int,
  port: Schema.Int,
  ownerId: Schema.optional(Schema.String),
  serviceManaged: Schema.optional(Schema.Boolean),
  serverVersion: Schema.optional(Schema.String),
});
export type HomeOwner = typeof HomeOwnerRuntimeState.Type;

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const decodeHomeOwner = Schema.decodeUnknownOption(Schema.fromJsonString(HomeOwnerRuntimeState));

/** Signal 0 only probes existence; EPERM still means alive. */
const isProcessAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

/**
 * Whether a server holds the T3 home's ownership lock (an exclusive transaction on
 * `server-owner.sqlite`). A read-only read is refused with SQLITE_BUSY only while it is held.
 */
const isHomeOwnershipLocked = Effect.fn("DesktopHomeOwner.isHomeOwnershipLocked")(function* () {
  const path = yield* Path.Path;
  const { stateDir } = yield* DesktopEnvironment.DesktopEnvironment;
  const lockPath = path.join(stateDir, "server-owner.sqlite");
  return yield* sqliteLocked(lockPath);
});

const sqliteLocked = (lockPath: string) =>
  Effect.sync(() => {
    try {
      const db = new NodeSqlite.DatabaseSync(lockPath, { readOnly: true });
      try {
        db.exec("PRAGMA busy_timeout = 0");
        db.prepare("SELECT count(*) FROM sqlite_master").get();
        return false;
      } finally {
        db.close();
      }
    } catch (cause) {
      // Anything but SQLITE_BUSY (a missing file included) leaves the decision to the backend.
      return cause instanceof Error && "errcode" in cause && cause.errcode === 5;
    }
  });

// A quitting app's backend holds the lock until it exits, which can outlast the relaunch of an update.
const HOME_OWNERSHIP_RELEASE_GRACE = Duration.sum(BACKEND_QUIT_STOP_TIMEOUT, Duration.seconds(3));
const HOME_OWNERSHIP_RELEASE_POLL_INTERVAL = Duration.millis(250);

/** Whether the ownership lock is free, or frees within the grace a shutting-down server needs. */
export const awaitHomeOwnershipRelease = Effect.fn("DesktopHomeOwner.awaitHomeOwnershipRelease")(
  function* () {
    while (yield* isHomeOwnershipLocked()) {
      yield* Effect.sleep(HOME_OWNERSHIP_RELEASE_POLL_INTERVAL);
    }
    return true;
  },
  Effect.timeoutOrElse({
    duration: HOME_OWNERSHIP_RELEASE_GRACE,
    orElse: () => Effect.succeed(false),
  }),
);

/** The live server recorded as owning the desktop's T3 home. Only call once the ownership lock is known held: a live PID alone may be reused. */
export const readLiveHomeOwner = Effect.fn("DesktopHomeOwner.readLiveHomeOwner")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* DesktopEnvironment.DesktopEnvironment;
  const raw = yield* fs
    .readFileString(path.join(stateDir, "server-runtime.json"))
    .pipe(Effect.option);
  return Option.flatMap(raw, decodeHomeOwner).pipe(
    Option.filter((owner) => isProcessAlive(owner.pid)),
  );
});

const SSH_LAUNCH_LOCK_WAIT = Duration.seconds(10);
const SSH_LAUNCH_LOCK_HOLD = Duration.minutes(2);

// The SSH launch script in packages/ssh starts exactly this command line.
const isSshLaunchedServe = (pid: number) =>
  Effect.tryPromise({
    try: () => execFile("ps", ["-ww", "-o", "args=", "-p", String(pid)]),
    catch: () => undefined,
  }).pipe(
    Effect.match({
      onFailure: () => false,
      onSuccess: ({ stdout }) => / serve --host 127\.0\.0\.1 --port \d/u.test(stdout),
    }),
  );

/**
 * A server that a T3 Code app on another machine launched over SSH, recorded as `managed`
 * under `<home>/ssh-launch/<key>/`. A newer one may have migrated the database past this app.
 */
const isYieldingSshServer = Effect.fn("DesktopHomeOwner.isYieldingSshServer")(function* (
  owner: HomeOwner,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir, appVersion } = yield* DesktopEnvironment.DesktopEnvironment;
  if (
    owner.serviceManaged === true ||
    owner.serverVersion === undefined ||
    compareSemverVersions(owner.serverVersion, appVersion) > 0
  ) {
    return false;
  }
  const launchDir = path.join(baseDir, "ssh-launch");
  const read = (file: string) =>
    fs.readFileString(path.join(launchDir, file)).pipe(
      Effect.map((text) => text.trim()),
      Effect.orElseSucceed(() => ""),
    );
  for (const key of yield* fs.readDirectory(launchDir).pipe(Effect.orElseSucceed(() => []))) {
    if (
      (yield* read(path.join(key, "managed"))) === "managed" &&
      (yield* read(path.join(key, "pid"))) === String(owner.pid)
    ) {
      return yield* isSshLaunchedServe(owner.pid);
    }
  }
  return false;
});

/**
 * Stops a server that another machine's T3 Code app launched over SSH on this home, so this app
 * can own it. That app restarts its server through the launch script, which waits on the launch
 * lock held here until this app's backend owns the home, and then adopts that backend instead.
 */
export const reclaimHomeFromSshServer = Effect.fn("DesktopHomeOwner.reclaimHomeFromSshServer")(
  function* () {
    if (!(yield* isHomeOwnershipLocked())) return false;
    const owner = yield* readLiveHomeOwner();
    if (Option.isNone(owner) || !(yield* isYieldingSshServer(owner.value))) return false;

    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { baseDir } = yield* DesktopEnvironment.DesktopEnvironment;
    const lockPath = path.join(baseDir, "ssh-launch", ".launch.lock");
    const lockContents = `${process.pid}\n`;
    const takeLock = fs.writeFileString(lockPath, lockContents, { flag: "wx" }).pipe(
      // oxlint-disable-next-line t3code/no-unbounded-retry -- lock wait while another launch holds the lock; the SSH_LAUNCH_LOCK_WAIT timeout where takeLock runs ends it
      Effect.retry(Schedule.spaced("250 millis")),
    );
    const releaseLock = fs.readFileString(lockPath).pipe(
      Effect.flatMap((contents) => (contents === lockContents ? fs.remove(lockPath) : Effect.void)),
      Effect.ignore,
    );
    const locked = yield* takeLock.pipe(
      Effect.timeoutOption(SSH_LAUNCH_LOCK_WAIT),
      Effect.map(Option.isSome),
    );
    if (!locked) return false;
    yield* Effect.addFinalizer(() => releaseLock);
    // A launch that held the lock may have replaced that server.
    if (Option.getOrUndefined(yield* readLiveHomeOwner())?.pid !== owner.value.pid) {
      yield* releaseLock;
      return false;
    }

    yield* Effect.logInfo("stopping a server launched over SSH to use this T3 home", owner.value);
    yield* Effect.try({
      try: () => process.kill(owner.value.pid, "SIGTERM"),
      catch: () => undefined,
    }).pipe(Effect.ignore);
    if (!(yield* awaitHomeOwnershipRelease())) {
      yield* releaseLock;
      return false;
    }
    yield* Effect.gen(function* () {
      while (!(yield* isHomeOwnershipLocked())) {
        yield* Effect.sleep(HOME_OWNERSHIP_RELEASE_POLL_INTERVAL);
      }
    }).pipe(
      Effect.timeoutOption(SSH_LAUNCH_LOCK_HOLD),
      Effect.ensuring(releaseLock),
      Effect.forkScoped,
    );
    return true;
  },
);

/**
 * Whether this app can own its T3 home: the lock frees within the release grace, or its owner is
 * reclaimable from SSH. Reclaim is retried because an SSH server may record itself while we wait.
 */
export const awaitHomeAvailable = Effect.fn("DesktopHomeOwner.awaitHomeAvailable")(function* () {
  const deadline =
    (yield* Clock.currentTimeMillis) + Duration.toMillis(HOME_OWNERSHIP_RELEASE_GRACE);
  while (yield* isHomeOwnershipLocked()) {
    if (yield* reclaimHomeFromSshServer()) return true;
    if ((yield* Clock.currentTimeMillis) >= deadline) return false;
    yield* Effect.sleep(HOME_OWNERSHIP_RELEASE_POLL_INTERVAL);
  }
  return true;
});

/**
 * For a home whose owner is unknown. `baseDir` is the T3 home itself (not its `userdata`), or null
 * when the backend's home is not known here, as for a WSL distro without an absolute T3CODE_HOME.
 */
export const unknownHomeOwnerMessage = (baseDir: string | null): string =>
  baseDir === null
    ? m(
        msg(
          "Another T3ther server, such as the background service, is using this data directory, or an older background service is set up for it. Stop that server or try `t3 update`. If the older launcher cannot update, run `t3 service uninstall` and optionally reinstall with `t3 service install` from a current CLI. Use `npx t3@latest` if `t3` is missing or outdated, and pass `--base-dir` with the service's T3 home to each command. Then reopen T3ther. You can also set a separate T3CODE_HOME and pair with the running server.",
        ),
      )
    : m(
        msg`Another T3ther server, such as the background service, is using this data directory, or an older background service is set up for it. Stop that server or try \`t3 update\`. If the older launcher cannot update, run \`t3 service uninstall\` and optionally reinstall with \`t3 service install\` from a current CLI. Use \`npx t3@latest\` if \`t3\` is missing or outdated, and pass \`${{ flag: `--base-dir "${baseDir}"` }}\` to each command. Then reopen T3ther. You can also set a separate T3CODE_HOME and pair with the running server.`,
      );

/** `baseDir` is the T3 home itself, not its `userdata` state directory. */
export const homeOwnedMessage = (owner: Option.Option<HomeOwner>, baseDir: string): string => {
  const uninstallCommand = `t3 service uninstall --base-dir "${baseDir}"`;
  return Option.match(owner, {
    onNone: () => unknownHomeOwnerMessage(baseDir),
    onSome: (owner) => {
      const variables = {
        pid: String(owner.pid),
        port: String(owner.port),
        version: owner.serverVersion ?? "",
      };
      if (owner.serviceManaged) {
        return owner.serverVersion
          ? m(
              msg`The T3ther background service is using this T3 home (PID ${{ pid: variables.pid }}, port ${{ port: variables.port }}, version ${{ version: variables.version }}). Stop it with \`${{ command: uninstallCommand }}\` and reopen T3ther. You can also set a separate T3CODE_HOME and pair with the running server.`,
            )
          : m(
              msg`The T3ther background service is using this T3 home (PID ${{ pid: variables.pid }}, port ${{ port: variables.port }}). Stop it with \`${{ command: uninstallCommand }}\` and reopen T3ther. You can also set a separate T3CODE_HOME and pair with the running server.`,
            );
      }
      return owner.serverVersion
        ? m(
            msg`Another T3ther server (for example \`t3 serve\`, or one started over SSH) is using this T3 home (PID ${{ pid: variables.pid }}, port ${{ port: variables.port }}, version ${{ version: variables.version }}). If a T3ther app on another machine started it over SSH, that app restarts it: remove or disconnect that SSH environment there, or quit that app. Then stop the server, and reopen T3ther. You can also set a separate T3CODE_HOME and pair with the running server.`,
          )
        : m(
            msg`Another T3ther server (for example \`t3 serve\`, or one started over SSH) is using this T3 home (PID ${{ pid: variables.pid }}, port ${{ port: variables.port }}). If a T3ther app on another machine started it over SSH, that app restarts it: remove or disconnect that SSH environment there, or quit that app. Then stop the server, and reopen T3ther. You can also set a separate T3CODE_HOME and pair with the running server.`,
          );
    },
  });
};

const exec = execFile;

export const managedOwner = Effect.fn("DesktopHomeOwner.managedOwner")(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  if (
    environment.platform !== "win32" ||
    environment.isDevelopment ||
    !(yield* isHomeOwnershipLocked())
  )
    return Option.none<HomeOwner>();
  return Option.filter(
    yield* readLiveHomeOwner(),
    (owner) =>
      owner.serviceManaged === true &&
      !!owner.ownerId &&
      owner.port > 0 &&
      owner.port <= 65535 &&
      /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/.test(owner.serverVersion ?? ""),
  );
});

const decodeCredential = Schema.decodeOption(
  Schema.fromJsonString(Schema.Struct({ credential: Schema.NonEmptyString })),
);
const descriptor = Schema.Struct({
  serverVersion: Schema.String,
  orchestrationProtocolVersion: Schema.Int,
});
const serviceState = Schema.fromJsonString(Schema.Struct({ activeVersion: Schema.String }));

class ServiceUnavailable extends Schema.TaggedError<ServiceUnavailable>()(
  "DesktopServiceUnavailable",
  {},
) {}
async function verifyWindowsService(owner: HomeOwner, exe: string, signal: AbortSignal) {
  const shell = NodePath.win32.join(
    process.env.SystemRoot ?? "C:/Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const { stdout } = await exec(
    shell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$ErrorActionPreference = 'Stop'
      $p = Get-Process -Id ${owner.pid}
      if ($p.Path -ne $env:T3THER_EXPECTED_EXE) { exit 1 }
      $listeners = Get-NetTCPConnection -State Listen -LocalPort ${owner.port} |
        Where-Object { $_.LocalAddress -in '127.0.0.1','0.0.0.0','::','::1' }
      if (!$listeners -or ($listeners | Where-Object { $_.OwningProcess -ne $p.Id })) { exit 1 }
      if ($listeners.LocalAddress -contains '127.0.0.1' -or $listeners.LocalAddress -contains '0.0.0.0') { '127.0.0.1' } else { '[::1]' }`,
    ],
    {
      env: { ...process.env, T3THER_EXPECTED_EXE: exe },
      windowsHide: true,
      timeout: 10000,
      signal,
    },
  );
  const host = stdout.trim();
  return host === "127.0.0.1" || host === "[::1]" ? host : undefined;
}

export const resolveManagedService = Effect.fn("DesktopHomeOwner.resolveManagedService")(
  function* () {
    const candidate = yield* managedOwner();
    if (Option.isNone(candidate)) return Option.none();
    const owner = candidate.value;
    if (!owner.ownerId) return Option.none();
    const fs = yield* FileSystem.FileSystem;
    const { baseDir, path } = yield* DesktopEnvironment.DesktopEnvironment;
    const state = yield* fs
      .readFileString(path.join(baseDir, "runtime", "service-state.json"))
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(serviceState)), Effect.option);
    if (Option.isNone(state) || state.value.activeVersion !== owner.serverVersion)
      return Option.none();
    const exe = path.join(baseDir, "runtime", "versions", state.value.activeVersion, "t3.exe");

    const context = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | DesktopEnvironment.DesktopEnvironment
    >();
    const stillOwner = managedOwner().pipe(
      Effect.provideContext(context),
      Effect.map(
        (current) =>
          Option.isSome(current) &&
          current.value.ownerId === owner.ownerId &&
          current.value.pid === owner.pid &&
          current.value.port === owner.port &&
          current.value.serverVersion === owner.serverVersion,
      ),
    );
    // A live PID and a runtime file alone cannot establish who owns the loopback socket.
    const host = yield* Effect.tryPromise({
      try: (signal) => verifyWindowsService(owner, exe, signal),
      catch: () => new ServiceUnavailable(),
    }).pipe(Effect.orElseSucceed(() => false));
    if (!host) return Option.none();
    const httpBaseUrl = new URL(`http://${host}:${owner.port}/`);
    const compatible = yield* HttpClient.get(
      new URL("/.well-known/t3/environment", httpBaseUrl),
    ).pipe(
      Effect.flatMap((response) =>
        response.status === 200 ? response.json : Effect.succeed(null),
      ),
      Effect.flatMap(Schema.decodeUnknownEffect(descriptor)),
      Effect.map(
        (info) =>
          info.serverVersion === owner.serverVersion &&
          info.orchestrationProtocolVersion === ORCHESTRATION_PROTOCOL_VERSION,
      ),
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed(() => false),
    );
    if (!compatible || !(yield* stillOwner)) return Option.none();
    // Use the owning version's local auth command so an upgrade never migrates a live service's database.
    const issueCredential = Effect.gen(function* () {
      const unavailable = new ServiceUnavailable();
      if (!(yield* stillOwner)) return yield* unavailable;
      const output = yield* Effect.tryPromise({
        try: async (signal) =>
          (
            await exec(
              exe,
              [
                "auth",
                "pairing",
                "create",
                "--base-dir",
                baseDir,
                "--label",
                "T3ther Desktop",
                "--ttl",
                "1m",
                "--json",
                ...AuthAdministrativeClientScopes.flatMap((scope) => ["--scope", scope]),
              ],
              {
                windowsHide: true,
                timeout: 15000,
                signal,
                env: {
                  ...process.env,
                  T3CODE_HOME: baseDir,
                  ELECTRON_RUN_AS_NODE: undefined,
                  T3CODE_DEV_URL: undefined,
                },
              },
            )
          ).stdout.trim(),
        catch: () => unavailable,
      });
      const issued = decodeCredential(output);
      if (Option.isNone(issued) || !(yield* stillOwner)) return yield* unavailable;
      return issued.value.credential;
    });
    const waitForExit = Effect.gen(function* () {
      while (yield* stillOwner) yield* Effect.sleep("2 seconds");
    });
    return Option.some({
      httpBaseUrl,
      managedService: {
        pid: owner.pid,
        ownerId: owner.ownerId,
        stillOwner,
        issueCredential,
        waitForExit,
      },
    });
  },
);

export const serviceStarting = Effect.fn("DesktopHomeOwner.serviceStarting")(function* () {
  const { platform, isDevelopment, path, baseDir } = yield* DesktopEnvironment.DesktopEnvironment;
  return (
    platform === "win32" &&
    !isDevelopment &&
    (yield* sqliteLocked(path.join(baseDir, "runtime", "service-serving.lock")))
  );
});

// The launcher holds service-serving.lock across an update even while neither child
// owns the database. Taking the home in that gap would interrupt trial activation.
export const resolveWindowsHome = Effect.fn("DesktopHomeOwner.resolveWindowsHome")(function* () {
  const { platform, isDevelopment } = yield* DesktopEnvironment.DesktopEnvironment;
  if (platform !== "win32" || isDevelopment) return { kind: "free" } as const;
  const serving = serviceStarting();
  if (!(yield* serving) && Option.isNone(yield* managedOwner())) {
    if (yield* awaitHomeOwnershipRelease()) {
      if (!(yield* serving)) return { kind: "free" } as const;
    }
  }
  const resolve = Effect.gen(function* () {
    while (true) {
      const service = yield* resolveManagedService();
      if (Option.isSome(service)) return { kind: "attached", service: service.value } as const;
      if (!(yield* serving)) {
        if (!(yield* isHomeOwnershipLocked())) return { kind: "free" } as const;
        return { kind: "blocked" } as const;
      }
      if (Option.isSome(yield* managedOwner())) return { kind: "blocked" } as const;
      yield* Effect.sleep(HOME_OWNERSHIP_RELEASE_POLL_INTERVAL);
    }
  });
  return yield* resolve.pipe(
    Effect.timeoutOrElse({
      duration: "90 seconds",
      orElse: () => Effect.succeed({ kind: "blocked" } as const),
    }),
  );
});
