# Architecture

## Components

- **gamebridge-host** (Go): one static binary per OS. It holds an outgoing WebSocket to the server (so no inbound port is needed for signaling), scans games, and for each session creates a pion `PeerConnection` and starts ffmpeg.
- **server** (Node.js + Fastify + PostgreSQL): REST API plus an in-memory signaling hub at `/ws`. It authorizes every session start (the host must belong to the user) and relays SDP and ICE messages. It never sees media.
- **client** (TypeScript PWA): served by the server from `client/dist`.

## Session flow

```
client                          server                           host
  │ session.start{hostId,gameId}  │                                │
  │──────────────────────────────▶│ owner check, log, play history │
  │◀── session.created{id} ───────│── session.request{id,gameId} ─▶│ create PeerConnection,
  │                               │◀────── session.ready ──────────│ launch game (in parallel)
  │◀────── session.ready ─────────│                                │
  │── signal{offer} ─────────────▶│──────────────────────────────▶│ answer + add tracks
  │◀───────────────── signal{answer}, ICE candidates both ways ───▶│
  │═══════════════ DTLS-SRTP media + SCTP data channels ══════════▶│ connected → start ffmpeg
```

The browser is the offerer (video/audio `recvonly` and three data channels). The host answers.

## Capture and encode pipeline

```
ffmpeg ddagrab (Windows Desktop Duplication) ─▶ scale ─▶ h264_amf | h264_nvenc | h264_qsv | libx264
      ─▶ RTP muxer (-f rtp) ─▶ UDP 127.0.0.1:<port> ─▶ Go relay ─▶ pion TrackLocalStaticRTP ─▶ SRTP
ffmpeg dshow loopback / pulse monitor ─▶ libopus (10 ms frames) ─▶ RTP ─▶ same path
```

Why RTP over localhost instead of piping Annex-B H.264? A start-code parser can only emit a NAL unit once it sees the *next* start code, so the last slice of every frame waits for the following frame: one frame of extra latency (16.7 ms at 60 fps). ffmpeg's RTP muxer emits packets as soon as the encoder produces them, and marks frame ends correctly.

The relay rewrites sequence numbers and timestamps, so when the encoder restarts (quality change) the outgoing stream stays continuous and the browser keeps decoding without renegotiation. SPS/PPS are re-inserted before every keyframe (`dump_extra`), and the GOP is one second, so a client recovers from loss within a second.

Encoder settings are tuned for latency over quality: CBR, no B-frames, a VBV buffer of about two frames, and each vendor's ultra-low-latency preset (`-usage ultralowlatency` for AMF, `-tune ull -zerolatency 1` for NVENC, `-low_delay_brc` for QSV, `-tune zerolatency` for x264).

**Known cost:** `ddagrab` produces GPU (D3D11) frames. The current pipeline downloads them to system memory (`hwdownload`) so every encoder can use them. Keeping frames on the GPU for AMF/NVENC would save a copy and some CPU at 4K. This is the first optimization on the roadmap.

## Data channels

| Label | Reliability | Content |
|---|---|---|
| `input` | unordered, `maxRetransmits: 0` | full gamepad state (`{"t":"g","i":0,"b":bits,"a":[lx,ly,rx,ry],"lt","rt"}`), mouse motion |
| `input-r` | reliable, ordered | key down/up (`KeyboardEvent.code`), mouse buttons, wheel |
| `control` | reliable, ordered | quality changes, status, rumble, close game |

Gamepad state is idempotent, so it goes over the lossy channel and is re-sent every 250 ms. Key and button *edges* must never be lost (a lost key-up means a stuck key), so they use the reliable channel. The host validates every field: pad index range, a key whitelist, clamped axes and mouse deltas.

## Input on the host

- Windows: ViGEmBus virtual Xbox 360 pads (`ViGEmClient.dll`, loaded at run time), with W3C standard-mapping buttons translated to XUSB. Keyboard input uses hardware scancodes through `SendInput`, which DirectInput/raw-input games need.
- Linux: `/dev/uinput` virtual Xbox 360 pad (vendor/product IDs 045e:028e so SDL maps it) plus a keyboard/mouse device.
- When a session ends, every pad it used is reset to neutral.

## Adaptive quality

The client reads `getStats()` every second. If packet loss stays above 3 % for 2 s, bitrate drops to 70 % (minimum 1.5 Mbps, at most once every 5 s). After 15 s under 0.5 % loss it rises by 25 % toward the user's target. Each change restarts the encoder (~0.3 s of frozen frames), which is why the controller is deliberately slow. A future improvement is to change the bitrate inside the running encoder, which needs an encoder API rather than the ffmpeg CLI.

## Connectivity

- ICE candidates: host, server-reflexive (STUN) and relay (TURN). WebRTC prefers direct paths automatically. The overlay shows "Local network (direct)", "Internet (direct P2P)" or "Relay (TURN)".
- The host resolves browsers' obfuscated `*.local` mDNS candidates, so LAN connections stay direct.
- TURN credentials follow the coturn `use-auth-secret` REST scheme (`username = expiry:userId`, `credential = base64(HMAC-SHA1(secret, username))`), valid for 12 h by default.
- Reconnection: if ICE reports `disconnected` for 4 s or `failed`, the client opens a new session up to 6 times with back-off. The game keeps running, and the host does not relaunch it. Both signaling sockets reconnect with exponential back-off.

## Sunshine / Moonlight evaluation

| | Sunshine + Moonlight | GameBridge (this repo) |
|---|---|---|
| License | GPL-3.0 (both) | own code; dependencies are MIT/BSD (pion, Fastify, pg, jose); ffmpeg is LGPL/GPL depending on the build and runs as a separate process |
| Protocol | GameStream (RTSP + custom RTP/ENet) | WebRTC |
| Browser client | no | yes |
| NAT traversal | manual port forwarding, or a VPN like Tailscale | ICE/STUN/TURN built in |
| Latency tuning | very mature (years of work: frame pacing, FEC, GPU zero-copy capture) | first version |

Conclusion: linking Sunshine/Moonlight code would make GameBridge GPL-3.0 and still wouldn't give a browser client or NAT traversal. A pragmatic alternative today is to **use both side by side**: run Sunshine on the PC and Moonlight on the phone, and use GameBridge for the library, accounts and browser/remote play. A future GameBridge option could manage a user-installed Sunshine through its HTTP API (writing its `apps.json` from the GameBridge library), which keeps the two separate programs and avoids license mixing.

## Scaling notes

- The signaling hub is per process. Running more than one server instance needs sticky routing by host ID, or a Redis pub/sub bus.
- TURN is the expensive part: relayed sessions use the full stream bitrate (5–60 Mbps) through your server. Size the TURN server accordingly, or limit relay quality.
