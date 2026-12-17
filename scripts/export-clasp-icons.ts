#!/usr/bin/env node
// Renders the T3ther app icons from assets/prod/convergent-clasp.svg.
// Usage: node scripts/export-clasp-icons.ts
// Unlike export-brand-icons.ts this needs no macOS Icon Composer: sharp rasterizes the vector.

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import sharp from "sharp";

import { BRAND_ASSET_PATHS } from "./lib/brand-assets.ts";
import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

const SOURCE_SVG = "assets/prod/convergent-clasp.svg";
const WEB_PUBLIC_DIRECTORY = "apps/web/public";

const PAPER = "#F8FAFC";
const LINE = "#DBE2EC";

interface TileLayout {
  readonly inset: number;
  readonly radius: number;
  readonly artScale: number;
  readonly border: boolean;
}

// Geometry is in the 1024-unit space of the source vector.
const UNIVERSAL: TileLayout = { inset: 16, radius: 224, artScale: 1.05, border: true };
const MACOS: TileLayout = { inset: 100, radius: 185, artScale: 0.845, border: true };
const IOS: TileLayout = { inset: 0, radius: 0, artScale: 1.05, border: false };
// Below 64px the margins cost legibility, so fill the tile and enlarge the mark.
const SMALL: TileLayout = { inset: 0, radius: 230, artScale: 1.18, border: false };

function clearBackground(clasp: string, layout: TileLayout, size: number): string {
  const tile = 1024 - layout.inset * 2;
  const artSize = 1024 * layout.artScale;
  const artOffset = (1024 - artSize) / 2;
  const stroke = layout.border ? `stroke="${LINE}" stroke-width="6"` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">
  <rect x="${layout.inset}" y="${layout.inset}" width="${tile}" height="${tile}" rx="${layout.radius}" fill="${PAPER}" ${stroke} />
  <svg x="${artOffset}" y="${artOffset}" width="${artSize}" height="${artSize}" viewBox="0 0 1024 1024" fill="none">${clasp}</svg>
</svg>`;
}

const renderPng = (clasp: string, layout: TileLayout, size: number) =>
  Effect.promise(() =>
    sharp(Buffer.from(clearBackground(clasp, layout, size)), { density: 72 })
      .png({ compressionLevel: 9 })
      .toBuffer(),
  );

// The OS masks these itself, so they are square, borderless and without an alpha channel. At
// the iOS scale the mark stays inside the central 80% circle that maskable icons guarantee.
const renderOpaquePng = (clasp: string, size: number) =>
  Effect.promise(() =>
    sharp(Buffer.from(clearBackground(clasp, IOS, size)), { density: 72 })
      .flatten({ background: PAPER })
      .png({ compressionLevel: 9 })
      .toBuffer(),
  );

function layoutForSize(size: number): TileLayout {
  return size < 64 ? SMALL : UNIVERSAL;
}

const renderIco = (clasp: string) =>
  Effect.forEach(WINDOWS_ICON_SIZES, (size) =>
    renderPng(clasp, layoutForSize(size), size).pipe(
      Effect.map((contents) => ({ size, contents })),
    ),
  ).pipe(Effect.map(encodePngIco));

const exportClaspIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = yield* path.fromFileUrl(new URL("..", import.meta.url));

  const write = Effect.fn("exportClaspIcons.write")(function* (
    relativePath: string,
    contents: Uint8Array,
  ) {
    const target = path.join(repoRoot, relativePath);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFile(target, contents);
    yield* Console.log(`wrote ${relativePath} (${contents.length} bytes)`);
  });

  const source = yield* fs.readFileString(path.join(repoRoot, SOURCE_SVG));
  const clasp = source.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");

  yield* write(BRAND_ASSET_PATHS.productionIosIconPng, yield* renderPng(clasp, IOS, 1024));
  yield* write(BRAND_ASSET_PATHS.productionMacIconPng, yield* renderPng(clasp, MACOS, 1024));
  yield* write(BRAND_ASSET_PATHS.productionLinuxIconPng, yield* renderPng(clasp, UNIVERSAL, 1024));

  const windowsIco = yield* renderIco(clasp);
  yield* write(BRAND_ASSET_PATHS.productionWindowsIconIco, windowsIco);

  const webOutputs = [
    [BRAND_ASSET_PATHS.productionWebFaviconIco, "favicon.ico", windowsIco],
    [
      BRAND_ASSET_PATHS.productionWebFavicon16Png,
      "favicon-16x16.png",
      yield* renderPng(clasp, SMALL, 16),
    ],
    [
      BRAND_ASSET_PATHS.productionWebFavicon32Png,
      "favicon-32x32.png",
      yield* renderPng(clasp, SMALL, 32),
    ],
    [
      BRAND_ASSET_PATHS.productionWebAppleTouchIconPng,
      "apple-touch-icon.png",
      yield* renderOpaquePng(clasp, 180),
    ],
    [
      BRAND_ASSET_PATHS.productionWebIcon192Png,
      "icon-192x192.png",
      yield* renderPng(clasp, UNIVERSAL, 192),
    ],
    [
      BRAND_ASSET_PATHS.productionWebIcon512Png,
      "icon-512x512.png",
      yield* renderPng(clasp, UNIVERSAL, 512),
    ],
  ] as const;

  for (const size of [192, 512]) {
    yield* write(
      `${WEB_PUBLIC_DIRECTORY}/icon-maskable-${size}x${size}.png`,
      yield* renderOpaquePng(clasp, size),
    );
  }

  for (const [assetPath, publicName, contents] of webOutputs) {
    yield* write(assetPath, contents);
    yield* write(`${WEB_PUBLIC_DIRECTORY}/${publicName}`, contents);
  }
});

if (import.meta.main) {
  exportClaspIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
