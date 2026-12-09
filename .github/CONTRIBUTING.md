# Contributing to iCode

Participation in this project is governed by the [Code of Conduct](../CODE_OF_CONDUCT.md).

## Prerequisites

- Node 24.x (`.nvmrc` pins 24.15.0) and Corepack with pnpm 11.16.0.
- Go 1.26 for the host and API.
- Linux or WSL2 for development; WSLg for the desktop GUI on Windows.

Packages install independently; run `pnpm install` inside each directory that
has a `package.json` (`web`, `desktop/renderer`, `desktop`):

```bash
(cd web && pnpm install --ignore-workspace --frozen-lockfile)
(cd desktop/renderer && pnpm install --ignore-workspace --frozen-lockfile)
(cd desktop && pnpm install --ignore-workspace --frozen-lockfile --config.strict-dep-builds=false)
```

`web` and `desktop/renderer` build with Vite. `desktop` is the thin Electron
shell plus electron-builder packaging; it ships the Go runtime built from
`server/`.

## Repository layout

| Path | Responsibility |
|---|---|
| `desktop/` | Electron shell (`main.cjs`, `preload.cjs`), packaging, update metadata |
| `desktop/renderer/` | Desktop workbench UI (React + Vite) |
| `web/` | Web workbench client served by `icode-api` |
| `server/` | Go host (`icodelet`) and API (`icode-api`) |
| `shared/` | Shared UI, client API, terminal, and i18n code used by both clients |
| `resources/build/` | Installer icons and signing entitlements |
| `tests/release/` | Release and packaged-update end-to-end scripts |
| `desktop/release/`, `out/`, `dist/`, `artifacts/` | Generated output and machine-local evidence; never committed |

The desktop and web workbenches share `shared/`. When you change a component
used by both, run both typechecks (`web` and `desktop/renderer`) before sending
the change.

## Everyday commands

From the repository root:

```bash
pnpm dev:renderer       # Vite dev server for desktop/renderer (127.0.0.1:5175)
pnpm build:renderer     # typecheck + production renderer bundle
pnpm typecheck:renderer
pnpm dev:web            # Vite dev server for the Web client
pnpm test:web
pnpm typecheck:web
pnpm build:web          # embeds the Web bundle into server/internal/webui
pnpm package:desktop    # electron-builder packaging via desktop/scripts
```

Go tests and builds run in `server/`:

```bash
cd server && go test ./... && go build ./...
```

The desktop shell is plain CommonJS; check it with `node --check desktop/main.cjs`
and `node --check desktop/preload.cjs`.

## CI

`.github/workflows/ci.yml` is the source of truth. It runs:

- Web: dependency install, typecheck, tests, and the production build.
- Go: embedded-Web tests plus the host/API test suite on Linux, Windows, and macOS.
- Desktop renderer: typecheck and production build.
- Desktop shell: syntax checks and a packaging smoke for each platform.
- Installer packaging: AppImage/deb/rpm, NSIS, and dmg/zip with release-metadata
  verification.

The Windows job can optionally run the packaged-update E2E
(`tests/release/update-e2e-win.cjs`) against the published 0.46 installer; pass
`update_e2e: true` when dispatching the workflow.

## Versioning and changelog

iCode uses [Semantic Versioning](https://semver.org/). Before 1.0, each shipped
iteration bumps the minor version (`0.47.0`, `0.48.0`, …) and a fix-only release
bumps the patch version. `desktop/package.json` is the release version source:
the Release workflow checks the pushed tag against it, and electron-builder
reads it for artifact names. The root `package.json` mirrors the version for
convenience but is not the release source.

Every user-visible change updates `CHANGELOG.md` in the same commit, under
`## [Unreleased]`, using Keep a Changelog headings (`Added`, `Changed`,
`Deprecated`, `Removed`, `Fixed`, `Security`).

The release flow is:

1. Bump `version` in `desktop/package.json` (and the root mirror) and move
   `[Unreleased]` to `[X.Y.Z] - YYYY-MM-DD` in `CHANGELOG.md`.
2. Commit, tag `vX.Y.Z`, and push the tag.
3. The Release workflow builds the same jobs as CI for the tagged commit and
   attaches the Linux, Windows, and macOS installers and update metadata to the
   GitHub Release. It can also be dispatched with an existing tag to backfill a
   release.

## Packaging

```bash
node desktop/scripts/package.cjs --platform linux --arch x64 --installer
node desktop/scripts/package.cjs --platform win --arch x64 --installer
node desktop/scripts/package.cjs --platform mac --arch arm64 --installer
node desktop/scripts/verify-release-metadata.cjs --platform linux --dir desktop/release --arch x64
```

Configurations live in `desktop/electron-builder.cjs`; release metadata merging
lives in `desktop/scripts/merge-update-metadata.cjs`. Signing is inert without
credentials: macOS Developer ID/notarization and Windows Authenticode activate
from the standard environment variables used by CI.

**Packaging on DrvFs.** `electron-builder` scans the module tree while packaging.
On a `/mnt/d` checkout that scan can take far longer than on ext4. If packaging
stalls, stage the checkout on a Linux filesystem and package there.

The desktop update check reads the feed embedded at package time
(`ICODE_UPDATE_FEED`); released builds update over the same GitHub feed as 0.46.
Development builds never auto-update.

## Evidence

Evidence is written under `artifacts/`, which is ignored by Git. Never commit
screenshots, logs, smoke JSON, or artifact trees: they are machine-local outputs,
not product source.

## License of contributions

iCode Workbench is licensed under the GNU Affero General Public License v3.0
only (AGPL-3.0-only). By submitting a contribution, you confirm that you have
the right to license it under those terms and agree that it may be distributed
under the project license. Do not submit code you cannot license this way.

## Before sending a change

```bash
pnpm typecheck:web && pnpm test:web && pnpm build:web
pnpm typecheck:renderer && pnpm build:renderer
(cd server && go test ./...)
node --check desktop/main.cjs && node --check desktop/preload.cjs
```
