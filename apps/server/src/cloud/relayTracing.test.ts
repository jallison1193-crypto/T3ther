import { assert, it } from "@effect/vitest";
import type { ManagedPolicyDocument, TelemetryTier } from "@t3tools/contracts";
import * as RelayTracing from "@t3tools/shared/relayTracing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";

import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { allowedFor, relayLayer } from "./relayTracing.ts";

const tracesTo = (policy?: ManagedPolicyDocument) =>
  Effect.service(RelayTracing.RelayClientTracer).pipe(
    Effect.provide(
      relayLayer(
        { serviceName: "t3code-server", runtime: "node", client: "environment-server" },
        (set) => Effect.sync(() => set("minimal")),
        { tracesUrl: "https://traces.example.com", tracesDataset: "relay", tracesToken: "token" },
      ).pipe(Layer.provide(ManagedPolicy.layerTest(policy)), Layer.provide(FetchHttpClient.layer)),
    ),
    Effect.map(Option.isSome),
  );

it.effect("a policy with telemetry off stops relay tracing to T3 Connect", () =>
  Effect.gen(function* () {
    assert.isTrue(yield* tracesTo());
    assert.isFalse(
      yield* tracesTo({
        schemaVersion: 1,
        organization: "Example Corp",
        limits: { telemetry: false },
      }),
    );
  }),
);

it("reports the server's relay tracing policy to clients", () => {
  assert.isFalse(allowedFor({}, undefined));
  assert.isTrue(allowedFor({}, undefined, "minimal"));
  assert.isFalse(allowedFor({ T3CODE_TELEMETRY_ENABLED: "false" }, undefined, "minimal"));
  assert.isFalse(allowedFor({ CI: "true" }, undefined, "minimal"));
  assert.isTrue(allowedFor({ CI: "true", T3CODE_TELEMETRY_ENABLED: "true" }, undefined));
  assert.isFalse(allowedFor({}, undefined, "off"));
  assert.isFalse(allowedFor({ T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING: "1" }, undefined, "full"));
  assert.isFalse(
    allowedFor(
      { T3CODE_TELEMETRY_ENABLED: "true" },
      { organization: "Example Corp", lockedSettings: [], limits: { telemetry: false } },
    ),
  );
});

it.effect("exports no relay spans while tier defaults to off, and exports once opted in", () =>
  Effect.gen(function* () {
    const sentFor = (tier: TelemetryTier) =>
      Effect.gen(function* () {
        let requests = 0;
        const client = HttpClient.make((request) =>
          Effect.sync(() => {
            requests += 1;
            return HttpClientResponse.fromWeb(request, new Response(null, { status: 202 }));
          }),
        );
        yield* Effect.scoped(
          Effect.void.pipe(
            Effect.withSpan("relay.test"),
            RelayTracing.withRelayClientTracing,
            Effect.provide(
              relayLayer(
                { serviceName: "t3code-server", runtime: "node", client: "environment-server" },
                (set) => Effect.sync(() => set(tier)),
                {
                  tracesUrl: "https://traces.example.com/v1/traces",
                  tracesDataset: "relay",
                  tracesToken: "token",
                },
              ).pipe(
                Layer.provide(ManagedPolicy.layerTest()),
                Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
              ),
            ),
          ),
        );
        return requests;
      });
    assert.equal(yield* sentFor("off"), 0);
    assert.isAbove(yield* sentFor("minimal"), 0);
  }),
);
