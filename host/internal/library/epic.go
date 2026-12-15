package library

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"runtime"

	"github.com/duck1231/bug-free-spork/host/internal/config"
)

type epicScanner struct{}

func init() { register(epicScanner{}) }

func (epicScanner) ID() string { return "epic" }

type epicManifest struct {
	DisplayName          string   `json:"DisplayName"`
	AppName              string   `json:"AppName"`
	InstallLocation      string   `json:"InstallLocation"`
	LaunchExecutable     string   `json:"LaunchExecutable"`
	CatalogNamespace     string   `json:"CatalogNamespace"`
	CatalogItemID        string   `json:"CatalogItemId"`
	IncompleteInstall    bool     `json:"bIsIncompleteInstall"`
	AppCategories        []string `json:"AppCategories"`
	MainGameAppName      string   `json:"MainGameAppName"`
}

func (epicScanner) Scan(cfg *config.Config) ([]Game, error) {
	dir := cfg.EpicManifestDir
	if dir == "" {
		if runtime.GOOS != "windows" {
			return nil, nil
		}
		pd := os.Getenv("ProgramData")
		if pd == "" {
			pd = `C:\ProgramData`
		}
		dir = filepath.Join(pd, "Epic", "EpicGamesLauncher", "Data", "Manifests")
	}
	return ScanEpicManifests(dir)
}

// ScanEpicManifests reads the Epic Games Launcher *.item manifests in dir.
func ScanEpicManifests(dir string) ([]Game, error) {
	files, err := filepath.Glob(filepath.Join(dir, "*.item"))
	if err != nil {
		return nil, err
	}
	var games []Game
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		var m epicManifest
		if json.Unmarshal(b, &m) != nil || m.AppName == "" || m.DisplayName == "" {
			continue
		}
		// Skip DLC (MainGameAppName differs from AppName) and non-game entries.
		if m.MainGameAppName != "" && m.MainGameAppName != m.AppName {
			continue
		}
		isGame := len(m.AppCategories) == 0
		for _, c := range m.AppCategories {
			if c == "games" {
				isGame = true
			}
		}
		if !isGame {
			continue
		}
		id := url.PathEscape(m.CatalogNamespace + ":" + m.CatalogItemID + ":" + m.AppName)
		games = append(games, Game{
			ID:        "epic:" + m.AppName,
			Title:     m.DisplayName,
			Platform:  "epic",
			Kind:      "pc",
			Installed: !m.IncompleteInstall,
			Launch: Launch{
				URI:        "com.epicgames.launcher://apps/" + id + "?action=launch&silent=true",
				ProcessDir: m.InstallLocation,
			},
		})
	}
	return games, nil
}
