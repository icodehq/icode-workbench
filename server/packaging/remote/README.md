# Remote host runtime mode

A remote host (Linux VM/server, macOS workstation, or Windows machine reached
over SSH) runs the same continuity architecture as the desktop without
Electron:

```
icode-runtime manager --host-mode \
  --profile-dir <host-profile-dir> \
  --runtime-root <runtime-root> \
  --version <version>
```

The manager supervises only `icodelet` + `icode-sessiond` slots (no local
`icode-api`). The host identity in `<profile-dir>/host.json` points at the
master API. Runtime payloads are staged and applied with the same commands as
desktop:

```
icode-runtime stage --payload-dir <bundle-dir> --profile-dir <dir> --runtime-root <root>
icode-runtime apply --target <version> --profile-dir <dir> --runtime-root <root>
icode-runtime status --profile-dir <dir> --runtime-root <root>
icode-runtime handover-host --profile-dir <dir> --runtime-root <root>
icode-runtime rollback --profile-dir <dir> --runtime-root <root>
```

## Opt-in API upgrades

Remote upgrades triggered by the master API are disabled by default. An
administrator enables them explicitly on the host:

```json
// <host-data-dir>/remote-runtime.json
{ "allowRemoteUpgrade": true }
```

With the flag absent/false, `POST /v1/hosts/{hostId}/upgrade` (admin) returns
`host_unsupported` and the API/UI only reports that the host must be upgraded
by its administrator. When enabled, the host records an upgrade request for
its local manager; the manager stages/handover-hosts within the local runtime
root and writes `runtimeRoot/state/upgrade-result.json`. Sessions remain owned
by the daemon slots across the host handover.

## Service templates

- `icode-runtime.service`: systemd system unit (Linux). Replace `@USER@`,
  `@PROFILE@`, `@RUNTIME_ROOT@`, `@LAUNCHER@`, `@VERSION@`.
- `dev.icode.runtime.plist`: launchd daemon/LocalAgent template (macOS).
- `install-windows-service.ps1`: creates a Windows service running the stable
  launcher in manager mode.

The remote host never installs a login item unless the administrator installs
one of these service definitions explicitly.
