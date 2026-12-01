// Command gamebridge-host runs on the gaming PC: it pairs with a GameBridge
// account, detects games, and streams them to the user's devices.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/url"
	"os"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/mdp/qrterminal/v3"

	"github.com/duck1231/bug-free-spork/host/internal/agent"
	"github.com/duck1231/bug-free-spork/host/internal/autostart"
	"github.com/duck1231/bug-free-spork/host/internal/config"
	"github.com/duck1231/bug-free-spork/host/internal/library"
	gbsignal "github.com/duck1231/bug-free-spork/host/internal/signal"
	"github.com/duck1231/bug-free-spork/host/internal/stream"
)

const usage = `GameBridge host

Usage:
  gamebridge-host pair [-server URL] [-name NAME]   register this PC and show a pairing code
  gamebridge-host run                               start the host service
  gamebridge-host scan                              list detected games
  gamebridge-host encoders                          list usable hardware/software encoders
  gamebridge-host autostart enable|disable          start the host when you log in
  gamebridge-host config                            print the config file location

Global flags:
  -config PATH   config file (default %s)
`

func main() {
	log.SetFlags(log.LstdFlags | log.Lmsgprefix)
	cfgPath := config.DefaultPath()
	args := os.Args[1:]
	if len(args) >= 2 && args[0] == "-config" {
		cfgPath, args = args[1], args[2:]
	}
	if len(args) == 0 {
		fmt.Printf(usage, cfgPath)
		os.Exit(2)
	}
	cfg, err := config.Load(cfgPath)
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	switch args[0] {
	case "pair":
		err = cmdPair(cfg, args[1:])
	case "run":
		err = cmdRun(cfg)
	case "scan":
		games := library.Scan(cfg)
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		err = enc.Encode(games)
	case "encoders":
		h264, other := stream.DetectEncoders(cfg.Capture.FFmpeg)
		fmt.Printf("H.264: %v\nOther: %v\n", h264, other)
		if len(h264) == 0 {
			err = errors.New("no usable encoder; install ffmpeg 6+ and GPU drivers")
		}
	case "autostart":
		if len(args) < 2 {
			err = errors.New("autostart enable|disable")
			break
		}
		exe, _ := os.Executable()
		if args[1] == "enable" {
			err = autostart.Enable(exe)
		} else {
			err = autostart.Disable()
		}
	case "config":
		fmt.Println(cfg.Path())
	default:
		fmt.Printf(usage, cfgPath)
		os.Exit(2)
	}
	if err != nil {
		log.Fatal(err)
	}
}

func cmdPair(cfg *config.Config, args []string) error {
	fs := flag.NewFlagSet("pair", flag.ExitOnError)
	server := fs.String("server", cfg.ServerURL, "GameBridge server URL")
	name := fs.String("name", cfg.Name, "name shown in your device list")
	quiet := fs.Bool("no-qr", false, "don't print a QR code")
	_ = fs.Parse(args)
	if *server == "" {
		return errors.New("-server is required the first time (e.g. https://gamebridge.example.com)")
	}
	if _, err := url.ParseRequestURI(*server); err != nil {
		return fmt.Errorf("bad server URL: %w", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	var reg *gbsignal.Registration
	var err error
	if cfg.HostID != "" && strings.TrimRight(*server, "/") == strings.TrimRight(cfg.ServerURL, "/") {
		reg, err = gbsignal.New(cfg.ServerURL, cfg.HostID, cfg.HostSecret).NewPairingCode(ctx)
		var ae *gbsignal.APIError
		if errors.As(err, &ae) && ae.Status == 401 {
			cfg.HostID, cfg.HostSecret = "", "" // revoked: register again
			reg = nil
		} else if err != nil {
			return err
		}
	}
	if reg == nil {
		reg, err = gbsignal.Register(ctx, *server, *name, runtime.GOOS)
		if err != nil {
			return err
		}
		cfg.HostID, cfg.HostSecret = reg.HostID, reg.HostSecret
	}
	cfg.ServerURL = strings.TrimRight(*server, "/")
	cfg.Name = *name
	if err := cfg.Save(); err != nil {
		return err
	}
	link := cfg.ServerURL + "/#/pair?code=" + reg.PairingCode
	fmt.Printf("\nPairing code: %s\n\nOpen GameBridge on your phone → Computers → Add computer and enter the code,\nor scan this QR code. The code expires at %s.\n\n", formatCode(reg.PairingCode), reg.ExpiresAt)
	if !*quiet {
		qrterminal.GenerateHalfBlock(link, qrterminal.L, os.Stdout)
	}
	fmt.Printf("\n%s\n\nThen start the host with: gamebridge-host run\n", link)
	return nil
}

func formatCode(c string) string {
	if len(c) == 8 {
		return c[:4] + " " + c[4:]
	}
	return c
}

func cmdRun(cfg *config.Config) error {
	a, err := agent.New(cfg)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return a.Run(ctx)
}
