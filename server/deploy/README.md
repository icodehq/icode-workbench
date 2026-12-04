# iCode Web deployment bundle

This bundle contains the Go control plane (`icode-api`), the host agent
(`icodelet`), the embedded bilingual Web client, and startup scripts. It is a
single-node deployment: the API and a local host run on the same machine.

## Requirements

- Linux x86_64 or arm64
- `bash`, `tar`; `curl` for the startup health check
- Git available to the host for repository features
- A TLS reverse proxy for any non-loopback deployment

## Quick start

```sh
tar -xzf icode-web-*-linux-amd64.tar.gz
cd icode-web-*-linux-amd64
cp icode.env.example icode.env
# edit ICODE_CONTEXT_PATH, ICODE_LISTEN, TLS/proxy settings, host name
./start.sh
```

Open the URL printed by the script. The first visit asks for the admin token:

```sh
cat data/api/admin.token
```

Create the administrator, then add projects from the Web UI. On first start the
script mints a one-time enrollment token and enrolls the local `icodelet` host
automatically; set `ICODE_START_HOST=0` if you only want the API.

Stop and inspect:

```sh
./status.sh
./stop.sh
```

Logs are written to `logs/`, process IDs to `run/`, and state to `data/`.

## Context path

Set `ICODE_CONTEXT_PATH` to serve the whole application below a prefix:

```sh
ICODE_CONTEXT_PATH=/icode
```

Everything moves together: the Web UI at `https://example.com/icode/`, API at
`/icode/v1/...`, and WebSockets under the same prefix. Use `/` for the site
root. The Web client derives the prefix from the page URL, so no rebuild is
needed when you change it. Visiting `/` redirects to the configured prefix.

Reverse proxy example (nginx, TLS terminated at nginx):

```nginx
location /icode/ {
    proxy_pass http://127.0.0.1:8787;   # no trailing slash: keep /icode
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 3600s;
}
```

Map `$connection_upgrade` with `map $http_upgrade $connection_upgrade { default upgrade; '' close; }`.
When TLS is terminated by the proxy, keep the API listening on loopback,
leave `ICODE_TLS_CERT`/`ICODE_TLS_KEY` empty, and set `ICODE_COOKIE_SECURE=1`.
The local host enrollment defaults to `http://127.0.0.1:<port><context>`
with `--insecure-dev`; if that is not reachable or the certificate requires a
real hostname, set `ICODE_HOST_API_URL` (and `ICODE_API_CA` for a private CA).

## Direct TLS (optional)

```sh
ICODE_LISTEN=0.0.0.0:8787
ICODE_TLS_CERT=/etc/ssl/icode/fullchain.pem
ICODE_TLS_KEY=/etc/ssl/icode/privkey.pem
```

Plaintext HTTP is only accepted on loopback; any other address requires TLS at
the API or a TLS-terminating proxy.

## Configuration reference

| Variable | Default | Meaning |
| --- | --- | --- |
| `ICODE_LISTEN` | `127.0.0.1:8787` | API listen address |
| `ICODE_CONTEXT_PATH` | `/` | URL prefix for UI and API |
| `ICODE_DATA_DIR` | `<bundle>/data/api` | API database, keys, admin token |
| `ICODE_HOST_DATA_DIR` | `<bundle>/data/host` | host identity and workspace data |
| `ICODE_START_HOST` | `1` | start and enroll a local `icodelet` |
| `ICODE_HOST_NAME` | hostname | display name for the local host |
| `ICODE_HOST_API_URL` | loopback URL | API URL used by the local host |
| `ICODE_API_CA` | empty | extra CA PEM for the host |
| `ICODE_HOST_ENROLL_TOKEN` | empty | reuse an enrollment token |
| `ICODE_TLS_CERT` / `ICODE_TLS_KEY` | empty | API TLS certificate/key |
| `ICODE_COOKIE_SECURE` | auto | force Secure auth cookies behind a proxy |
| `ICODE_PUBLIC_URL` | loopback URL | URL printed by `start.sh` |
| `ICODE_FOREGROUND` | `0` | keep `start.sh` attached (systemd) |

Do not expose `data/` or `admin.token`; directory permissions are set to 0700
where possible. Back up the whole `data/` directory.

## systemd

Copy `icode-web.service` to `/etc/systemd/system/`, adjust paths, then:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now icode-web
```

The unit runs `start.sh` with `ICODE_FOREGROUND=1`; `stop.sh` stops both child
processes.

## Manual host enrollment

For a separate host machine, set `ICODE_START_HOST=0`, create an enrollment
token through the API (the deployment script's `icode-api enrollment-token`
command works while the API is stopped), then on the host:

```sh
./bin/icodelet enroll \
  --api https://example.com/icode \
  --token <one-time-token> \
  --name my-host \
  --data-dir /var/lib/icode/host
./bin/icodelet run --data-dir /var/lib/icode/host
```

`icodelet enroll` writes `host.json`; `icodelet run` reconnects automatically.
Use `--api-ca` for a private CA. Never copy `admin.token` or a host token into
logs or chat.
