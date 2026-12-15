// Package library detects games installed on the host from launcher manifests,
// user-configured games and emulator game folders.
package library

import (
	"crypto/sha1"
	"encoding/hex"
	"log"
	"sort"
	"strings"
	"time"

	"github.com/duck1231/bug-free-spork/host/internal/config"
)

// Launch describes how the host starts a game. It never leaves the host:
// clients only send a game id, so a client can never make the host run an arbitrary command.
type Launch struct {
	URI     string   `json:"uri,omitempty"` // launcher protocol URI, e.g. steam://rungameid/570
	Exe     string   `json:"exe,omitempty"`
	Args    []string `json:"args,omitempty"`
	WorkDir string   `json:"workDir,omitempty"`
	// ProcessDir is used to find (and close) the game's processes when it was started through a URI.
	ProcessDir string `json:"processDir,omitempty"`
}

// Game is one library entry.
type Game struct {
	ID              string     `json:"id"`
	Title           string     `json:"title"`
	Platform        string     `json:"platform"` // steam, epic, gog, ubisoft, manual, emulator
	Kind            string     `json:"kind"`     // "pc" or "retro"
	System          string     `json:"system,omitempty"`
	Installed       bool       `json:"installed"`
	Artwork         string     `json:"artwork,omitempty"`
	PlaytimeMinutes int        `json:"playtimeMinutes,omitempty"`
	LastPlayed      *time.Time `json:"lastPlayed,omitempty"`
	Launch          Launch     `json:"-"`
}

// Scanner is implemented by each launcher integration.
type Scanner interface {
	ID() string
	Scan(cfg *config.Config) ([]Game, error)
}

var scanners []Scanner

func register(s Scanner) { scanners = append(scanners, s) }

// Scan runs every enabled scanner and returns the merged, de-duplicated library.
func Scan(cfg *config.Config) []Game {
	var all []Game
	seen := map[string]bool{}
	for _, s := range scanners {
		if !cfg.LauncherEnabled(s.ID()) {
			continue
		}
		games, err := s.Scan(cfg)
		if err != nil {
			log.Printf("library: %s scan failed: %v", s.ID(), err)
			continue
		}
		for _, g := range games {
			if seen[g.ID] {
				continue
			}
			seen[g.ID] = true
			all = append(all, g)
		}
	}
	sort.Slice(all, func(i, j int) bool { return strings.ToLower(all[i].Title) < strings.ToLower(all[j].Title) })
	return all
}

// Find returns the game with id from a library slice.
func Find(games []Game, id string) (Game, bool) {
	for _, g := range games {
		if g.ID == id {
			return g, true
		}
	}
	return Game{}, false
}

func shortHash(s string) string {
	h := sha1.Sum([]byte(strings.ToLower(s)))
	return hex.EncodeToString(h[:])[:12]
}

func slug(s string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(s) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			dash = false
		} else if !dash && b.Len() > 0 {
			b.WriteByte('-')
			dash = true
		}
	}
	return strings.TrimSuffix(b.String(), "-")
}
