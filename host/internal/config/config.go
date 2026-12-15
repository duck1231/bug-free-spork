// Package config loads and saves the GameBridge host configuration.
package config

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
)

// ManualGame is a game the user added by hand (any launcher, any executable).
type ManualGame struct {
	ID       string   `json:"id"`
	Title    string   `json:"title"`
	Exe      string   `json:"exe"`
	Args     []string `json:"args,omitempty"`
	WorkDir  string   `json:"workDir,omitempty"`
	Artwork  string   `json:"artwork,omitempty"`
	Platform string   `json:"platform,omitempty"` // e.g. "battlenet", "ea", "xbox", "manual"
}

// Emulator describes an emulator installed on the host and where the user's own game files live.
type Emulator struct {
	ID         string   `json:"id"`         // preset id, e.g. "dolphin"
	Exe        string   `json:"exe"`        // full path to the emulator executable
	Args       []string `json:"args"`       // argument template; "{rom}" is replaced by the game file
	RomDirs    []string `json:"romDirs"`    // folders scanned for game files
	Extensions []string `json:"extensions"` // e.g. [".iso", ".rvz"]
	System     string   `json:"system"`     // e.g. "GameCube / Wii"
	Core       string   `json:"core,omitempty"` // RetroArch only: path to the libretro core; replaces "{core}"
}

// Capture configures how the screen and audio are captured and encoded.
type Capture struct {
	// FFmpeg is the path to an ffmpeg binary (>= 6.0). Defaults to "ffmpeg" on PATH.
	FFmpeg string `json:"ffmpeg,omitempty"`
	// Video selects the video source: "auto" (desktop capture for this OS) or "test" (synthetic pattern).
	Video string `json:"video,omitempty"`
	// VideoInputArgs overrides the ffmpeg input arguments for video completely when set.
	VideoInputArgs []string `json:"videoInputArgs,omitempty"`
	// Audio selects the audio source: "auto", "none", "test", or empty for auto.
	Audio string `json:"audio,omitempty"`
	// AudioInputArgs overrides the ffmpeg input arguments for audio when set,
	// e.g. ["-f","dshow","-i","audio=Stereo Mix (Realtek(R) Audio)"].
	AudioInputArgs []string `json:"audioInputArgs,omitempty"`
	// Encoder forces a specific ffmpeg H.264 encoder ("h264_amf", "h264_nvenc", "h264_qsv", "libx264"). Empty = auto-detect.
	Encoder string `json:"encoder,omitempty"`
}

// Config is the persisted host configuration.
type Config struct {
	ServerURL  string       `json:"serverUrl"`
	HostID     string       `json:"hostId,omitempty"`
	HostSecret string       `json:"hostSecret,omitempty"`
	Name       string       `json:"name,omitempty"`
	Capture    Capture      `json:"capture"`
	Input      string       `json:"input,omitempty"` // "auto" (OS backend) or "log" (write events to a JSON-lines file, for testing)
	InputLog   string       `json:"inputLog,omitempty"`
	Manual     []ManualGame `json:"manualGames,omitempty"`
	Emulators  []Emulator   `json:"emulators,omitempty"`
	// SteamPath / EpicManifestDir override auto-detection of launcher locations.
	SteamPath       string `json:"steamPath,omitempty"`
	EpicManifestDir string `json:"epicManifestDir,omitempty"`
	// DisableLaunchers lists launcher ids that should not be scanned.
	DisableLaunchers []string `json:"disableLaunchers,omitempty"`

	path string
}

// DefaultPath returns the per-user config file location.
func DefaultPath() string {
	if p := os.Getenv("GAMEBRIDGE_HOST_CONFIG"); p != "" {
		return p
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	return filepath.Join(dir, "GameBridge", "host.json")
}

// Load reads the config at path, returning defaults if it does not exist yet.
func Load(path string) (*Config, error) {
	c := &Config{path: path}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		c.applyDefaults()
		return c, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, c); err != nil {
		return nil, err
	}
	c.path = path
	c.applyDefaults()
	return c, nil
}

func (c *Config) applyDefaults() {
	if c.Name == "" {
		h, _ := os.Hostname()
		if h == "" {
			h = "Gaming PC"
		}
		c.Name = h
	}
	if c.Capture.FFmpeg == "" {
		c.Capture.FFmpeg = "ffmpeg"
	}
	if c.Capture.Video == "" {
		c.Capture.Video = "auto"
	}
	if c.Capture.Audio == "" {
		c.Capture.Audio = "auto"
	}
	if c.Input == "" {
		c.Input = "auto"
	}
}

// Save writes the config with owner-only permissions (it contains the host secret).
func (c *Config) Save() error {
	if err := os.MkdirAll(filepath.Dir(c.path), 0o700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	tmp := c.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		_ = os.Remove(c.path)
	}
	return os.Rename(tmp, c.path)
}

// Path returns where the config is stored.
func (c *Config) Path() string { return c.path }

// LauncherEnabled reports whether a launcher should be scanned.
func (c *Config) LauncherEnabled(id string) bool {
	for _, d := range c.DisableLaunchers {
		if d == id {
			return false
		}
	}
	return true
}
