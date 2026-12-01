package library

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/duck1231/bug-free-spork/host/internal/config"
)

type manualScanner struct{}

func init() { register(manualScanner{}) }

func (manualScanner) ID() string { return "manual" }

func (manualScanner) Scan(cfg *config.Config) ([]Game, error) {
	var games []Game
	for _, m := range cfg.Manual {
		id := m.ID
		if id == "" {
			id = slug(m.Title)
		}
		platform := m.Platform
		if platform == "" {
			platform = "manual"
		}
		_, err := os.Stat(m.Exe)
		games = append(games, Game{
			ID:        "manual:" + id,
			Title:     m.Title,
			Platform:  platform,
			Kind:      "pc",
			Installed: err == nil,
			Artwork:   m.Artwork,
			Launch:    Launch{Exe: m.Exe, Args: m.Args, WorkDir: m.WorkDir, ProcessDir: filepath.Dir(m.Exe)},
		})
	}
	return games, nil
}

// EmulatorPresets are sensible launch templates for supported emulators.
// The user still provides the emulator path and their own legally obtained game files;
// GameBridge never ships ROMs, BIOS or firmware.
var EmulatorPresets = map[string]config.Emulator{
	"retroarch":  {ID: "retroarch", Args: []string{"-f", "-L", "{core}", "{rom}"}, System: "RetroArch"},
	"dolphin":    {ID: "dolphin", Args: []string{"-b", "-e", "{rom}"}, Extensions: []string{".iso", ".gcm", ".rvz", ".wbfs", ".ciso", ".gcz", ".wad", ".dol", ".elf"}, System: "GameCube / Wii"},
	"pcsx2":      {ID: "pcsx2", Args: []string{"-batch", "-fullscreen", "--", "{rom}"}, Extensions: []string{".iso", ".chd", ".cso", ".bin", ".gz"}, System: "PlayStation 2"},
	"ppsspp":     {ID: "ppsspp", Args: []string{"--fullscreen", "{rom}"}, Extensions: []string{".iso", ".cso", ".pbp", ".chd"}, System: "PSP"},
	"rpcs3":      {ID: "rpcs3", Args: []string{"--no-gui", "{rom}"}, Extensions: []string{".bin", ".self", ".elf"}, System: "PlayStation 3"},
	"duckstation": {ID: "duckstation", Args: []string{"-batch", "-fullscreen", "--", "{rom}"}, Extensions: []string{".cue", ".chd", ".pbp", ".m3u", ".ecm", ".mds"}, System: "PlayStation"},
	"melonds":    {ID: "melonds", Args: []string{"-f", "{rom}"}, Extensions: []string{".nds", ".dsi"}, System: "Nintendo DS"},
	"mgba":       {ID: "mgba", Args: []string{"-f", "{rom}"}, Extensions: []string{".gba", ".gb", ".gbc", ".sgb"}, System: "Game Boy / GBA"},
}

type emulatorScanner struct{}

func init() { register(emulatorScanner{}) }

func (emulatorScanner) ID() string { return "emulators" }

func (emulatorScanner) Scan(cfg *config.Config) ([]Game, error) {
	var games []Game
	for _, e := range cfg.Emulators {
		e = withPreset(e)
		exts := map[string]bool{}
		for _, x := range e.Extensions {
			exts[strings.ToLower(x)] = true
		}
		for _, dir := range e.RomDirs {
			_ = filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
				if err != nil || d.IsDir() || !exts[strings.ToLower(filepath.Ext(p))] {
					return nil
				}
				args := make([]string, len(e.Args))
				for i, a := range e.Args {
					args[i] = strings.ReplaceAll(strings.ReplaceAll(a, "{rom}", p), "{core}", e.Core)
				}
				title := strings.TrimSuffix(filepath.Base(p), filepath.Ext(p))
				games = append(games, Game{
					ID:        "rom:" + e.ID + ":" + shortHash(p),
					Title:     cleanRomTitle(title),
					Platform:  e.ID,
					Kind:      "retro",
					System:    e.System,
					Installed: true,
					Launch:    Launch{Exe: e.Exe, Args: args, WorkDir: filepath.Dir(e.Exe), ProcessDir: filepath.Dir(e.Exe)},
				})
				return nil
			})
		}
	}
	return games, nil
}

func withPreset(e config.Emulator) config.Emulator {
	p, ok := EmulatorPresets[e.ID]
	if !ok {
		return e
	}
	if len(e.Args) == 0 {
		e.Args = p.Args
	}
	if len(e.Extensions) == 0 {
		e.Extensions = p.Extensions
	}
	if e.System == "" {
		e.System = p.System
	}
	return e
}

// cleanRomTitle strips "(USA)", "[!]" style tags from No-Intro/Redump names.
func cleanRomTitle(s string) string {
	var b strings.Builder
	depth := 0
	for _, r := range s {
		switch r {
		case '(', '[':
			depth++
		case ')', ']':
			if depth > 0 {
				depth--
			}
		default:
			if depth == 0 {
				b.WriteRune(r)
			}
		}
	}
	out := strings.Join(strings.Fields(strings.ReplaceAll(b.String(), "_", " ")), " ")
	if out == "" {
		return s
	}
	return out
}
