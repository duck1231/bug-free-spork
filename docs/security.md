# Security

GameBridge gives remote control of a PC, so the main goal is that **no one except the PC's owner can start a session on it**.

## Controls

| Threat | Control |
|---|---|
| Someone else controls your PC | Sessions are only relayed to a host whose `user_id` matches the authenticated user (tested). The host makes no inbound connections: it only accepts sessions through its authenticated outgoing WebSocket. Clients send a game **ID**; the launch command stays on the host, so a client can't make it run arbitrary programs. |
| Hijacking a PC during pairing | Pairing needs physical access to the PC's screen (8-digit code or QR code). Codes are random (`crypto.randomInt`), stored only as SHA-256, valid 10 minutes, single use, and attempts are rate limited per user. An already-paired PC can't be claimed by another account. |
| Stolen host secret | 256-bit random secret stored as SHA-256 on the server and in an owner-only (0600) file on the PC. Revoking the PC in the app invalidates it and disconnects the host immediately. |
| Stolen phone or refresh token | 15-minute access tokens (HS256). Refresh tokens are 256-bit random values, stored hashed, and rotated on every use (a replayed token fails). Every request checks that the device isn't revoked, so remote sign-out takes effect at once. Changing the password signs out all other devices. |
| Password attacks | scrypt (N=2¹⁵, r=8, p=1), minimum 10 characters, login limited to 10/min per IP, failed logins logged. |
| Eavesdropping on the stream | WebRTC media is always DTLS-SRTP encrypted, and data channels use DTLS. Signaling should run over HTTPS/WSS in production. TURN relays only see encrypted packets. |
| Malicious input messages | The host validates type, pad index, key whitelist, clamped axes/deltas, and a 64 KiB message limit on signaling. |
| Library injection | Artwork URLs must be `https://`. Text is rendered with `textContent` (no HTML injection). |
| Abuse | Global rate limit (600/min per IP) plus stricter limits on auth, host registration and pairing. Unpaired hosts are deleted after 7 days. |
| Audit | `connection_logs`: logins, failed logins, pairing, failed pairing, session start/end (with duration), revocations, closed games. Shown under **Profile → Recent activity**. |

## Known gaps

- No two-factor authentication yet.
- No email verification or password reset by email (needs an email provider).
- The web client keeps the refresh token in `localStorage`. An XSS bug could steal it. Native apps should use the OS keychain.
- No per-device approval: any device signed in to the account can stream. A future option: "new devices must be approved from an existing device".
- The host trusts the server. If you run a public server for others, its operator could start sessions on users' PCs. A future option is a local confirmation prompt on the PC for new devices.
- ViGEmBus is a kernel driver from a retired project. Install only the official signed release.
- Run the host as a normal user. Input injection into elevated (admin) games requires running the host elevated as well (Windows UIPI).
