# gamebridge-host

Runs on the gaming PC. One binary, no installer.

## Requirements (Windows)

1. **ffmpeg 6.0 or newer** with hardware encoders. Put `ffmpeg.exe` next to `gamebridge-host.exe` or on `PATH` (for example the "full" build from gyan.dev or BtbN). Version 6.0+ is needed for `ddagrab` (Desktop Duplication capture, which works with fullscreen DirectX games).
2. **GPU driver**: AMD Adrenalin (AMF), NVIDIA (NVENC) or Intel (Quick Sync). Without one the host falls back to the `libx264` CPU encoder.
3. **Controllers:** install the [ViGEmBus](https://github.com/nefarius/ViGEmBus/releases) driver and put `ViGEmClient.dll` (x64) next to the exe. Keyboard and mouse work without it.
4. **Sound:** enable "Stereo Mix" (Sound settings → Recording → show disabled devices) or install VB-Audio Virtual Cable. The host finds these automatically. Otherwise set `capture.audioInputArgs`.

## Commands

```
gamebridge-host pair -server https://your-server     # register + show pairing code/QR (again later for a new code)
gamebridge-host run                                  # start (Ctrl+C to stop)
gamebridge-host scan                                 # print detected games as JSON
gamebridge-host encoders                             # which encoders actually work on this PC
gamebridge-host autostart enable|disable             # start at Windows login (HKCU\...\Run)
gamebridge-host config                               # where the config file is
gamebridge-host -config C:\path\host.json run        # use another config file
```

On an RX 6600, `encoders` should list `h264_amf` (plus `hevc_amf`). The RX 6600 has no AV1 encoder.

## Config file

`%APPDATA%\GameBridge\host.json` (Linux: `~/.config/GameBridge/host.json`). `pair` creates it; edit it while the host is stopped.

```jsonc
{
  "serverUrl": "https://gamebridge.example.com",
  "hostId": "…", "hostSecret": "…",            // written by `pair`, keep private
  "name": "Gävle Gaming PC",
  "capture": {
    "ffmpeg": "C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe",
    "encoder": "",                              // empty = auto (nvenc > amf > qsv > x264)
    "video": "auto",                            // "auto" = desktop capture, "test" = test pattern
    "audio": "auto",                            // "auto", "none", "test"
    "audioInputArgs": ["-f", "dshow", "-i", "audio=CABLE Output (VB-Audio Virtual Cable)"]
  },
  "manualGames": [
    { "title": "Overwatch 2", "platform": "battlenet",
      "exe": "C:\\Program Files (x86)\\Overwatch\\_retail_\\Overwatch.exe",
      "artwork": "https://example.com/ow2.jpg" }
  ],
  "emulators": [
    { "id": "dolphin", "exe": "C:\\Emulators\\Dolphin\\Dolphin.exe", "romDirs": ["D:\\Games\\GameCube"] },
    { "id": "duckstation", "exe": "C:\\Emulators\\DuckStation\\duckstation-qt-x64-ReleaseLTCG.exe", "romDirs": ["D:\\Games\\PS1"] },
    { "id": "retroarch", "exe": "C:\\RetroArch\\retroarch.exe", "core": "C:\\RetroArch\\cores\\snes9x_libretro.dll",
      "romDirs": ["D:\\Games\\SNES"], "extensions": [".sfc", ".smc"], "system": "Super Nintendo" }
  ],
  "disableLaunchers": [],                       // e.g. ["ubisoft"]
  "steamPath": "", "epicManifestDir": ""         // override auto-detection
}
```

Emulator presets (`id`): `retroarch`, `dolphin`, `pcsx2`, `ppsspp`, `rpcs3`, `duckstation`, `melonds`, `mgba`. Each preset brings its own launch arguments (fullscreen/batch mode) and file extensions, which you can override with `args` (use `{rom}` and `{core}`) and `extensions`. Use your own dumps of games you own. GameBridge provides no ROMs, BIOS or firmware.

## Detected launchers

| Launcher | How | Tested |
|---|---|---|
| Steam | `libraryfolders.vdf`, `appmanifest_*.acf`, `userdata/*/config/localconfig.vdf` (play time, last played); cover art from Steam's CDN | ✅ fixtures |
| Epic Games | `C:\ProgramData\Epic\EpicGamesLauncher\Data\Manifests\*.item` (DLC skipped) | ✅ fixtures |
| GOG Galaxy | registry `HKLM\SOFTWARE\WOW6432Node\GOG.com\Games` | compiles, untested |
| Ubisoft Connect | registry `…\Ubisoft\Launcher\Installs` | compiles, untested |
| Manual games | `manualGames` | ✅ |
| Emulators | `emulators[].romDirs` | ✅ |

Games are started through their launcher (`steam://rungameid/…`), so DRM and sign-in work as usual. **Close game** kills the processes whose executable lives inside the game's install folder.

## Network

The host only makes outgoing connections: a WebSocket to the server, and WebRTC (UDP) to clients. No port forwarding is needed when STUN works. On strict networks (CGNAT on both sides) the server's TURN relay is used. Allow `gamebridge-host.exe` in Windows Firewall when Windows asks (for private networks), so LAN connections can go direct.

## Troubleshooting

- `no usable H.264 encoder`: run `ffmpeg -hide_banner -encoders | findstr 264` and update the GPU driver.
- Black video with fullscreen games: try borderless window mode. Some exclusive-fullscreen or HDR games need it with Desktop Duplication.
- `SendInput … blocked by UIPI`: the game runs as administrator, so run the host as administrator too.
- Controller not detected in the game: check the ViGEmBus driver is installed and `ViGEmClient.dll` is next to the exe. Look for `ViGEm` in the host log.
- No sound: see requirement 4, or set `"audio": "none"` to silence the warning.
