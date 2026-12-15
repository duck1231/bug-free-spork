# Roadmap

Status of the 10 build stages from the original specification.

| # | Stage | Status |
|---|---|---|
| 1 | Windows host and Android client | Host: built and cross-compiled for Windows, not yet run on Windows. Client: PWA (runs in Chrome on Android), not a native app. |
| 2 | Secure device pairing | ✅ done and tested (code + QR) |
| 3 | Local network streaming | ✅ works with a test source in Chromium; real Windows capture not yet tested |
| 4 | Controller and touchscreen input | ✅ client side and protocol tested; Windows ViGEm/SendInput not tested on Windows |
| 5 | Remote internet streaming | 🟡 ICE/STUN/TURN implemented; needs a deployed TURN server and a real 4G/5G test |
| 6 | Automatic game detection | 🟡 Steam, Epic, manual, emulators (tested); GOG, Ubisoft (Windows registry, untested); Xbox, EA, Battle.net, Rockstar, itch.io missing |
| 7 | Unified game library | ✅ merged across PCs, search/filter/sort/favorites, play history |
| 8 | Emulator integration | 🟡 ROM scanning and launch for 8 emulators; save-state management not done |
| 9 | Additional operating systems | 🟡 host builds for Linux/macOS (capture and input are untested there); client runs in any modern browser |
| 10 | Performance and security testing | 🟡 security controls tested; no load or latency measurements on real hardware yet |

## Next steps, in order

1. **Run on the real target**: Windows PC with RX 6600 (`h264_amf`) and a Pixel 9 Pro XL in Chrome. Measure end-to-end latency (for example by filming a stopwatch shown on the PC next to the phone).
2. **Zero-copy capture**: keep `ddagrab` D3D11 frames on the GPU for AMF/NVENC (`-init_hw_device d3d11va` and no `hwdownload`).
3. **WASAPI loopback audio** inside the host, so no "Stereo Mix" or virtual cable is needed.
4. **Deploy TURN** and test 4G/5G between Stockholm and Gävle.
5. **Native Android client** (Kotlin, or Flutter with a platform view for `MediaCodec` low-latency decoding). Native apps can request `KEY_LOW_LATENCY` decoding and handle controllers without browser limits.
6. **HEVC/AV1**: AV1 via `av1_amf`/`av1_nvenc` (RDNA3+/RTX 40+; the RX 6600 has no AV1 encoder) with pion's AV1 payloader. HEVC in WebRTC is only supported by some browsers.
7. More launcher scanners: Xbox (Appx packages), EA app, Battle.net, Rockstar, itch.io.
8. Wake-on-LAN via another always-on device on the home network (e.g. a Raspberry Pi running a tiny GameBridge relay).
9. Optional Sunshine bridge (see architecture.md).
10. 2FA, email verification, per-device approval.
