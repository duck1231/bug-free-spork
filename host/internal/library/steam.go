package library

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/duck1231/bug-free-spork/host/internal/config"
)

type steamScanner struct{}

func init() { register(steamScanner{}) }

func (steamScanner) ID() string { return "steam" }

// Steam app ids that are tools/runtimes rather than games.
var steamNonGames = map[string]bool{
	"228980": true, // Steamworks Common Redistributables
	"1070560": true, "1391110": true, "1628350": true, // Steam Linux Runtimes
	"1493710": true, "2180100": true, "1887720": true, "2348590": true, "2805730": true, // Proton
	"250820": true, // SteamVR
}

func steamCandidates(cfg *config.Config) []string {
	if cfg.SteamPath != "" {
		return []string{cfg.SteamPath}
	}
	var c []string
	if p := steamPathFromRegistry(); p != "" {
		c = append(c, p)
	}
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "windows":
		c = append(c, `C:\Program Files (x86)\Steam`, `C:\Program Files\Steam`)
	case "darwin":
		c = append(c, filepath.Join(home, "Library", "Application Support", "Steam"))
	default:
		c = append(c,
			filepath.Join(home, ".steam", "steam"),
			filepath.Join(home, ".local", "share", "Steam"),
			filepath.Join(home, ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam"))
	}
	return c
}

func (steamScanner) Scan(cfg *config.Config) ([]Game, error) {
	for _, root := range steamCandidates(cfg) {
		if st, err := os.Stat(filepath.Join(root, "steamapps")); err == nil && st.IsDir() {
			return ScanSteamRoot(root)
		}
	}
	return nil, nil
}

// ScanSteamRoot reads libraryfolders.vdf, every appmanifest_*.acf and the
// per-user localconfig.vdf (play time / last played) below a Steam install.
func ScanSteamRoot(root string) ([]Game, error) {
	libs := []string{root}
	if b, err := os.ReadFile(filepath.Join(root, "steamapps", "libraryfolders.vdf")); err == nil {
		doc, err := ParseVDF(string(b))
		if err != nil {
			return nil, fmt.Errorf("libraryfolders.vdf: %w", err)
		}
		lf := doc.Sub("libraryfolders")
		for _, k := range lf.Keys() {
			if sub := lf.Sub(k); sub != nil && sub.Str("path") != "" {
				libs = append(libs, sub.Str("path"))
			} else if s := lf.Str(k); s != "" && isDigits(k) { // very old format: "1" "D:\\Games"
				libs = append(libs, s)
			}
		}
	}

	stats := steamUserStats(root)
	seenLib := map[string]bool{}
	var games []Game
	for _, lib := range libs {
		key := strings.ToLower(filepath.Clean(lib))
		if seenLib[key] {
			continue
		}
		seenLib[key] = true
		manifests, _ := filepath.Glob(filepath.Join(lib, "steamapps", "appmanifest_*.acf"))
		for _, m := range manifests {
			b, err := os.ReadFile(m)
			if err != nil {
				continue
			}
			doc, err := ParseVDF(string(b))
			if err != nil {
				continue
			}
			st := doc.Sub("AppState")
			appid, name := st.Str("appid"), st.Str("name")
			if appid == "" || name == "" || steamNonGames[appid] {
				continue
			}
			// StateFlags bit 4 (value 4) = fully installed.
			flags, _ := strconv.Atoi(st.Str("StateFlags"))
			g := Game{
				ID:        "steam:" + appid,
				Title:     name,
				Platform:  "steam",
				Kind:      "pc",
				Installed: flags&4 != 0,
				Artwork:   "https://cdn.cloudflare.steamstatic.com/steam/apps/" + appid + "/library_600x900.jpg",
				Launch: Launch{
					URI:        "steam://rungameid/" + appid,
					ProcessDir: filepath.Join(lib, "steamapps", "common", st.Str("installdir")),
				},
			}
			if s, ok := stats[appid]; ok {
				g.PlaytimeMinutes = s.minutes
				if s.last > 0 {
					t := time.Unix(s.last, 0).UTC()
					g.LastPlayed = &t
				}
			}
			games = append(games, g)
		}
	}
	return games, nil
}

type steamStat struct {
	minutes int
	last    int64
}

func steamUserStats(root string) map[string]steamStat {
	out := map[string]steamStat{}
	files, _ := filepath.Glob(filepath.Join(root, "userdata", "*", "config", "localconfig.vdf"))
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		doc, err := ParseVDF(string(b))
		if err != nil {
			continue
		}
		apps := doc.Path("UserLocalConfigStore", "Software", "Valve", "Steam", "apps")
		if apps == nil {
			apps = doc.Path("UserLocalConfigStore", "Software", "Valve", "Steam", "Apps")
		}
		for _, id := range apps.Keys() {
			a := apps.Sub(id)
			mins, _ := strconv.Atoi(a.Str("Playtime"))
			last, _ := strconv.ParseInt(a.Str("LastPlayed"), 10, 64)
			cur := out[id]
			cur.minutes += mins
			if last > cur.last {
				cur.last = last
			}
			out[id] = cur
		}
	}
	return out
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}
