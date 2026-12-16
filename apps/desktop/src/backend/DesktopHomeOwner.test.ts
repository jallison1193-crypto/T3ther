// @effect-diagnostics nodeBuiltinImport:off - Spawns a real process that holds the ownership lock.
import * as NodeChildProcess from "node:child_process";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopHomeOwner from "./DesktopHomeOwner.ts";

const withTempHome = <A, E>(
  run: (
    userdata: string,
  ) => Effect.Effect<
    A,
    E,
    DesktopEnvironment.DesktopEnvironment | FileSystem.FileSystem | Path.Path
  >,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-desktop-home-owner-" });
    yield* fs.makeDirectory(`${home}/userdata`, { recursive: true });
    return yield* run(`${home}/userdata`).pipe(
      Effect.provide(
        DesktopEnvironment.layer({
          dirname: "/repo/apps/desktop/src",
          homeDirectory: home,
          platform: "win32",
          processArch: "x64",
          appVersion: "0.0.0",
          appPath: "/repo",
          isPackaged: true,
          resourcesPath: "/missing/resources",
          runningUnderArm64Translation: false,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: home })),
          ),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer));

describe("DesktopHomeOwner.managedOwner", () => {
  it.effect("waits across the launcher update gap, then allows a free desktop home", () =>
    withTempHome((userdata) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const runtime = `${userdata}/../runtime`;
        yield* fs.makeDirectory(runtime);
        assert.equal((yield* DesktopHomeOwner.resolveWindowsHome()).kind, "free");
        const lock = new NodeSqlite.DatabaseSync(`${runtime}/service-serving.lock`);
        try {
          lock.exec("BEGIN EXCLUSIVE");
          const opening = yield* Effect.forkChild(DesktopHomeOwner.resolveWindowsHome());
          yield* TestClock.adjust("2 seconds");
          assert.isUndefined(opening.pollUnsafe());
          lock.exec("ROLLBACK");
          yield* TestClock.adjust("1 second");
          assert.equal((yield* Fiber.join(opening)).kind, "free");
        } finally {
          lock.close();
        }
      }),
    ),
  );

  it.effect("requires a held lock, a managed live process and an exact local runtime", () =>
    withTempHome((userdata) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const owner = {
          pid: process.pid,
          port: 3773,
          ownerId: "launch-1",
          serviceManaged: true,
          serverVersion: "0.1.13",
        };
        const publish = (record: typeof owner) =>
          fs.writeFileString(`${userdata}/server-runtime.json`, JSON.stringify(record));
        yield* publish(owner);
        assert.isTrue(Option.isNone(yield* DesktopHomeOwner.managedOwner()));
        const db = new NodeSqlite.DatabaseSync(`${userdata}/server-owner.sqlite`);
        try {
          db.exec("BEGIN EXCLUSIVE");
          assert.deepStrictEqual(yield* DesktopHomeOwner.managedOwner(), Option.some(owner));
          assert.isTrue(Option.isNone(yield* DesktopHomeOwner.resolveManagedService()));
          for (const record of [
            { ...owner, serviceManaged: false },
            { ...owner, ownerId: "" },
            { ...owner, serverVersion: "../0.1.13" },
            { ...owner, port: 65536 },
          ]) {
            yield* publish(record);
            assert.isTrue(Option.isNone(yield* DesktopHomeOwner.managedOwner()));
          }
        } finally {
          db.close();
        }
      }),
    ),
  );
});
describe("DesktopHomeOwner.awaitHomeOwnershipRelease", () => {
  it.effect("waits for a shutting-down owner to release the lock, then gives up", () =>
    withTempHome((userdata) =>
      Effect.gen(function* () {
        assert.isTrue(yield* DesktopHomeOwner.awaitHomeOwnershipRelease());

        const lock = new NodeSqlite.DatabaseSync(`${userdata}/server-owner.sqlite`);
        lock.exec("BEGIN EXCLUSIVE;");
        const released = yield* Effect.forkChild(DesktopHomeOwner.awaitHomeOwnershipRelease());
        yield* TestClock.adjust("5 seconds");
        lock.close();
        yield* TestClock.adjust("1 second");
        assert.isTrue(yield* Fiber.join(released));

        const held = new NodeSqlite.DatabaseSync(`${userdata}/server-owner.sqlite`);
        held.exec("BEGIN EXCLUSIVE;");
        const owned = yield* Effect.forkChild(DesktopHomeOwner.awaitHomeOwnershipRelease());
        yield* TestClock.adjust("1 minute");
        assert.isFalse(yield* Fiber.join(owned));
        held.close();
      }),
    ),
  );
});

describe("DesktopHomeOwner.reclaimHomeFromSshServer", () => {
  it.live("stops only a same-or-older server launched over SSH and holds the launch lock", () =>
    withTempHome((userdata) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = userdata.slice(0, -"/userdata".length);
        const owner = yield* Effect.acquireRelease(
          Effect.promise(async () => {
            const child = NodeChildProcess.spawn(
              process.execPath,
              [
                "-e",
                `const db = new (require("node:sqlite").DatabaseSync)(${JSON.stringify(`${userdata}/server-owner.sqlite`)}); db.exec("BEGIN EXCLUSIVE"); console.log("held"); setInterval(() => {}, 1000);`,
                "serve",
                "--host",
                "127.0.0.1",
                "--port",
                "3999",
              ],
              { stdio: ["ignore", "pipe", "inherit"] },
            );
            await new Promise((resolve) => child.stdout.once("data", resolve));
            return child;
          }),
          (child) => Effect.sync(() => child.kill("SIGKILL")),
        );
        const writeRuntime = (serverVersion: string) =>
          fs.writeFileString(
            `${userdata}/server-runtime.json`,
            JSON.stringify({ version: 1, pid: owner.pid, port: 3999, serverVersion }),
          );
        yield* writeRuntime("0.0.0");
        assert.isFalse(yield* DesktopHomeOwner.reclaimHomeFromSshServer());

        yield* fs.makeDirectory(`${home}/ssh-launch/key`, { recursive: true });
        yield* fs.writeFileString(`${home}/ssh-launch/key/managed`, "managed\n");
        yield* fs.writeFileString(`${home}/ssh-launch/key/pid`, `${owner.pid}\n`);
        yield* writeRuntime("0.0.1");
        assert.isFalse(yield* DesktopHomeOwner.reclaimHomeFromSshServer());
        assert.isNull(owner.exitCode ?? owner.signalCode);

        yield* writeRuntime("0.0.0");
        const launchLock = `${home}/ssh-launch/.launch.lock`;
        const lockRemoved = yield* Deferred.make<void>();
        const reclaimed = yield* DesktopHomeOwner.reclaimHomeFromSshServer().pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            remove: (path, options) =>
              fs
                .remove(path, options)
                .pipe(
                  Effect.tap(() =>
                    path === launchLock ? Deferred.succeed(lockRemoved, undefined) : Effect.void,
                  ),
                ),
          }),
        );
        assert.isTrue(reclaimed);
        if (owner.signalCode === null) {
          yield* Effect.promise(() => new Promise((resolve) => owner.once("exit", resolve)));
        }
        assert.strictEqual(owner.signalCode, "SIGTERM");
        assert.strictEqual(yield* fs.readFileString(launchLock), `${process.pid}\n`);

        const backend = new NodeSqlite.DatabaseSync(`${userdata}/server-owner.sqlite`);
        backend.exec("BEGIN EXCLUSIVE;");
        yield* Deferred.await(lockRemoved);
        assert.isFalse(yield* fs.exists(launchLock));
        backend.close();
      }).pipe(Effect.scoped),
    ),
  );
});
