# GameBridge

Play the games on your gaming PC from your phone, tablet, TV or browser, at home or on 4G/5G.
GameBridge has three parts:

| Part | Folder | Tech | What it does |
|---|---|---|---|
| **Host** | [`host/`](host) | Go, [pion/webrtc](https://github.com/pion/webrtc), ffmpeg | Runs on the gaming PC. Detects games, captures the screen and audio with GPU encoders (AMD AMF, NVIDIA NVENC, Intel QSV), streams over WebRTC, injects controller/keyboard/mouse input, launches and closes games. |
| **Server** | [`server/`](server) | Node.js, Fastify, PostgreSQL | Accounts (email/password, Google, Apple), device sessions, PC pairing with one-time codes/QR, library sync, WebSocket signaling, TURN credentials, connection logs. Media never passes through it. |
| **Client** | [`client/`](client) | TypeScript PWA | Library UI, game pages, stream player, stats overlay, adaptive bitrate, physical controllers (Gamepad API), on-screen touch controller with a layout editor, keyboard/mouse. Runs on Android, iOS, Windows, macOS, Linux and Android TV browsers, and installs as an app. |

```
 phone / tablet / TV / browser                         gaming PC (Gävle)
┌──────────────────────────┐   HTTPS + WebSocket   ┌──────────────┐   WebSocket   ┌─────────────────────┐
│ GameBridge client (PWA)  │◀────────────────────▶│ GameBridge   │◀────────────▶│ gamebridge-host      │
│  library · touch pad ·   │   (signaling only)    │ server + PG  │  (signaling)  │  ffmpeg ddagrab →    │
│  stats · gamepad         │                       └──────────────┘               │  h264_amf/nvenc/qsv  │
│                          │◀════ WebRTC: H.264 video, Opus audio, input ════════▶│  ViGEm / SendInput   │
└──────────────────────────┘  peer-to-peer when possible, TURN relay otherwise   └─────────────────────┘
```

## Status: what works, what doesn't

Tested in this repo (see [Testing](#testing)):

- ✅ Accounts: registration, login, refresh-token rotation (a replayed token is rejected), logout, device list and remote sign-out, password change signs out other devices.
- ✅ Google sign-in (ID-token verification is tested with locally signed tokens). Apple sign-in uses the same code path but **is not tested against Apple**.
- ✅ PC pairing: 8-digit one-time code (10 min, single use, rate limited) shown in the host terminal together with a QR code that opens the client with the code filled in.
- ✅ Real WebRTC streaming: ffmpeg-encoded H.264 video and Opus audio from the host, decoded by Chromium. Changing quality mid-stream restarts only the encoder, not the game or the connection.
- ✅ Input: touch-controller buttons and keyboard keys reach the host's input layer (verified through the host's input log).
- ✅ Game detection: Steam (all library folders, play time, last played), Epic Games manifests, manual games and emulator ROM folders (unit tests with fixtures). GOG and Ubisoft Connect registry scanning compiles for Windows but has **not run on Windows**.
- ✅ Launching and closing games (closing kills processes under the game folder).
- ✅ Authorization: another account can't see, pair, control or start sessions on your PC. Revoking a PC or device disconnects it immediately.

Written but **not verified on real hardware** (this repo was built in a Linux container without a GPU or Windows):

- ⚠️ Windows desktop capture (`ddagrab`) and AMD/NVIDIA/Intel hardware encoders. Encoders are probed on start-up, and the host falls back to `libx264` if none works.
- ⚠️ Windows input injection: virtual Xbox 360 controllers through **ViGEmBus** (driver required, project retired by its author but still widely used), keyboard/mouse through `SendInput`. Rumble is forwarded back to the client.
- ⚠️ Linux input injection through `/dev/uinput`.
- ⚠️ Desktop audio on Windows needs a loopback recording device ("Stereo Mix" or VB-Audio Cable). The host picks one automatically if present; otherwise it streams without sound.
- ⚠️ Remote play over 4G/5G: STUN/TURN is implemented (time-limited coturn credentials), but it has only been tested on a local network. Plan for a TURN server (see [docs/deployment.md](docs/deployment.md)).
- ⚠️ Real phones, real controllers (DualSense, Xbox, Backbone…) and iOS Safari.

Not implemented yet:

- ❌ Native apps (Flutter/Android/iOS/Android TV). The client is a PWA instead: installable and fullscreen, but without native decoder tuning, and iOS has no Gamepad vibration.
- ❌ HEVC and AV1 streaming (encoders are detected and reported, only H.264 is streamed).
- ❌ Wake-on-LAN (a browser can't send the magic packet).
- ❌ Xbox app, EA app, Battle.net, Rockstar and itch.io scanners. Add these games as `manualGames` for now.
- ❌ PlayStation/Xbox console remote play. Sony and Microsoft offer no public API for this; it is out of scope.
- ❌ Sunshine/Moonlight integration. Evaluated: both are GPL-3.0, and Moonlight speaks the GameStream protocol rather than WebRTC, so they couldn't serve a browser client directly. GameBridge uses ffmpeg + pion instead. See [docs/architecture.md](docs/architecture.md).
- ❌ Multi-instance server (signaling state is in memory; a Redis bus would be needed).
- ❌ Save-state management for emulators (the emulators handle saves themselves).

No app can guarantee every game works over every connection: latency depends on your upload speed at home, the mobile network and the distance between the two.

## Easiest: all-in-one app (no server needed)

For one household on one Wi-Fi network:

1. **PC:** run `GameBridge.exe` (build with `host/build-allinone.sh`). It contains the
   account/pairing server (SQLite in `%APPDATA%\GameBridge`), the streaming host and the
   web UI. On the first run it downloads ffmpeg into the same folder. It prints a pairing code
   and opens a status page at `http://127.0.0.1:8080/local`. Allow it through Windows Firewall
   on private networks.
2. **Android:** install `GameBridge.apk` (build with `android/build.sh`; the PC also serves it at
   `http://<pc-ip>:8080/download/GameBridge.apk`). The app finds the PC by UDP broadcast
   (port 47999), or you can enter the IP address yourself. Then create an account, tap
   **Add computer** and enter the code.

The Android app is a WebView shell. It loads the UI that the PC serves, so the app and the PC
are always the same version. It reads controllers natively and hands them to the page
(`client/src/nativepad.ts`). Gamepad emulation on the PC needs the ViGEmBus driver and
`ViGEmClient.dll` next to the exe. Keyboard, mouse and touch work without them.

`node e2e/run.mjs --allinone` runs the full end-to-end test against the all-in-one binary.
`--android` also emulates the Android shell: the picker, the bridge and native controller input.

## Quick start (your own server)

You need: Node.js 20+, PostgreSQL 14+, Go 1.24+ (to build the host) and ffmpeg 6+ on the gaming PC.

```bash
# 1. Server + web client
cd client && npm install && npm run build && cd ..
cd server && npm install
export DATABASE_URL=postgres://localhost/gamebridge JWT_SECRET=$(openssl rand -hex 32)
npm start                     # http://localhost:8080 (schema is created automatically)
```

Open `http://<server>:8080` on your phone and create an account. For anything beyond your own LAN, put the server behind HTTPS (required for installing the PWA, fullscreen and the service worker). See [docs/deployment.md](docs/deployment.md) for Caddy, coturn and Google/Apple sign-in.

```powershell
# 2. Host on the Windows gaming PC (build on any OS)
cd host
GOOS=windows GOARCH=amd64 go build -o gamebridge-host.exe ./cmd/gamebridge-host
# copy gamebridge-host.exe, ffmpeg.exe (6.0+, e.g. a gyan.dev "full" build) and ViGEmClient.dll
# into one folder on the PC, install the ViGEmBus driver, then:
.\gamebridge-host.exe pair -server https://gamebridge.example.com
.\gamebridge-host.exe run
.\gamebridge-host.exe autostart enable       # start with Windows
```

`pair` prints an 8-digit code and a QR code. Enter the code under **Computers → Add a computer** or scan the QR code with your phone. Full host docs, including emulator setup: [host/README.md](host/README.md).

## Testing

```bash
cd host && go test ./...           # library scanners, input mapping, launcher, real WebRTC loopback with ffmpeg
cd server && npm test              # API, pairing, authorization, signaling (starts a throwaway PostgreSQL)
node e2e/run.mjs                   # everything together in headless Chromium emulating a Pixel 7
```

The end-to-end test registers an account, pairs a host through the QR link, checks that the library and the Retro section fill in, starts a game, waits for decoded video and audio, taps the on-screen A button and presses a key (both must reach the host), switches to 720p mid-stream, closes the game, disconnects and revokes the PC.

## Documentation

- [docs/architecture.md](docs/architecture.md): design, protocols, latency choices, Sunshine/Moonlight evaluation
- [docs/deployment.md](docs/deployment.md): HTTPS, TURN, OAuth, environment variables
- [docs/security.md](docs/security.md): threat model and controls
- [docs/roadmap.md](docs/roadmap.md): the remaining stages
- [host/README.md](host/README.md): host configuration, encoders, emulators, troubleshooting

Database schema: [server/db/schema.sql](server/db/schema.sql).

GameBridge never bypasses DRM or launcher sign-in: games start through their own launchers (`steam://`, `com.epicgames.launcher://`, `uplay://`). It doesn't ship or download ROMs, BIOS or firmware; you provide your own legally obtained files.
