//go:build windows

package library

import (
	"os"
	"path/filepath"

	"golang.org/x/sys/windows/registry"

	"github.com/duck1231/bug-free-spork/host/internal/config"
)

func steamPathFromRegistry() string {
	k, err := registry.OpenKey(registry.CURRENT_USER, `Software\Valve\Steam`, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer k.Close()
	p, _, _ := k.GetStringValue("SteamPath")
	return filepath.FromSlash(p)
}

func subKeys(root registry.Key, path string) []string {
	k, err := registry.OpenKey(root, path, registry.ENUMERATE_SUB_KEYS)
	if err != nil {
		return nil
	}
	defer k.Close()
	names, _ := k.ReadSubKeyNames(-1)
	return names
}

func regString(root registry.Key, path, name string) string {
	k, err := registry.OpenKey(root, path, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer k.Close()
	v, _, _ := k.GetStringValue(name)
	return v
}

// GOG Galaxy writes one key per installed game.
type gogScanner struct{}

func init() { register(gogScanner{}) }

func (gogScanner) ID() string { return "gog" }

func (gogScanner) Scan(*config.Config) ([]Game, error) {
	const base = `SOFTWARE\WOW6432Node\GOG.com\Games`
	var games []Game
	for _, id := range subKeys(registry.LOCAL_MACHINE, base) {
		p := base + `\` + id
		name := regString(registry.LOCAL_MACHINE, p, "gameName")
		exe := regString(registry.LOCAL_MACHINE, p, "exe")
		dir := regString(registry.LOCAL_MACHINE, p, "path")
		if name == "" || exe == "" {
			continue
		}
		_, err := os.Stat(exe)
		games = append(games, Game{
			ID: "gog:" + id, Title: name, Platform: "gog", Kind: "pc", Installed: err == nil,
			Launch: Launch{Exe: exe, WorkDir: regString(registry.LOCAL_MACHINE, p, "workingDir"), ProcessDir: dir},
		})
	}
	return games, nil
}

// Ubisoft Connect lists installs by numeric id; the launch URI is uplay://launch/<id>/0.
type ubisoftScanner struct{}

func init() { register(ubisoftScanner{}) }

func (ubisoftScanner) ID() string { return "ubisoft" }

func (ubisoftScanner) Scan(*config.Config) ([]Game, error) {
	const base = `SOFTWARE\WOW6432Node\Ubisoft\Launcher\Installs`
	var games []Game
	for _, id := range subKeys(registry.LOCAL_MACHINE, base) {
		dir := regString(registry.LOCAL_MACHINE, base+`\`+id, "InstallDir")
		if dir == "" {
			continue
		}
		dir = filepath.Clean(filepath.FromSlash(dir))
		games = append(games, Game{
			ID: "ubisoft:" + id, Title: filepath.Base(dir), Platform: "ubisoft", Kind: "pc", Installed: true,
			Launch: Launch{URI: "uplay://launch/" + id + "/0", ProcessDir: dir},
		})
	}
	return games, nil
}
