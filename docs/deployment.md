# Deployment

## Server environment variables

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `DATABASE_URL` | yes | `postgres://localhost/gamebridge` | PostgreSQL connection string. The schema in `server/db/schema.sql` is applied at start-up (idempotent). |
| `JWT_SECRET` | yes | — | at least 32 random characters; signs 15-minute access tokens |
| `PORT` / `HOST` | | `8080` / `0.0.0.0` | listen address |
| `PUBLIC_DIR` | | `../client/dist` | built web client |
| `STUN_URLS` | | `stun:stun.l.google.com:19302` | comma-separated; empty string disables |
| `TURN_URLS` | for 4G/5G | — | e.g. `turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp` |
| `TURN_SECRET` | with TURN | — | same value as coturn's `static-auth-secret` |
| `TURN_TTL_SEC` | | `43200` | lifetime of TURN credentials |
| `GOOGLE_CLIENT_ID` | for Google sign-in | — | OAuth web client ID |
| `APPLE_CLIENT_ID` | for Apple sign-in | — | Apple Services ID |
| `TRUST_PROXY` | behind a proxy | — | `1` makes rate limits and logs use `X-Forwarded-For` |
| `RATE_LIMIT` | | on | `0` disables (tests only) |
| `ACCESS_TTL_SEC`, `REFRESH_TTL_DAYS` | | `900`, `60` | token lifetimes |

## Example: one small VPS

```bash
# PostgreSQL
sudo apt install postgresql
sudo -u postgres createuser gamebridge -P && sudo -u postgres createdb -O gamebridge gamebridge

# App
git clone <this repo> /opt/gamebridge && cd /opt/gamebridge
(cd client && npm ci && npm run build)
(cd server && npm ci)
```

`/etc/systemd/system/gamebridge.service`:

```ini
[Unit]
After=network.target postgresql.service
[Service]
WorkingDirectory=/opt/gamebridge/server
Environment=DATABASE_URL=postgres://gamebridge:PASSWORD@localhost/gamebridge
Environment=JWT_SECRET=CHANGE_ME_64_HEX_CHARS
Environment=TURN_URLS=turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp
Environment=TURN_SECRET=CHANGE_ME
Environment=TRUST_PROXY=1
Environment=HOST=127.0.0.1
ExecStart=/usr/bin/npx tsx src/index.ts
Restart=always
User=www-data
[Install]
WantedBy=multi-user.target
```

HTTPS with Caddy (WebSockets work out of the box):

```
gamebridge.example.com {
  reverse_proxy 127.0.0.1:8080
}
```

## TURN (coturn)

Needed when both sides are behind symmetric NAT or carrier-grade NAT, which is common on 4G/5G.

```
# /etc/turnserver.conf
listening-port=3478
tls-listening-port=5349
fingerprint
use-auth-secret
static-auth-secret=CHANGE_ME            # = TURN_SECRET
realm=turn.example.com
cert=/etc/letsencrypt/live/turn.example.com/fullchain.pem
pkey=/etc/letsencrypt/live/turn.example.com/privkey.pem
no-multicast-peers
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
total-quota=50
```

Open UDP/TCP 3478, TCP 5349 and the relay range (UDP 49152–65535). A relayed 1080p60 stream costs about 20 Mbps of bandwidth in each direction on the TURN server.

## Google and Apple sign-in

- **Google:** create an OAuth 2.0 *Web application* client in Google Cloud Console, add your HTTPS origin under *Authorized JavaScript origins*, and set `GOOGLE_CLIENT_ID`. The client uses Google Identity Services; the server verifies the ID token signature, issuer, audience and expiry.
- **Apple:** create a Services ID with "Sign in with Apple", add your domain and the return URL `https://<domain>/`, and set `APPLE_CLIENT_ID` to the Services ID. Not tested against Apple yet.

Accounts are linked by provider subject; on first sign-in they are linked to an existing account only through a **verified** email address.

## Database backups

Everything important is in PostgreSQL (`pg_dump gamebridge`). Hosts keep their secret in `%APPDATA%\GameBridge\host.json`. If the database is lost, re-pair each PC with `gamebridge-host pair`.
