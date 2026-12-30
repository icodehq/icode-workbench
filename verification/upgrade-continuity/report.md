# iCode upgrade-continuity verification report (v0.105.0 release-prep)

Date: 2026-12-30
Branch: `feature/session-daemon`
Repo: `/home/olive/.icode/worktrees/f0914a6e1c8e/repo_af0d7e50-a9a3-4761-9a56-d66d11377ee5/wt_d006ed541fb0e56082b1950d4b05c743`

## 0. Git / version state

- Baseline result HEAD: `16c075e21b4cfbfb61fd49959d839e628980e759` (after merging `origin/master` `341314c`, v0.104.0, at merge commit `4c4e6b4f1d556666cd13fd2a47a9ce6933fa5484`).
- `origin/master` and tag `v0.104.0` remain `341314c23716babddb041f8ce2836536322430d6`; v0.105.0 is **not** tagged/released and tag `v0.104.0` was not moved.
- Release-prep commit: `33eb78e5d089d8bcb085eb090abbc7be55ee3067` — `release: prepare v0.105.0 continuity floor and schema-version scripts`.
- Final commit: the commit containing this report and refreshed evidence (final HEAD on `feature/session-daemon`; see final report reply).
- Version is now **`0.105.0`** in `package.json`, `desktop/package.json`, and `mobile/app.json`; `CHANGELOG.md` adds `## [0.105.0] - 2026-12-30` under `[Unreleased]` without rewriting v0.104.0 history. Not pushed, not merged to master, not tagged, not published.

## 1. Release-prep changes

1. **Version + changelog + UI fallbacks**: package/mobile versions and root README badge/status are `0.105.0`; mobile version fallbacks/demo versions updated; CHANGELOG 0.105.0 records the continuity architecture, v0.104.0 schema reconciliation, Group Chat/Chat path/Bot Identity retention, floor change, and verification.
2. **Architecture floor**: `server/internal/runtime/types.go` `ArchitectureMinVersion` is `"0.105.0"`; `server/internal/api/server.go` default floor is `"0.105.0"`. Official v0.104.0 (no continuity; host v16/API v13) is now cross-architecture. Manager error text uses the floor constant (`... below the continuity architecture floor 0.105.0; use Stop & Quit, downgrade-prepare...`). Unit tests assert `IsCrossArchitectureDowngrade("0.104.0") == true`, `("0.105.0") == false`, and `DowngradeCheckFor(target=0.104.0)` with a live session returns `allowed=false` with `requires=[stop-and-quit, downgrade-prepare]`.
3. **Default upgrade source**: `server/internal/runtimectl/manager.go` and `server/internal/runtime/continuity.go` defaults changed from `0.103.0` to `"0.104.0"`; `desktop/README.md` default updated. Packaged Electron passes `--version` = package version (`0.105.0`) and does not set `ICODE_FROM_VERSION`; official-v0.104 profile startup produces `fromVersion=0.104.0`, `toVersion=0.105.0`. `ICODE_FROM_VERSION` remains only as a test override for the simulated v0.102 legacy path.
4. **Manager Stop & Quit control guard**: while `stopping` is set after Stop & Quit, manager control methods other than `status`/`shutdown` are rejected with `manager_stopping`, so CLI `downgrade-check`/`downgrade-prepare` fall back to their direct paths instead of racing manager shutdown mid-restore (this race was exposed by the legacy E2E after the version update and is fixed).
5. **Version-coupled verification scripts**:
   - `run-electron-continuity.mjs` reads current version from `desktop/package.json` (asserts `0.105.0`), removes `ICODE_FROM_VERSION`, uses `nextVersion = 0.106.0` for stage/apply and `failingVersion = 0.107.0` for failed-apply rollback (assertions updated for all slots/paths/status/rollback), and uses `nextVersion` for restricted-update policy.
   - `run-legacy-downgrade.mjs` keeps the v0.102 host v15/API v11 profile path with `ICODE_FROM_VERSION=0.102.0` for simulation, asserts upgrade target `0.105.0`, downgrade to `0.102.0` still cross-architecture, and restoration to host v15/API v11.
   - New `run-official-v104-downgrade.mjs`: seeds a real current profile, synthesizes the official v0.104.0 profile shape (host schema v16 with `bots.avatar_sprite`/`avatar_accent`; API schema v13 with `bot_group_members.avatar_sprite`/`avatar_accent`, no `hosts.protocol`; no continuity marker; existing Bot/member rows), launches the packaged **0.105.0** Electron **without** `ICODE_FROM_VERSION`, and verifies default continuity + summar/ack + downgrade guard + restore. **The official v0.104.0 packaged app binary was not run in this environment; only the official v0.104.0 schema/profile shape was synthesized and the restored schema was verified compatible.** Do not read this as “launched v0.104.0 app”.
6. **Go tests** updated for 0.105 baseline/0.106 next/0.107 failing candidate, new floor/default assertions, and API test versions (203/1261 renderer and 116 Playwright tests unchanged in behavior).

## 2. Schema / migration summary (unchanged by release-prep)

- API DB final schema **v14**: `v12` Group Chat contract → `v13` master Bot Identity (`bot_group_members.avatar_sprite`/`avatar_accent`) → `v14` continuity (`hosts.protocol INTEGER NOT NULL DEFAULT 2`); v14 heals unreleased feature-branch v13 profiles.
- host.db final schema **v17**: `v15` Group Chat/workspace → `v16` master Bot Identity (`bots.avatar_sprite`/`avatar_accent`) → `v17` continuity (`session_owner_runtime` table/index); v17 heals unreleased feature-branch v16 profiles.
- Migration pre-backup prefix is `backups/host.db.pre-v17.<ts>.db` + `migration.json` (toVersion 17, keeps latest 3).
- `downgrade-prepare` restores the pre-continuity backup: official v0.104.0 profile → host v16 / API v13 (no `hosts.protocol`); v0.102 profile → host v15 / API v11.
- API host protocol remains v3 / legacy v2 / range [2,3] with additive Bot Identity DTO fields; frozen daemon protocol remains v1 (no protocol changes in release-prep).

## 3. Commands and actual results (final tree)

All logs are under `verification/upgrade-continuity/raw/`.

| # | Command | Result | Evidence |
| --- | --- | --- | --- |
| 1 | `cd server && gofmt -l .` | PASS, no output | `raw/cross-compile.log` |
| 2 | `cd server && go vet ./...` | PASS, exit 0 (`VET=0`) | `raw/cross-compile.log` |
| 3 | `cd server && go test -count=1 ./...` | PASS, exit 0, 37 `ok` packages, 1m2.693s | `raw/go-test.log` |
| 4 | `cd server && go test -race -count=1 ./...` | PASS, exit 0, 37 `ok` packages, 1m31.492s | `raw/go-test-race.log` |
| 5 | `cd desktop/renderer && npx tsc --noEmit` | PASS, exit 0 | `raw/tsc.log` |
| 6 | `cd desktop/renderer && npx vitest run` | PASS, 203 files / 1261 tests, 25.61s | `raw/vitest.log` |
| 7 | `node scripts/check-ui-boundaries.mjs` | PASS, `UI boundaries OK` | `raw/ui-boundaries.log` |
| 8 | `cd desktop/renderer && npx playwright test --reporter=list,json` | PASS, 116 passed, 5.3m | `raw/playwright.log`, `raw/playwright-results.json` (an earlier full run hit one transient `group-chat-concepts` web-server socket reset; that test passed alone 1/1 and the full clean rerun passed 116/116) |
| 9 | `cd mobile && pnpm typecheck && pnpm test` | PASS, typecheck exit 0; 12 files / 45 tests | `raw/mobile-typecheck.log`, `raw/mobile-test.log` |
| 10 | `node --test desktop/*.test.cjs` | PASS, 26 tests / 26 pass | `raw/desktop-node-tests.log` |
| 11 | `node desktop/scripts/package.cjs --platform linux --arch x64` | PASS, exit 0; runtime manifest version `0.105.0` | `raw/package-build.log` |
| 12 | `node verification/upgrade-continuity/run-legacy-downgrade.mjs` | PASS 4/4 (09:07:20.764Z–09:07:40.137Z): v0.102 host v15/API v11 → 0.105.0; pre-v17 backup check; downgrade restores v15/v11; 3 video frames | `raw/legacy-run.log`, `raw/legacy-run.json`, `raw/legacy-electron-main.log`, `raw/legacy-audit.jsonl`, `raw/seed-electron-main.log`, `screenshots/10-first-boot-summary.png`, `video/legacy-downgrade.webm` |
| 13 | `node verification/upgrade-continuity/run-official-v104-downgrade.mjs` | PASS 4/4 (09:07:41.380Z–09:07:58.455Z): synthesized official v0.104 profile (host v16/API v13) → default 0.104.0→0.105.0; host v16→v17/API v13→v14; bot/member sprite+accent preserved; `hosts.protocol` default 2; pre-v17 backup fromVersion 16; pre-continuity backup v16/v13; UI summary/ack; `downgrade-check(target=0.104.0)` blocked with required Stop & Quit + downgrade-prepare; Stop & Quit + prepare restores host v16/API v13, clears marker, writes downgrade manifest/pre-downgrade backup; 3 video frames | `raw/official-v104-run.log`, `raw/official-v104-run.json`, `raw/official-v104-electron-main.log`, `raw/official-v104-audit.jsonl`, `raw/official-v104-runtime-sessiond-*.log`, `raw/seed-official-v104-electron-main.log`, `screenshots/11-official-v104-first-boot-summary.png`, `video/official-v104-upgrade.webm` |
| 14 | `node verification/upgrade-continuity/run-electron-continuity.mjs` | PASS 9/9 (09:07:59.787Z–09:08:56.124Z): packaged 0.105.0 staging; API restart terminal reconnect; host handover; stage/apply 0.106.0 (old 0.105 slot survives, new 0.106 slot serves new sessions); restricted security update; Bot Chat/Group Chat real bridge; failed 0.107.0 apply rolls back to 0.106.0 preserving terminal; 38 video frames | `raw/electron-run.log`, `raw/electron-run.json`, `raw/electron-main.log`, `raw/electron-console.log`, `raw/fake-pi.log`, `raw/api-0.105.0.log`, `raw/api-0.106.0.log`, `raw/api-0.107.0.log`, `raw/host-0.105.0.log`, `raw/host-0.106.0.log`, `raw/runtime-sessiond-*.log`, `raw/manager.log`, `raw/audit.jsonl`, `screenshots/01..09-*.png`, `video/electron-continuity.webm` |
| 15 | `GOOS=windows GOARCH=amd64 go build ./...`; `GOOS=darwin GOARCH=arm64/amd64 go build ./...`; key-package `go test -c` (runtime/localipc/sessiond/ptyx/wslbridge/host/hostdata/api/runtimectl/continuity/icode-runtime/icodelet; 24 windows/darwin compiles) | PASS, all build constants 0; 24/24 test compiles OK | `raw/cross-compile.log` |

Artifacts: 11 screenshots all **2560×1440** (`screenshots/01-workbench-fresh.png` … `11-official-v104-first-boot-summary.png`); videos `video/electron-continuity.webm` (38 frames, 51,002 bytes), `video/legacy-downgrade.webm` (3 frames, 16,772 bytes), `video/official-v104-upgrade.webm` (3 frames, 11,390 bytes). No runtime/slot/Electron processes from this worktree remained after final runs.

## 4. W1–W16 / S1–S6 status after release-prep

| ID | Status | Current release-prep note |
| --- | --- | --- |
| W1 Protocol/contracts/DB | DONE | Frozen daemon v1; API v3/legacy v2 range [2,3]; final API schema v14 / hostdata v17; v0.105 release-prep changed no protocol/schema beyond version/floor/default. |
| W2 runtime/manager | DONE | Runtime slots/manager/launcher/on-demand/optional login start; package version 0.105.0; floor 0.105.0; default FromVersion 0.104.0; stopping guard prevents control races during Stop & Quit teardown. |
| W3 session owner PTY/ConPTY/stream/lease/guard | DONE (macOS crash cleanup best-effort) | Unchanged; Go tests/race pass. |
| W4 session owner chat | DONE (real Pi fixture; other harnesses not individually run) | Unchanged; real bridge Bot/Group Chat continuity passes on 0.105.0. |
| W5 host.db single writer/migration/backup | DONE | v15→v16→v17 unified chain; pre-v17 backups; official v0.104 v16/v13 and v0.102 v15/v11 migration paths verified. |
| W6 host multi-slot/handover/adopt/ack/rollback/crash/storage-move | DONE | Unchanged; 0.105→0.106 slot coexistence/rollback verified. |
| W7 API restart/reconnect/UI/protocol/meta/downgrade guard | DONE | Floor 0.105.0; default/meta/tests updated; renderer 1261 vitest / 116 Playwright; out-of-window dedicated UI prompt still not implemented. |
| W8 update staging/verification/restricted security update/rollback | DONE (real auto-updater feed not run) | Electron 0.106 apply, restricted update and 0.107 failed-apply rollback pass. |
| W9 first upgrade/marker/backup/summary/downgrade-prepare | DONE (synthetic v0.102 and official v0.104 profiles; no old installer binaries) | v0.102 host v15/API v11 flow 4/4; new official v0.104 host v16/API v13 flow 4/4 with default `fromVersion=0.104.0`→`toVersion=0.105.0`; downgrade restores v16/v13 (or v15/v11). |
| W10 WSL | PARTIAL (Linux simulation PASS; Windows/WSL2 blocked; bridge desktop-owned) | Unchanged; ENV-BLOCKED for real Windows/WSL2 T-WSL-01..07. |
| W11 remote host mode/CLI/API opt-in | DONE (local second data dir simulation) | Remote host-mode Go E2E updated to 0.105 baseline/0.106/0.107 and passes. |
| W12 Windows | CODE/CONFIG DONE, RUNTIME ENV-BLOCKED | Cross-compile/test-compile only; no Windows runtime. |
| W13 macOS | CODE/CONFIG DONE, RUNTIME ENV-BLOCKED | Cross-compile/test-compile only; no Apple creds/macOS runtime. |
| W14 Linux | DONE for unpacked Linux (installer formats not built) | Linux unpacked 0.105.0 package built and exercised end-to-end; AppImage/deb/rpm/noexec/systemd login not executed. |
| W15 security/observability | DONE (validation gaps) | Unchanged; spool-overflow trigger/log secret scan automation still absent. |
| W16 tests/evidence | DONE (Linux real Electron; remote CI not added) | New official-v0.104 script + 11 screenshots/3 videos/raw logs; Go/race/renderer/Playwright/mobile/desktop/cross-compile complete. |
| S1–S6 | S1/S2(Linux)/S6 done; S3 blocked; S4 partial; S5 blocked | No new platform execution; all environment blockers remain ENV-BLOCKED. |

## 5. Compatibility notes (v0.105.0)

1. **Official v0.104.0 is cross-architecture**: because v0.104.0 lacks continuity, the architecture floor is `0.105.0`. `downgrade-check` blocks target `0.104.0` while sessions are live and always requires `stop-and-quit` + `downgrade-prepare`; `downgrade-prepare` restores the backed-up official v0.104.0 host v16/API v13 schema (or v0.102 host v15/API v11). Silent downgrade is rejected.
2. **Packaged default**: normal 0.105.0 startup defaults `fromVersion=0.104.0` → `toVersion=0.105.0` without `ICODE_FROM_VERSION`; fresh profiles record `FromVersion="fresh"` and show no summary. `ICODE_FROM_VERSION` must not be set in production launch; legacy script sets it only to simulate v0.102.
3. **Schema chain**: host v15→v16 (Bot Identity)→v17 (continuity); API v11/v12→v13 (Bot Identity)→v14 (`hosts.protocol`). Bot Identity rows survive migration and downgrade backup/restore; pre-v17 backup metadata toVersion=17; official v0.104 profile restore yields exactly v16/v13 (no protocol column), v0.102 restore yields v15/v11.
4. **Protocol**: daemon core v1 frozen; API host protocol range [2,3] and legacy v2 unchanged; Bot Identity fields optional. No release-prep protocol changes.
5. **Control race hardening**: after Stop & Quit the manager rejects new control operations while stopping; CLI falls back to direct state operations, so `downgrade-check`/`downgrade-prepare` cannot race a dying manager mid-restore (verified by both legacy and official v0.104 scripts).
6. **CHANGELOG/tag**: `## [0.104.0] - 2026-12-30` unchanged, tag `v0.104.0` unchanged; release-prep adds `## [0.105.0] - 2026-12-30`. No push/PR/merge/tag/release.

## 6. Environment blockers / not executed (ENV-BLOCKED, not PASS)

1. **Windows real runtime**: no Windows host/display/cert — real NSIS update/file locks, ConPTY Job object, named pipes/DACL/peer, `schtasks`, Authenticode verification, Windows Electron continuity, real WSL2 network/TLS tests not executed (cross-compile/test-compile only).
2. **macOS real runtime**: no macOS host, Apple Team ID/Developer ID certs or notarization credentials — codesign/notarytool/spctl, TCC, LaunchAgent, real macOS Electron/PTY not executed (cross-compile/test-compile only).
3. **WSL2**: no real Windows+WSL2 environment; `desktop/wsl-manager.cjs` still owns `wsl-bridge` processes (guest host detached); T-WSL-01..07 real tunnel/guest-host upgrade/old-guest confirmation not executed.
4. **Official v0.104.0 packaged app binary**: not available/run; only its exact DB schema/profile shape (host v16/API v13) was synthesized and migration/restore compatibility verified. Do not report “official v0.104 app launched”.
5. **Old WSL/remote confirmation UI**, **real electron-updater feed install** (NSIS/AppImage/dmg), **Linux AppImage/deb/rpm installers**, real systemd/XDG login or noexec mount, spool-overflow automation, log secret scanning, non-Pi harness continuity, real remote service templates, out-of-window UI prompt remain unexecuted/ENV-BLOCKED.

## 7. Reproduce

```sh
cd /home/olive/.icode/worktrees/f0914a6e1c8e/repo_af0d7e50-a9a3-4761-9a56-d66d11377ee5/wt_d006ed541fb0e56082b1950d4b05c743
export PATH=/home/olive/.nvm/versions/node/v24.15.0/bin:$PATH
node desktop/scripts/package.cjs --platform linux --arch x64
node verification/upgrade-continuity/run-legacy-downgrade.mjs
node verification/upgrade-continuity/run-official-v104-downgrade.mjs
node verification/upgrade-continuity/run-electron-continuity.mjs
cd server && gofmt -l . && go vet ./... && go test -count=1 ./... && go test -race -count=1 ./...
cd ../desktop/renderer && npx tsc --noEmit && npx vitest run
cd ../.. && node scripts/check-ui-boundaries.mjs && node --test desktop/*.test.cjs
cd desktop/renderer && PLAYWRIGHT_JSON_OUTPUT_NAME=/tmp/playwright.json npx playwright test --reporter=list,json
cd ../../mobile && pnpm typecheck && pnpm test
```

## 8. v0.105.0 platform CI fix (fix/v0.105-ci-platform)

After the v0.105.0 release-prep merge was pushed to `master` at
`e542304ac2a6d402c04d4a4a0b94b2450c62c6c3`, master CI run
[52719591445](https://github.com/icodehq/icode-workbench/actions/runs/52719591445)
completed with **failure** and the release was stopped before tagging.

| Job | Result | Details |
| --- | --- | --- |
| Desktop shell checks | success | — |
| Go (Linux) | success | — |
| Go (macOS x64) | **failure** | `localipc` socket path too long (`bind: invalid argument`), `runtime` unsigned synthetic test payload, `continuity` manager socket failures |
| Go (macOS arm64) | **failure** | same macOS failures as x64 |
| Mobile (Expo) | success | — |
| Desktop renderer | **failure** | `ChatSessionPane.test.tsx` focus race (1 of 1261 tests) |
| Go (Windows) | **failure** | `localipc` double pipe mapping (sessiond dial), `schtasks /TR` > 261 chars (runtime) |
| Mobile package (iOS) | cancelled | runner queue cancellation; not treated as a code regression |
| Mobile package (Android) | success | — |
| Desktop package (Windows x64) | skipped | upstream failures |
| Desktop package (Linux x64) | skipped | upstream failures |
| Desktop package (macOS matrix) | skipped | upstream failures |
| Update E2E (Windows) | skipped | upstream failures |

Root causes and fixes in `fix/v0.105-ci-platform` (based on `e542304`):

1. **Windows named-pipe double mapping (production bug).**
   `localipc.Path()` replaced characters in an already-mapped
   `\\.\pipe\icode-...` endpoint and prefixed it again, producing
   `\\.\pipe\icode---.-pipe-...`. `Path()` now normalizes an existing
   `\\.\pipe\` prefix idempotently while still mapping logical names. Running
   the Windows sessiond tests then exposed a second production bug: named
   pipe handles opened synchronously serialized pending `ReadFile`/`WriteFile`
   calls, deadlocking the full-duplex JSON-RPC handshake. `localipc_windows.go`
   now creates/listens/dials pipes with `FILE_FLAG_OVERLAPPED` and waits for
   `ConnectNamedPipe` via `GetOverlappedResult`. Added
   `localipc_windows_test.go` covering idempotent `Path()`, raw-logical and
   mapped-endpoint `Listen`/`Dial` combinations, and bidirectional data
   exchange. Also fixed `activity.Prepare` so a nil `Env` keeps inheriting the
   host environment after activity variables are added (an explicit empty
   `Env` still runs with no inherited variables), and made the sessiond
   Windows integration tests use absolute helper executables and
   platform-appropriate shells. `HostControl` Windows tests pass unchanged
   against the fixed pipe path.
2. **macOS Unix socket path length.** `runtime.Paths.ManagerSocket()` now
   falls back to a deterministic per-user short path
   `os.TempDir()/icode-rt-<uid>/<hash-of-RuntimeRoot>.sock` when
   `<runtimeRoot>/state/manager.sock` exceeds the 100-byte safety limit, so
   manager and CLI resolve the same path and `localipc.Listen` creates the
   directory `0700`. `localipc_test.go` uses a short temp socket directory;
   `TestManagerSocketFallbackForLongRuntimeRoot` verifies the long-root
   fallback, CLI/manager agreement, directory mode, and real listen/dial on
   Linux. Continuity manager socket failures are resolved by this fallback.
3. **macOS test and dev packaging signatures.** `runtime_test.go`'s synthetic
   `tool` payload and the continuity harness's `go build` binaries are
   ad-hoc signed (`codesign --force --sign - --identifier dev.icode.runtime`)
   on macOS before staging; production `VerifyPlatformSignature` is not
   relaxed. `desktop/scripts/package.cjs` ad-hoc signs the packaged runtime
   helpers when no Developer ID is configured (still requiring a real identity
   when `ICODE_RELEASE=1`) and now passes `--sign <identity>` for real signing;
   signing remains before manifest hashing so hashes cover signed bytes.
4. **Windows login-start long path.** `runtime/autostart.go` now writes a
   UTF-16LE Task Scheduler XML definition and calls
   `schtasks.exe /Create /TN ... /XML ... /F` instead of `/TR`, keeping the
   current-user `ONLOGON` trigger, interactive-token principal and
   enable/query/disable behavior. `TestLoginStartDefaultsOffAndToggles`
   constructs a launcher+profile+runtime command longer than 261 characters on
   Windows; `TestWindowsLoginTaskXMLQuotesLongCommand` validates XML
   structure/quoting/escaping and UTF-16LE BOM.
5. **Renderer autofocus race.** `useSessionChatComposer` now checks
   `document.activeElement` before the initial 30 ms autofocus and skips
   focusing if another control already has focus, so Escape returning focus to
   the background-task dock toggle is preserved. Added a deterministic
   fake-timer regression test in `ChatSessionPane.test.tsx`; it fails without
   the guard and the full `ChatSessionPane` file passed 5 consecutive runs.

Local validation on `fix/v0.105-ci-platform` (Linux; before fix-branch CI):

- `gofmt -l .` clean; `go vet ./...`; `go test -count=1 ./...` and
  `go test -race -count=1 ./...` all pass.
- Windows (`GOOS=windows GOARCH=amd64`) and Darwin (`GOOS=darwin
  GOARCH=amd64/arm64`) `go vet ./...`, `go build ./...` and key-package
  `go test -c` pass. Windows test binaries for `localipc`, `sessiond`,
  `runtime` (including long-path login task XML), `activity` and `host` pass
  locally via WSL Windows interop.
- Renderer: `npx tsc --noEmit`; `npx vitest run` (203 files / 1262 tests);
  `ChatSessionPane.test.tsx` 64/64 repeated 5x; `node
  scripts/check-ui-boundaries.mjs`; full Playwright 116/116 passed.
- Desktop shell syntax/identity checks and 22 Node tests pass; Linux unpacked
  `0.105.0` packaging rebuilt; `run-electron-continuity.mjs` 9/9,
  `run-legacy-downgrade.mjs` 4/4 and `run-official-v104-downgrade.mjs` 4/4
  all passed locally. The tracked evidence files under `raw/`, `screenshots/`
  and `video/` remain the `e542304` release-prep set; branch/master/release CI
  results for the fix are recorded in the release run report.

Section 6 ENV-BLOCKED items remain ENV-BLOCKED: real Windows Authenticode
signing (no certificate configured), macOS Developer ID signing/notarization
and TCC/LaunchAgent runtime checks, real WSL2, official v0.104 app binary,
real electron-updater feed, Linux installer formats and systemd/XDG/noexec
checks were not promoted to PASS by this CI fix.

### Intermediate fix-branch CI feedback

The first fix-branch CI run (52729015911) confirmed success for Desktop
renderer, Desktop shell checks, Go Linux, Go macOS arm64, Desktop package
Windows and Update E2E (Windows), but still reported two failures:

1. **Go (macOS x64), `TestRuntimeChatContinuityAcrossHandoverAndAPIRestart`:**
   a history snapshot could briefly contain a pending permission request while
   the turn row was still `streaming`, because `RecordRequest` ran before
   `setChatTurnState(..., "waiting_input")`. Both permission and question
   handlers now set the turn state first, so any snapshot seeing the pending
   request also sees `waiting_input`. No test assertion was weakened.
2. **Go (Windows), `TestTerminalSurvivesHostReconnectAndStop`:** waiting only
   3 seconds for the first `TICK` output was too tight when the test used
   PowerShell startup on a loaded runner. The Windows sessiond test commands
   now use `cmd.exe` with immediate `echo TICK` followed by a 30-second ping
   keepalive (and equivalent idle/lease commands), keeping the same test
   assertions.

Both fixes were committed and a second fix-branch CI run (52731631141, with
`update_e2e=true`) was dispatched. On that run Go (Windows), Go (macOS arm64),
Go (Linux), Desktop renderer, Desktop shell checks, Desktop package Windows and
Update E2E (Windows) were green, while Go (macOS x64) still failed with a
**test cleanup race** in `TestDaemonAuthAndProtocolNegotiation`: an exiting
terminal's `waitExit` could call `writeRegistry()` after `shutdown()` removed
`sessiond/slots/slot_test.json`, recreating the file while `t.TempDir()`
cleaned the directory. `Daemon.writeRegistry()` now serializes with shutdown
under `registryMu` and returns without writing after shutdown starts; added
`TestWriteRegistryDoesNotRecreateFileAfterShutdown`. A fresh branch CI run was
dispatched after committing this fix; the final branch/master/Release outcomes
are recorded in the release run report. Local reruns after these changes:
`go test` and race tests pass; Windows `sessiond` tests pass locally through
WSL Windows interop with the `cmd.exe` commands.
