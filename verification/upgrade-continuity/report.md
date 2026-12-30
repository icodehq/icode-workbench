# iCode upgrade-continuity verification report (v0.104.0 merge sync)

Date: 2026-12-30
Branch: `feature/session-daemon`
Repo: `/home/olive/.icode/worktrees/f0914a6e1c8e/repo_af0d7e50-a9a3-4761-9a56-d66d11377ee5/wt_d006ed541fb0e56082b1950d4b05c743`

## 0. Git / merge state

- Baseline docs: `484aa55` (v0.102.0); earlier master sync `64cbb27` (v0.103.0) merged at `dbf159a`; original continuity implementation `c1e0583`.
- `git fetch origin` confirmed `origin/master == 341314c23716babddb041f8ce2836536322430d6` (`chore(release): v0.104.0`; includes v0.103.0 Group Chat unification, v0.103.1 Chat file path fix, v0.104.0 Bot Identity Prompt Sprites).
- **Merge commit**: `4c4e6b4f1d556666cd13fd2a47a9ce6933fa5484` — `merge: sync origin/master (v0.104.0) into feature/session-daemon` (merge commit, no rebase, no history rewrite).
- **Final commit**: the commit containing this report (final HEAD on `feature/session-daemon`; merge commit followed by schema-merge tests/script/documentation/evidence updates). Version is `0.104.0` from the master merge; not bumped, `CHANGELOG.md` release section not edited manually. Nothing pushed, merged to master, tagged or published.

## 1. Schema / protocol conflict resolution (summary)

Both sides used hostdata v16 and API v13:

| Side | API DB | host.db |
| --- | --- | --- |
| feature/session-daemon before sync | v13 = `hosts.protocol` | v16 = `session_owner_runtime` table/index |
| origin/master v0.104.0 | v13 = Bot Identity (`bot_group_members.avatar_sprite/avatar_accent`) | v16 = Bot Identity (`bots.avatar_sprite/avatar_accent`) |

**Unified sequential chain (implemented):**

- API DB final `schemaVersion = 14`: `v1..v12` (existing, v11 = v0.102, v12 = Group Chat contract) → **v13** (master Bot Identity: `bot_group_members.avatar_sprite`, `avatar_accent`) → **v14** (continuity: `hosts.protocol INTEGER NOT NULL DEFAULT 2`). `migrateV14` conditionally adds missing Bot Identity columns to heal an unreleased feature-branch v13 profile, preserves an existing `protocol` value, and sets `user_version = 14`.
- host.db final `schemaVersion = 17`: `v1..v15` (v15 = v0.102 Group Chat/workspace) → **v16** (master Bot Identity: `bots.avatar_sprite`, `avatar_accent`) → **v17** (continuity: `session_owner_runtime` table + index, `IF NOT EXISTS`). `migrateV17` conditionally adds missing Bot Identity columns to heal an unreleased feature-branch v16 profile.
- Opening a real v0.102-style profile (hostdata v15 + API v11) applies v15→v16→v17 and v11→v12→v13→v14 in a single open; both feature sets are present.
- Pre-migration hostdata backup prefix is now `backups/host.db.pre-v17.<ts>.db` with `migration.json` (`fromVersion` 15 or 16, `toVersion` 17), keeping latest 3.
- `downgrade-prepare` still restores the pre-continuity backup: host.db v15 (no avatar columns, no owner-runtime table) and API DB v11 (no avatar/protocol columns).
- Protocol: API host protocol range remains v3 / legacy v2 / range [2,3]; master Bot Identity added only optional JSON fields (`avatarSprite`/`avatarAccent`) to Bot DTOs and no protocol bump was needed. Daemon core remains frozen at v1; no continuity protocol change.
- New tests: `server/internal/api/store_migration_test.go` (`TestSchemaV14MigratesMasterV13BotIdentityProfile`, `TestSchemaV14HealsFeatureV13ProtocolProfileWithBotIdentityColumns`, `TestSchemaV11V0102ProfileMigratesToV14WithBothFeatures`) and `server/internal/hostdata/schema_merge_test.go` (v15→v17, master v16→v17, feature v16→v17, Bot Identity/OwnerRuntime preservation), plus the existing Bot Identity tests.

## 2. Commands and actual results (final merged tree)

All commands were run after resolving conflicts/committing the merge; logs are under `verification/upgrade-continuity/raw/`.

| # | Command | Result | Evidence |
| --- | --- | --- | --- |
| 1 | `cd server && gofmt -l .` | PASS, no unformatted files | `raw/cross-compile.log` (gofmt section) |
| 2 | `cd server && go vet ./...` | PASS, exit 0 (`VET=0`) | `raw/cross-compile.log` |
| 3 | `cd server && go test -count=1 ./...` | PASS, exit 0, 37 `ok` packages, wall 59.777s | `raw/go-test.log` |
| 4 | `cd server && go test -race -count=1 ./...` | PASS, exit 0, 37 `ok` packages, wall 1m13.916s | `raw/go-test-race.log` |
| 5 | `cd desktop/renderer && npx tsc --noEmit` | PASS, exit 0 | `raw/tsc.log` |
| 6 | `cd desktop/renderer && npx vitest run` | PASS, 203 files / 1261 tests, 21.58s | `raw/vitest.log` |
| 7 | `node scripts/check-ui-boundaries.mjs` | PASS, `UI boundaries OK` | `raw/ui-boundaries.log` |
| 8 | `cd desktop/renderer && npx playwright test --reporter=list,json` | PASS, 116 passed, wall 3.2m | `raw/playwright.log`, `raw/playwright-results.json` |
| 9 | `cd mobile && pnpm typecheck` / `pnpm test` | PASS, exit 0; 12 files / 45 tests, 0.317s | `raw/mobile-typecheck.log`, `raw/mobile-test.log` |
| 10 | `node --test desktop/*.test.cjs` | PASS, 26 tests, 26 pass | `raw/desktop-node-tests.log` |
| 11 | `node desktop/scripts/package.cjs --platform linux --arch x64` | PASS, exit 0; manifest version `0.104.0` | `raw/package-build.log` |
| 12 | `node verification/upgrade-continuity/run-legacy-downgrade.mjs` | PASS 4/4; host v15→17 + API v11→14 schema/migration backup checks; downgrade restores host v15/API v11; 3 video frames | `raw/legacy-run.log`, `raw/legacy-run.json`, `raw/legacy-electron-main.log`, `raw/legacy-audit.jsonl`, `raw/seed-electron-main.log`, `screenshots/10-first-boot-summary.png`, `video/legacy-downgrade.webm` |
| 13 | `node verification/upgrade-continuity/run-electron-continuity.mjs` | PASS 9/9; screenshots 01–09; 38 video frames | `raw/electron-run.log`, `raw/electron-run.json`, `raw/electron-main.log`, `raw/electron-console.log`, `raw/fake-pi.log`, `raw/api-0.104.0.log`, `raw/api-0.105.0.log`, `raw/host-0.104.0.log`, `raw/host-0.105.0.log`, `raw/runtime-sessiond-sd_0_104_0_*.log`, `raw/runtime-sessiond-sd_0_105_0_*.log`, `raw/manager.log`, `raw/audit.jsonl`, `screenshots/01..09-*.png`, `video/electron-continuity.webm` |
| 14 | `GOOS=windows GOARCH=amd64 go build ./...`; `GOOS=darwin GOARCH=arm64/amd64 go build ./...`; key-package `go test -c` for windows/darwin (`runtime/localipc/sessiond/ptyx/wslbridge/host/hostdata/api/runtimectl/continuity/icode-runtime/icodelet`) | PASS, all build constants 0 and test compiles OK | `raw/cross-compile.log` |

Artifacts: 10 screenshots all **2560×1440** (`screenshots/01-workbench-fresh.png` … `10-first-boot-summary.png`); videos `video/electron-continuity.webm` (38 frames, 47,763 bytes, encoded 08:28:39Z), `video/legacy-downgrade.webm` (3 frames, 16,884 bytes, encoded 08:27:39Z). Real Electron run passed 08:27:39.735Z–08:28:34.925Z; legacy run passed 08:27:20.796Z–08:27:38.731Z. No runtime/slot/Electron processes remained after final runs.

## 3. W1–W16 / S1–S6 status after v0.104.0 merge

| ID | Status | Actual implementation / verification / limitations |
| --- | --- | --- |
| W1 Protocol/contracts/DB | DONE | Frozen daemon core v1 (`sessiond/protocol.go`); API v3/legacy v2 range [2,3] with master additive Bot Identity DTO fields; merged API schema **v14** (v13 Bot Identity + v14 `hosts.protocol`); hostdata **v17** (v16 Bot Identity + v17 `session_owner_runtime`). `go test ./internal/protocol ./internal/api ./internal/hostdata ./internal/runtime`. |
| W2 runtime/manager | DONE | `internal/runtime/*`, `internal/runtimectl/*`, `cmd/icode-runtime`, `localipc`; detached manager/version slots/pins/GC/rollback/TLS/endpoint/on-demand/optional login-start; package version 0.104.0; manager permits target == own version and rejects other `<0.104.0` targets with Stop & Quit + downgrade-prepare guidance. |
| W3 session owner PTY/ConPTY/stream/lease/guard | DONE (macOS crash cleanup best-effort) | `sessiond` PTY/ConPTY/scrollback/seq/lease; lease released on owning host disconnect; Linux cgroup v2/process group, Windows Job Object code cross-compiled, macOS PGID best-effort. `sessiond` integration tests + host crash repeat tests. |
| W4 session owner chat | DONE (real Pi fixture; other harnesses not individually run) | daemon chat/bridge/turn/request/queue/permission/commands/spool/ack/quota; real Node bridge + `fixtures/fake-pi`; Electron Bot Chat + merged Group Chat handover tests passed with master Group Chat contract/Bot Identity. |
| W5 host.db single writer/migration/backup/reconciliation | DONE | hostdata v17 chain v15→v16 (Bot Identity)→v17 (owner runtime); pre-v17 backup + migration.json keep 3; owner recovery/queue/activity projection; new merged-schema tests plus existing hostdata suite. |
| W6 host multi-slot/handover/adopt/commit/rollback/crash/storage-move | DONE | `host/{sessiond_owner,control,agent,handlers,upgrade,storage_handlers}`; persistent listener; quiesce→handover→adopt→commit, two-phase ack, host/manager crash adoption, storage move, Stop & Quit graceful session finalization; continuity E2E tests. |
| W7 API restart/reconnect/UI recovery/protocol range/meta/downgrade guard | DONE | API schema v14 + `/v1/meta`/`/v1/continuity`/update policy/`host.upgrade`; renderer/terminal reconnect; Playwright 116 and vitest 1261 pass; Electron API restart terminal reconnect passes. Out-of-window dedicated UI prompt still not implemented (row preserved, protocol rejection). |
| W8 update staging/verification/state machine/restricted security update/rollback | DONE (real auto-updater feed install not run) | runtime stage/manifest/hash/signature/rollback/apply; mandatory update restricted mode never silently stops sessions; Settings/IPC; Electron 0.105 apply, old slot survival/new slot new session, restricted update, failure rollback pass. |
| W9 first v0.102 migration/marker/backup/summary/downgrade-prepare | DONE (synthetic v15 host + API v11 profile; no real v0.102 installer) | Legacy script now creates true host schema v15 + API schema v11 (drops avatar/owner/protocol columns), launches real packaged v0.104.0 Electron; verifies host v15→v17 and API v11→v14 both retain Bot Identity + continuity columns, `pre-v17` backup/migration.json, first-boot summary/ack, live session downgrade block, silent 0.102.0 apply rejection, Stop & Quit, and `downgrade-prepare` restoring host v15 / API v11 / `downgrade.json` / cleared continuity marker. |
| W10 WSL | PARTIAL (Linux simulation PASS; Windows/WSL2 blocked; bridge supervision still desktop-owned) | detached `icodelet wsl-host`, persistent listener, guest runtime staging, stable Bot API proxy port, dynamic endpoint reconnect, guest daemon slots; `TestWSLGuestHostIndependentReconnect` + netproxy dynamic test pass; Windows cross-compile passes. `desktop/wsl-manager.cjs` still spawns/owns per-distro `wsl-bridge`; no real Windows/WSL2 T-WSL-01..07. |
| W11 remote host mode/CLI/API opt-in | DONE (local second data dir simulation) | HostMode manager, `remote-runtime.json` opt-in, `host.upgrade` API, service templates; `TestRemoteHostModeUpgradeAndOptInRequest` passes; real remote service templates not run; out-of-window UI prompt/old-remote confirmation UI not implemented. |
| W12 Windows | CODE/CONFIG DONE, RUNTIME ENV-BLOCKED | ConPTY Job, named pipes owner-only DACL, Authenticode verification, schtasks login task, real Node/runtimeRoot packaging, NSIS config; Windows `go build ./...` + key `go test -c` compile pass. No Windows host: real NSIS update/file-lock, ConPTY Job, DACL/peer, schtasks, Authenticode and Windows Electron not executed. |
| W13 macOS | CODE/CONFIG DONE, RUNTIME ENV-BLOCKED | Frozen helper id `dev.icode.runtime`, codesign verification, LaunchAgent, hardenedRuntime/notarize/entitlements config; darwin cross-compile/test compile pass. No Apple Team ID/certs/notary or macOS host: codesign/notarytool/spctl, TCC persistence, LaunchAgent login, real macOS Electron/PTY not executed. |
| W14 Linux | DONE for unpacked Linux (installer formats not built) | Linux unpacked package built and run end-to-end; systemd user/XDG autostart unit test (default off), XDG socket/0600/0700/SO_PEERCRED, launcher. AppImage/deb/rpm not built; no real noexec/systemd login test. |
| W15 security/observability | DONE (validation gaps remain) | localipc perms/peer UID/Windows DACL, token/secret 0600, stage SHA/path traversal/symlink/signature verification, GC confinement, audit, spool quota/trim/lease release/stale slot cleanup; no automated spool-overflow trigger or secret-scan test. |
| W16 tests/evidence | DONE (Linux real Electron; remote CI not added) | New Go tests incl. merged schema migration chain, continuity E2E, API/host/runtime/sessiond/localipc; real packaged Electron/legacy scripts; raw logs/screenshots/videos/report. |
| S1–S6 | S1/S2(Linux)/S6 done; S3 blocked; S4 partial; S5 blocked | S1 frozen daemon protocol + multi-slot E2E; S2 real PTY/bridge/activity ownership + Linux guards, Windows/macOS crash cleanup only code/cross-compile; S3 Windows NSIS/file-lock blocked; S4 WSL guest host Linux simulation pass, Windows/WSL2 real tunnel blocked; S5 macOS signing/TCC blocked; S6 backup/rollback/spool replay/legacy v15+API v11 restore verified. |

## 4. Compatibility notes after merging v0.104.0

1. **Version/schema divergence from official v0.104.0**: official master v0.104.0 uses hostdata v16/API v13 without continuity; this merged build is also version `0.104.0` (not bumped) but uses hostdata v17/API v14. Manually downgrading to the official v0.104.0 (no continuity) is not a silent success: its hostdata/API stores will fail with `ErrSchemaNewer` when opening v17/v14 databases. Managed cross-architecture downgrade below the 0.104.0 floor still requires Stop & Quit + `downgrade-prepare`; `downgrade-prepare` restores host v15/API v11.
2. **Migration order/backups**: hostdata migrates v15→v16 (Bot Identity)→v17 (continuity); API migrates v11/v12→v13 (Bot Identity)→v14 (`hosts.protocol`). Hostdata pre-migration backup prefix is now `host.db.pre-v17.` (not `pre-v16.`); `migration.json.toVersion = 17`. Existing `pre-v16` backups are not deleted by the new backup rotation except when matching the old prefix; GC keeps at most 3 of the current `pre-v17` backups.
3. **Pre-release feature-branch profiles**: unreleased `feature/session-daemon` v16 (hostdata) / v13 (API) profiles from before this sync are healed: v17/v14 conditionally add missing avatar columns and preserve existing owner-runtime table / `hosts.protocol` value. This avoids duplicate version numbers and skipped features.
4. **Protocol compatibility**: API host protocol remains v3 with legacy v2 and negotiated range [2,3]; Bot Identity additions (`avatarSprite`/`avatarAccent`) are optional JSON fields in host/API Bot DTOs, so old/new host and API peers inside the window remain compatible. Daemon protocol v1 and continuity methods/events/capabilities are unchanged; no exact version equality is required.
5. **Bot Identity/Group Chat/Chat path behavior**: master v0.104.0 UI/API changes are preserved; merged renderer tests (203 files/1261 tests), Playwright 116 tests, desktop WSL/clipboard/preview tests (26), and real Electron Bot/Group Chat continuity all pass. Legacy migration preserves existing bots and fills empty `avatar_sprite`/`avatar_accent` (deterministic legacy shape/color fallback remains).
6. **First-boot migration**: the real legacy E2E now synthesizes a true v15 host.db and API v11 (not just changing `user_version`), proving a v0.102-style profile migrates once to host v17/API v14 while retaining both Bot Identity and continuity tables/columns and creating the pre-v17 backup; first-boot summary/marker/backup and `downgrade-prepare` restore behavior remain correct.

## 5. Environment blockers / not executed (not marked PASS)

1. **Windows runtime**: no Windows host/display/cert; real NSIS update with file locks, ConPTY Job object, named pipes/DACL/peer, `schtasks` login task, Authenticode verification, Windows Electron continuity (T-WIN-*, T-WSL-01..07 network/TLS) not executed; code/config/cross-compile only.
2. **macOS runtime**: no macOS host, Apple Team ID/Developer ID certificate or notarization credentials; codesign/notarytool/spctl, TCC persistence, LaunchAgent login, real macOS Electron/PTY not executed (T-MAC-*, T-AUTOSTART-04); code/config/cross-compile only.
3. **WSL**: `desktop/wsl-manager.cjs` still spawns/owns `icodelet wsl-bridge` per distro (guest host/daemon are detached and survive/reconnect); manager-owned bridge supervision and real T-WSL-01..07 not implemented/verified without Windows+WSL2.
4. **Old guest/remote confirmation UI**: initial v0.102 local upgrade covered by release notes/summary/backup/marker; explicit stop-before-confirm dialog (default cancel) for old WSL/remote guests not implemented.
5. **Real installer/auto-update feed**: electron-updater download/install of NSIS/AppImage/dmg feed not run; local payload stage/apply/rollback verified with real Electron.
6. **Linux installers/system integration**: only `linux-unpacked` built/run; AppImage/deb/rpm not built; real systemd-user/XDG login autostart and noexec mount not executed (autostart unit test passes, default off).
7. **Coverage gaps**: automated spool-overflow trigger, automated secret scan of logs, non-Pi harness continuity, real remote service templates (`server/packaging/remote/*`), dedicated out-of-window host UI upgrade prompt, old-remote confirmation UI.

## 6. Reproduce

```sh
cd /home/olive/.icode/worktrees/f0914a6e1c8e/repo_af0d7e50-a9a3-4761-9a56-d66d11377ee5/wt_d006ed541fb0e56082b1950d4b05c743
export PATH=/home/olive/.nvm/versions/node/v24.15.0/bin:$PATH
node desktop/scripts/package.cjs --platform linux --arch x64
node verification/upgrade-continuity/run-legacy-downgrade.mjs
node verification/upgrade-continuity/run-electron-continuity.mjs
cd server && gofmt -l . && go vet ./... && go test -count=1 ./... && go test -race -count=1 ./...
cd ../desktop/renderer && npx tsc --noEmit && npx vitest run
cd ../.. && node scripts/check-ui-boundaries.mjs && node --test desktop/*.test.cjs
cd desktop/renderer && PLAYWRIGHT_JSON_OUTPUT_NAME=/tmp/playwright.json npx playwright test --reporter=list,json
cd ../../mobile && pnpm typecheck && pnpm test
```
