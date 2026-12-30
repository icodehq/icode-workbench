# Independent Review: Bot Harness Switch (`feature/bot-harness-switch`)

Reviewer: independent review agent
Date: 2026-12-30
Worktree root: `/home/olive/.icode/worktrees/f0914a6e1c8e/repo_af0d7e50-a9a3-4761-9a56-d66d11377ee5/wt_170d4f95e38aff225e402b7149032e82`

## Verdict

**PASS WITH NITS**

All eight required behaviors are implemented and covered by tests/evidence. No blockers were found in the required flows. There is one non-blocking important edge defect (missing host provider-resolve grant when a harness switch retains the current provider) plus several UX/test/evidence nits.

## Scope

Independent inspection of the full working-tree change (`git diff` against HEAD) plus all untracked files:

- Backend: `server/internal/bot/service.go`, `server/internal/api/bot_api.go`, `server/internal/api/httpapi.go`, `server/internal/api/bot_api_test.go`, `server/internal/bot/service_test.go`, `server/internal/host/agent.go`, `server/internal/host/bot_handlers.go`, `server/internal/host/bot_handlers_test.go`, `server/internal/host/handlers.go`, `server/internal/protocol/bots.go`, `errors.go`, `methods.go`.
- Frontend/shared: `desktop/renderer/src/BotSettingsPage.tsx`, `BotSettingsPage.test.tsx`, `BotWorkspace.tsx`, `BotWorkspace.test.tsx`, `DesktopWorkbench.tsx`, `bot/form.ts`, `bot/form.test.ts`, `bot/BotHarnessMismatchNotice.tsx`, `i18n/catalog.ts`, `shared/bot/bot-harness.ts`, `bot-harness.test.ts`, `shared/client/api/bots.ts`, `bots.test.ts`, `shared/client/types/bot.ts`, `shared/workbench/harness-avatar.tsx`.
- E2E: `desktop/renderer/e2e/fixture-server.mjs`, `bot-harness.spec.ts`, `bot.spec.ts`, `playwright.config.ts`.
- Evidence/scripts: `verification/bot-harness-switch/run.mjs`, `harness.mjs`, `raw/*`, `screenshots/01..10`.

## Commands Actually Run

All commands were read-only except writing this `review.md`.

1. `git status --short`, `git diff --stat`, `git diff` per file area, `git diff --check` → clean (no whitespace errors).
2. `cd server && go test ./internal/bot ./internal/host ./internal/api` (cached) and then uncached `go test -count=1 ./internal/bot ./internal/host ./internal/api`
   → `ok internal/bot 0.255s`, `ok internal/host 0.798s`, `ok internal/api 3.867s`.
3. `cd desktop/renderer && PATH=/home/olive/.nvm/versions/node/v24.15.0/bin:$PATH ./node_modules/.bin/tsc --noEmit`
   → `TSC_EXIT=0`.
4. `cd desktop/renderer && PATH=... ./node_modules/.bin/vitest run src/BotSettingsPage.test.tsx src/BotWorkspace.test.tsx src/bot/form.test.ts ../../shared/bot/bot-harness.test.ts ../../shared/client/api/bots.test.ts`
   → `Test Files 5 passed (5)`, `Tests 21 passed (21)`, exit 0.
5. `PATH=... node scripts/check-ui-boundaries.mjs` → `UI boundaries OK`, exit 0.
6. Python checks: parsed `raw/e2e-results.json` (`expected: 104, skipped: 0, unexpected: 0, flaky: 0, errors: []`); extracted summary from `raw/test-unit.txt` (`TSC_EXIT=0`, `Test Files 194 passed (194)`, `Tests 1114 passed (1114)`, `VITEST_EXIT=0`); read `raw/test-go.txt` (`GO_EXIT=0`, all packages ok), `raw/test-boundaries.txt` (`UI boundaries OK`), `raw/electron-summary.json` / `raw/electron.txt`, and checked every new `t()` literal in changed frontend files against `zhCN` catalog (0 missing).
7. Read all 10 screenshots (`01` through `10`) and inspected both verification scripts.

Not run (per instructions): full Playwright e2e suite, real-Electron suite. Those were audited from `raw/` logs and screenshots only.

## Evidence Audit

- `raw/e2e.txt` / `raw/e2e-results.json`: 104/104 expected, 0 unexpected, 0 flaky; includes all 5 new `bot-harness.spec.ts` cases (switch confirm/cancel/success, legacy mismatch repair in chat + settings, stale provider guidance, starting chat rejection, group seat preservation).
- `raw/test-unit.txt`: typecheck + full Vitest 194 files / 1114 tests passed.
- `raw/test-go.txt`: full `go test ./...`-style package list all pass.
- `raw/test-boundaries.txt`: UI boundaries check passed.
- `raw/electron.txt` + `raw/electron-summary.json`: three real Electron scenarios (`settingsSwitch`, `legacyMismatch`, `staleProvider`) passed with `ok: true`; screenshots 01-10 match the summary (old chat archived/transcript kept, new antigravity chat live, mismatch banner, stale-provider error and Settings recovery). `bot-harness-switch.webm` is present (~1.9 MB).
- Minor process observation: during the review the `raw/` directory was still being updated (`test-go.txt`/`test-unit.txt`/`test-boundaries.txt` appeared at 09:50; a stale `raw/scenario-b-failure.png` that I saw on first listing disappeared by 09:51). The final `raw/` state is internally consistent and clean. Suggestion: have `run.mjs` clean `raw/` (or at least stale failure artifacts) at startup; currently it only `rmSync`s `screenshots/`.

## Requirement Verification

1. **Identity unchanged; existing Session never changes harness/provider in place** — PASS. `bot.Service.Update` only mutates bot config and archives/replaces chats; old sessions keep harness/provider (`service.go:393-439`, `623-642`). New Home chat is created via `createRequest` (`service.go:683-689`). E2E checks old session harness `claude`, archived, exited while bot id/name unchanged.
2. **No active non-group chats → config only; active chats → confirm required; atomic archive/config/new chat; rollback; starting error** — PASS. Unconfirmed active switch returns `ErrHarnessSwitchConfirmation` before any write (`service.go:403-407`); API prechecks `bot.chatList` so old hosts also reject (`bot_api.go:142-157`), returning 409 `bot_harness_switch_required`. Confirmed path archives non-group active chats, updates bot, creates new Home chat, rolls back bot row and unarchives/resumes old chats on failure (`service.go:403-429`, `623-666`). `starting` pre-check happens before any archive (`service.go:624-628`) and maps to `session_starting` (`handlers.go:1861-1862`). Covered by `service_test.go`, `bot_handlers_test.go`, API tests, e2e, and all three Electron scenarios.
3. **Joint validation; host/service provider validation; legacy repair failure guidance** — PASS. Host merges harness/mode/instructions before validating (`bot_handlers.go:126-140`); service validates provider when harness or provider changes (`service.go:337-342`, `668-680`); API validates provider against effective harness (`bot_api.go:101-126`) and `chats/fresh` prechecks stored provider (`bot_api.go:240-253`). Legacy stale provider fails with `provider_invalid` + "choose a matching provider in Bot settings"; UI shows "Open Bot settings" in Bot workspace (and provider warning + disabled Save in Settings). Verified by unit tests, e2e, Electron scenario C, and screenshot 08/09.
4. **No auto-migration; mismatch banner with exact copy + button; actual session agent shown** — PASS. No migration added. `homeHarnessMismatch` (`shared/bot/bot-harness.ts`) compares bot vs Home chat harness; `BotHarnessMismatchNotice.tsx:38-90` renders `This chat is still using {chatAgent}, but the Bot agent is set to {botAgent}.` and `Start a new chat with {botAgent}` (renders exactly `This chat is still using Claude Code, but the Bot agent is set to Antigravity.` / `Start a new chat with Antigravity`). Actual session harness shown in Bot workspace header badge (`BotWorkspace.tsx:501-510`) and Settings lifecycle (`BotSettingsPage.tsx:606-612`), not bot setting. Verified in unit tests, e2e, Electron B, screenshots 06/07.
5. **Group seats untouched; new/rebuilt seats use new harness** — PASS. `ListByBot` excludes `group_id <> ''` (`server/internal/hostdata/sessions.go:70-78`), so switch archiving never sees seats; `EnsureGroupSeatSession` creates replacement/new seats from the stored bot row (`server/internal/bot/group.go:308-312`), so new/rebuilt seats use the new harness. Covered by `TestUpdateHarnessLeavesGroupSeatsUntouched` and e2e group-seat test. (No test directly asserts a newly rebuilt seat's harness after a switch; see nits.)
6. **Host protocol compatibility** — PASS. Host `bot.update` still returns flat `BotSnapshot` (`bot_handlers.go:157-178`); new internal method `bot.updateSwitch` returns `{bot, session?}` (`bot_handlers.go:182-208`, `protocol/bots.go:65-71`, `methods.go:56`). `protocol.Version` remains 2 (`protocol/envelope.go:17`, no diff). Old host returns `-32601` → API maps to `host_unsupported` 503 with message "update this host to switch a bot's agent while keeping its chats" (`bot_api.go:129-136`). Required tests present: `TestBotUpdateCompatibilityWithOldHost` (new API + old host normal save, unconfirmed reject, confirmed switch fail with zero `bot.update` calls, empty-chat old-host switch) and `TestBotHandlersUpdateKeepsFlatResultAndSwitchReturnsResult` (new host flat result + updateSwitch result). Legacy method ignores confirm flag on host, so old API cannot silently diverge (`bot_handlers.go:173`).
7. **Settings copy + immediate permissionMode sync** — PASS. Permission mode hint "Changes apply immediately to the active chat."; provider/model/instructions copy says changes apply to new chats (`BotSettingsPage.tsx` fields). Backend `updateStored` still syncs permission mode to active chats (`service.go:462-476`); model/provider/instructions only affect new `createRequest` chats.
8. **No unrelated backend changes, secrets, schema changes** — PASS. `server/internal/hostdata/` untouched (no migration/schema change); protocol changes additive; no secrets in diff (only pre-existing test key style `sk-test`). Changes in `handleBotChatFresh`/`EnsureHomeChat`/`StartFresh` are directly tied to stale-provider and switch safety.

## Findings

### Important (non-blocking)

1. **Missing `conn.Grant(current.ProviderID)` on harness change that retains the provider.**
   - `server/internal/api/bot_api.go:114-126` validates the retained provider via `s.providers.Get` but never calls `conn.Grant(current.ProviderID)` (unlike `bot_api.go:113` for explicit provider and `bot_api.go:252` for `/chats/fresh`).
   - The host's new `ProviderHarness` validation calls `agent.resolver.Resolve` (`server/internal/host/agent.go:205-210`, `server/internal/bot/service.go:337-342`, `668-680`), which RPCs `provider.resolve` and requires a live API grant (`server/internal/api/hostws.go:113`; grant expires after 5 minutes: `server/internal/api/hosts.go:340-358`).
   - Concrete scenario: legacy inconsistent bot with `harness=antigravity`, `provider_id=prov_claude` (Claude provider), active Claude chat. User opens Settings directly after app/API restart (or waits >5 minutes after the last bot chat open) and switches Harness back to `Claude` to match the existing chat/provider instead of clearing the provider. The UI omits the unchanged `providerId` (`BotSettingsPage.tsx:247`), so it hits the `ProviderID == nil` branch above; API passes, then host rejects with `provider_invalid: provider "...": could not be resolved (forbidden: provider resolve was not granted); choose a matching provider in Bot settings` and blocks the switch. Workaround: pick "Machine default" (which sends explicit `providerId: ""` and skips resolution).
   - Fix: call `conn.Grant(current.ProviderID)` in that branch. This does not affect the main switch flows (Scenarios A/C change or clear the provider, so they send an explicit provider/empty and are granted).

### Nits

2. **Host provider error message leaks internal prefix and raw ID; `chatHome` lacks API-side provider precheck.**
   - `server/internal/host/handlers.go:1863-1864` maps `bot.ErrProviderInvalid` with `err.Error()`, yielding `bot: provider is invalid: provider "prov_..." ...`. This is only visible when host validation is reached without an API precheck (e.g., `bot.chatHome` for a legacy bot with no active Home chat). API messages also show the raw provider ID rather than its name (screenshot 08 shows `provider "prov_a218..." does not match agent "antigravity"`).
   - `handleBotChatHome` (`bot_api.go:209-226`) only calls `grantBotProvider`, whereas `handleBotChatFresh` (`bot_api.go:228-261`) validates provider/harness and maps failures to `provider_invalid` + "Bot settings". On an old host, `chatHome` for a stale-provider bot fails later in `session.Create` as generic `provider_resolve` ("provider is unavailable") instead of the guided message. New hosts still reject via `EnsureHomeChat` (`service.go:565-567`), so this is an old-host/empty-chat edge only.
   - `BotWorkspace` error phase (`BotWorkspace.tsx:482-487`) offers only Retry, with no "Open Bot settings" link.

3. **Frontend copy/race nits.**
   - The Permission mode hint "Changes apply immediately to the active chat." (`BotSettingsPage.tsx:424-440`) stays visible while a harness switch is staged; in a confirmed switch the old chat is archived rather than having the mode applied, and the new chat gets the selected mode. Minor wording nuance.
   - `chooseHarness` calls `defaultBotProviderId(providers, next)` and `resetModelForHarness(providers, next, current)` (`BotSettingsPage.tsx:217-218`). If the user selects a harness before `listProviders()` resolves, `providers` is `[]`, so a remembered matching provider is cleared and the model is blanked. Transient/small race; list typically resolves immediately.

4. **Fixture fidelity / test gaps (non-blocking).**
   - `fixture-server.mjs` `/chats/fresh` checks `starting` before provider mismatch (lines ~2132-2148), while the real API/service checks provider first; fixture PATCH returns `session_starting` before `bot_harness_switch_required` for an unconfirmed starting-chat switch, whereas the API precheck returns the confirmation error first. Also `createBotHomeChat` always builds sessions with `providerId: ''` and doesn't echo `model`. No e2e assertion depends on these differences.
   - No test covers a multi-chat partial archive failure (first chat archived, second archive fails → restore path in `archiveChatsLocked`/`restoreChatsLocked`), `updateBotRecord` failure after archiving, or a newly created/rebuilt group seat after a harness switch using the new harness (the code path in `bot/group.go:308-312` is pre-existing and correct by inspection).
   - "Old API decoding new host normal flat result" is covered by asserting the host handler returns `protocol.BotSnapshot` (`bot_handlers_test.go:236-241`), not by an explicit wire encode/decode test through the old API handler. Contract-wise this is adequate.
   - Fixture `/v1/e2e/state`/reset override works with the e2e specs, but `raw/` startup cleanup should be added (see Evidence Audit).

5. **Note (intentional, not a defect):** `bot.Service.Create` and host `handleBotCreate` still do not call provider validation; API `handleBotCreate` does. This is what lets tests seed legacy inconsistent rows directly and matches the scope ("switch/update path must validate provider"), but direct host/service creates can still store a mismatched provider.

## Final Verdict

**PASS WITH NITS.** Required behavior 1-8 is implemented, tested, and evidenced. Recommend fixing finding 1 (one-line `conn.Grant` in the retained-provider branch) and cleaning up the message/fixture nits when convenient; none of these block the feature.

---

## Addendum: Post-Fix Re-Check (2026-12-30 ~09:58)

The coordinator addressed finding 1 and several nits. I re-inspected the updated diff and re-ran the lightweight tests; I did **not** rerun Playwright/Electron.

### Changes verified

1. **Finding 1 fixed** — `server/internal/api/bot_api.go:126-128`: the retained-provider branch (`harnessChanged && params.ProviderID == nil && current.ProviderID != ""`) now calls `conn.Grant(current.ProviderID)` after the server-side harness match check. Matches the explicit-provider path at `bot_api.go:113` and `/chats/fresh` at `bot_api.go:252`.
   - Regression test `TestBotUpdateHarnessSwitchGrantsRetainedMatchingProvider` (`server/internal/api/bot_api_test.go:447-494`) switches a legacy `harness=antigravity` bot with a matching Claude provider to `claude` via `confirmHarnessSwitch`, and asserts the provider is present in `hc.grants` with a non-zero expiry. It passes.
   - Note: the fake host in that test does not call `provider.resolve`, so it verifies the grant is issued (the actual regression), not the full host resolution round-trip; adequate.
2. **Provider error prefix fixed** — `server/internal/host/handlers.go:1864-1869` strips `bot: provider is invalid: ` before mapping to `protocol.ErrProviderInvalid`, with fallback if stripping produces an empty string. `bot_handlers_test.go:308` still asserts `does not match agent` and passes (it does not assert absence of the prefix, so this is verified by inspection, not by assertion).
3. **New tests added**:
   - `TestUpdateHarnessPartialArchiveFailureRestoresEarlierChats` (`server/internal/bot/service_test.go:1163-1210`, fake `archiveFailOn` at `service_test.go:34, 89-91`): first chat archived, second archive fails; asserts bot harness unchanged, no new chat, first chat unarchived + resumed and both chats live/unarchived. Passes.
   - `TestRebuiltGroupSeatUsesNewHarnessAfterSwitch` (`server/internal/bot/service_test.go:1212-1250`, fake `resumeErr` at `service_test.go:35, 124-126`): existing exited group seat untouched by switch; when resume fails, the seat is removed and rebuilt with the new `antigravity` harness. Passes.
   - `TestOldAPIDecodesNewHostFlatUpdateResult` (`server/internal/api/bot_api_test.go:498-516`): **weak/tautological** — it marshals a `protocol.BotSnapshot` and decodes it back into `protocol.BotSnapshot`, without invoking the host `bot.update` handler or any old-API decode path. It would pass even if the host returned a wrapper. The meaningful contract check remains `TestBotHandlersUpdateKeepsFlatResultAndSwitchReturnsResult` (`server/internal/host/bot_handlers_test.go`), which asserts the handler's Go return type is flat `protocol.BotSnapshot`. Keep as a nit; worth wiring the test through the host handler/API if desired.
4. **`run.mjs` cleanup/timing** — `verification/bot-harness-switch/run.mjs:13-18` now removes stale `scenario-*-failure.png` / `scenario-a-failed.webm` at startup; `run.mjs:155-156` waits 1600 ms before the Antigravity screenshot. Good.

### `handleBotChatHome` precheck decision

I agree with keeping `handleBotChatHome` without an API-side provider/harness reject: an existing inconsistent Home chat must still open so the mismatch banner is shown and the old session is not hidden; new hosts validate provider on actual chat creation in `EnsureHomeChat` (`service.go:565-567`), and session launch still rejects a mismatched provider on old hosts. The only residual is error wording on that old-host empty/legacy path ("provider is unavailable" without the Settings hint), which is a nit.

### Commands run in this re-check

- `cd server && go test -count=1 ./internal/bot ./internal/host ./internal/api` → `ok internal/bot 0.320s`, `ok internal/host 0.928s`, `ok internal/api 4.306s`.
- Targeted verbose: `TestBotUpdateCompatibilityWithOldHost`, `TestBotUpdateHarnessSwitchGrantsRetainedMatchingProvider`, `TestOldAPIDecodesNewHostFlatUpdateResult` → all PASS; `TestUpdateHarnessPartialArchiveFailureRestoresEarlierChats`, `TestRebuiltGroupSeatUsesNewHarnessAfterSwitch` → both PASS.
- `git diff --check` → clean.
- Did not rerun tsc/vitest/e2e/Electron; frontend files were unchanged since my earlier run. The `raw/` e2e/electron logs present at the time of this addendum predate the fix (e2e.txt was being rewritten at 09:58; electron logs 09:49), so final e2e/Electron evidence is pending the coordinator's rerun and was not used for this addendum.

### Remaining nits after re-check

- API messages still show the raw provider ID rather than provider name (screenshot 08).
- BotWorkspace error phase (`BotWorkspace.tsx:482-487`) has no "Open Bot settings" link (only relevant to the old-host empty-chat path).
- Frontend staged-switch permission-mode copy nuance and provider/model reset race before `listProviders()` resolves (`BotSettingsPage.tsx:217-218, 424-440`).
- Fixture ordering/fidelity differences (`fixture-server.mjs` `/chats/fresh` checks starting before provider; PATCH returns session_starting before confirmation error) and `createBotHomeChat` not echoing provider/model.
- `TestOldAPIDecodesNewHostFlatUpdateResult` is a codec self-check rather than a handler/old-API round-trip; host provider-error test could assert the stripped prefix explicitly.

## Updated Final Verdict

**PASS WITH NITS.** Finding 1 is resolved and covered by a regression test; all three added backend tests pass. The remaining items are non-blocking nits. Final confirmation pending the coordinator's rerun of the full e2e/Electron evidence against these fixes.
