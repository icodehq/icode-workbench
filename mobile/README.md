# iCode Mobile

Expo React Native companion app for iCode Workbench (Phase 4).

## What is here

- `app/` — Expo Router screens: Inbox (live attention), Hosts (paired desktops → hosts → repos → worktrees → sessions), Session (Chat / Terminal / Changes), Add host (QR / pasted payload), Settings.
- `src/fleet/` — inbox attention rules, live host-event subscriptions and local alert triggers.
- `src/chat/` — mobile chat API adapter, transcript components, request cards, composer, queue and attachment handling.
- `src/shell/` — host-delivered workbench shell bridge (read-only route allowlist, config injection), hardened native WebView host and native terminal key rail; `ShellView.web.tsx` provides the iframe preview fallback.
- `src/events/` — pinned host-event socket controller with reconnect and resync.
- `src/protocol/` — pairing payload validation and Ed25519 device proof signing.
- `src/transport/` — pinned HTTPS + WebSocket transport, pairing claim, host client, host tree and fleet loaders.
- `src/storage/` — secure device key / device token storage and paired-host catalog.
- `modules/icode-transport/` — local Expo native module that pins the desktop leaf certificate fingerprint (`sha256:<hex>`) for HTTPS requests and WebSockets.
- `modules/icode-device/` — Android-only native helper for GMS-free local notifications and ZXing QR scanning (no Google Play Services, Firebase, or ML Kit).
- `public/shell-demo.html` — generated copy of the single-file shell used by the web preview iframe.

## Host-delivered workbench shell

The desktop server embeds a single-file workbench shell (`GET /m/v1/shell`, built from `desktop/renderer/src/mobile-shell`) and exposes read-only file/git routes under `/m/v1` for paired mobile devices. The Shell view runs the bundle in a hardened WebView (or a sandboxed iframe in web preview) and replaces `fetch`/`WebSocket` with a bridge RPC: the native side keeps the pinned TLS transport, device token and an allowlist limited to read-only worktree routes plus the active session's terminal socket. Changes shows git status and unified diffs, Files browses and previews worktree files, and Terminal reuses the shared `TerminalPane` with the native key rail.

Rebuild the embedded shell after changing it:

```sh
cd desktop/renderer
pnpm run build:mobile-shell
```

The script writes `server/internal/api/mobile-shell.html` (Go embed) and `mobile/public/shell-demo.html` (web preview).

## Setup

```sh
cd mobile
pnpm install
```

Pairing and pinned sockets need the native transport module, so use an Expo development build (not Expo Go):

```sh
pnpm ios       # or: pnpm android
```

`pnpm start` starts Metro for an already-installed development build.

## Web preview

```sh
pnpm web
```

This runs the React Native screens through `react-native-web` for UI review. The browser cannot pin desktop certificates, so web preview uses an in-memory demo desktop and localStorage credential shim; real pairing still requires a native development build. Use **Add host → Use demo desktop** to open the sample inbox and chat: permission/question requests, streaming replies, queue/steer/stop and attachments all work in the demo. Session Terminal and Changes / Files tabs load the generated shell in an iframe and answer its bridge requests from the same in-memory demo backend.

## Pairing

1. On the desktop: `Settings → Mobile → Enable mobile access → Show pairing code`.
2. In the app: `Add host`, then scan the QR code (or paste the payload / `icode://pair?p=…` link).
3. The app verifies the desktop certificate fingerprint, signs the one-time ticket with its Ed25519 device key, claims the device token and saves it in Keychain / Android Keystore.

## Android is GMS-free

Android packages must not contain Google Play Services, Firebase, or ML Kit
components (for Huawei/EMUI, AOSP, and de-Googled phones). The base rules:

- `expo-camera` and `expo-notifications` are excluded from Android autolinking in
  `package.json`; their native code stays iOS-only. Android uses:
  - `modules/icode-device` (ZXing + `androidx.core` local notifications) and
  - `src/notifications.android.ts` / `src/components/QrScanViewfinder.android.tsx`.
- `plugins/with-gms-free-android.js` removes the optional Google Play Services
  metadata service contributed by `expo-image-picker` from the merged manifest.
- `app.json` no longer applies the `expo-notifications` config plugin (only
  local notifications are used).
- CI runs `scripts/verify-android-gms-free.mjs` on the release APK after Gradle
  finishes; it rejects Google GMS/Firebase/ML Kit classes, manifest entries,
  and native libraries. Run it locally after a build with:

```sh
pnpm verify:android-gms-free -- android/app/build/outputs/apk/release/app-release.apk
```

If adding a dependency or native module, check that it does not contribute
Google components to the Android build. This supports Huawei EMUI/HarmonyOS 4.x
and AOSP/de-Googled devices; HarmonyOS NEXT (5/6) cannot run Android APKs and
would require a separate HAP build.

## Checks

```sh
pnpm typecheck
pnpm test
```

## CI packages and signing

GitHub Actions builds installable packages after the `Mobile (Expo)` check job:

- **`Mobile package (Android)`** — runs `expo prebuild --platform android`, then Gradle `assembleRelease bundleRelease`, verifies the APK is GMS-free with `scripts/verify-android-gms-free.mjs`, and uploads `iCode-<version>-android.apk` and `.aab` as the `mobile-android` artifact. Without Android secrets the release build is signed with the template debug key (installable for testing, not store-ready). To sign with a release keystore, set all four repository secrets:
  - `ANDROID_KEYSTORE_BASE64` — base64 of the `.jks` keystore file
  - `ANDROID_KEYSTORE_PASSWORD`
  - `ANDROID_KEY_ALIAS`
  - `ANDROID_KEY_PASSWORD`

  `scripts/configure-android-signing.mjs` patches the generated `android/app/build.gradle` to read the keystore from those environment variables; Gradle copies the credentials only into the CI environment and never into source.

- **`Mobile package (iOS)`** — runs on `macos-15`, prebuilds the iOS project, installs CocoaPods, and uploads the `mobile-ios` artifact.
  - With all four signing secrets set — `IOS_CERTIFICATE_BASE64` (distribution `.p12`), `IOS_CERTIFICATE_PASSWORD`, `IOS_PROVISIONING_PROFILE_BASE64`, and `IOS_TEAM_ID` — it archives and exports a signed `iCode-<version>-ios.ipa`.
  - The optional repository variable `IOS_EXPORT_METHOD` overrides the Xcode export method (default `app-store-connect`; for example `ad-hoc` or `release-testing`).
  - Without signing secrets it builds the Release device app unsigned (`CODE_SIGNING_ALLOWED=NO`) to compile-verify the native code and uploads `iCode-<version>-ios-unsigned.zip`; that archive is not installable on a device and is not attached to GitHub Releases.

The release workflow downloads both mobile artifacts and attaches Android APK/AAB and any signed IPA to the GitHub Release; an unsigned iOS zip stays in the workflow artifacts. Both jobs use the version from `app.json` (`expo.version`) for artifact names. Locally, run `pnpm exec expo prebuild --platform android --clean --no-install` then `node scripts/configure-android-signing.mjs` with the four `ICODE_ANDROID_KEYSTORE_*` environment variables to produce the same release-signing setup.

## Scope

Phases 1–4 cover pairing and the pinned transport, the inbox attention queue, native session chat with approvals/questions, queue/steer/stop, attachments and foreground local notifications, and the read-only host-delivered workbench shell (Changes / Files / Terminal) with the native key rail. File mutations and commit flows in the shell, relay and remote push ship in later phases. The WebView bridge, pinned shell sockets and key rail are typechecked but still need validation on a physical iOS/Android development build.
