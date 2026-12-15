// Package agent ties the host together: signaling, sessions, capture, input and games.
package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"runtime"
	"sync"
	"time"

	"github.com/pion/webrtc/v4"

	"github.com/duck1231/bug-free-spork/host/internal/config"
	"github.com/duck1231/bug-free-spork/host/internal/input"
	"github.com/duck1231/bug-free-spork/host/internal/launcher"
	"github.com/duck1231/bug-free-spork/host/internal/library"
	"github.com/duck1231/bug-free-spork/host/internal/signal"
	"github.com/duck1231/bug-free-spork/host/internal/stream"
)

// Agent is the running host service.
type Agent struct {
	cfg      *config.Config
	sig      *signal.Client
	in       input.Backend
	launcher launcher.Launcher

	encoder  string
	encoders []string
	others   []string

	mu      sync.Mutex
	games   []library.Game
	current *active
}

type active struct {
	id       string
	session  *stream.Session
	pipeline *stream.Pipeline
	quality  stream.Quality
	started  bool
	inputErr time.Time
	pads     *padTracker
}

// padTracker remembers which virtual controllers a session used so they can be
// released (all buttons up) when it ends, without creating unused ones.
type padTracker struct {
	input.Backend
	mu   sync.Mutex
	used [input.MaxPads]bool
}

func (p *padTracker) Gamepad(i int, s input.GamepadState) error {
	p.mu.Lock()
	p.used[i] = true
	p.mu.Unlock()
	return p.Backend.Gamepad(i, s)
}

func (p *padTracker) release() {
	p.mu.Lock()
	used := p.used
	p.mu.Unlock()
	for i, u := range used {
		if u {
			_ = p.Backend.Gamepad(i, input.GamepadState{})
		}
	}
}

// New creates an agent from a paired config.
func New(cfg *config.Config) (*Agent, error) {
	if cfg.HostID == "" || cfg.HostSecret == "" {
		return nil, fmt.Errorf("host is not registered; run `gamebridge-host pair` first")
	}
	a := &Agent{cfg: cfg, sig: signal.New(cfg.ServerURL, cfg.HostID, cfg.HostSecret)}
	var err error
	switch cfg.Input {
	case "log":
		p := cfg.InputLog
		if p == "" {
			p = "gamebridge-input.log"
		}
		a.in, err = input.NewLogBackend(p)
	default:
		a.in, err = input.NewOSBackend()
	}
	if err != nil {
		return nil, fmt.Errorf("input backend: %w", err)
	}
	a.in.SetRumbleHandler(func(i int, strong, weak float64) {
		if s := a.activeSession(); s != nil {
			_ = s.SendControl(map[string]any{"t": "rumble", "i": i, "strong": strong, "weak": weak})
		}
	})
	return a, nil
}

func (a *Agent) activeSession() *stream.Session {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.current == nil {
		return nil
	}
	return a.current.session
}

// Run blocks until ctx is cancelled.
func (a *Agent) Run(ctx context.Context) error {
	if a.cfg.Capture.Encoder != "" {
		a.encoder = a.cfg.Capture.Encoder
		a.encoders = []string{a.encoder}
	} else {
		log.Printf("probing hardware encoders...")
		a.encoders, a.others = stream.DetectEncoders(a.cfg.Capture.FFmpeg)
		if len(a.encoders) == 0 {
			return fmt.Errorf("no usable H.264 encoder found in %q (is ffmpeg >= 6 installed?)", a.cfg.Capture.FFmpeg)
		}
		a.encoder = a.encoders[0]
	}
	log.Printf("encoder: %s (available: %v, other codecs: %v)", a.encoder, a.encoders, a.others)
	a.rescan()

	defer a.endSession("host shutting down")
	defer a.in.Close()
	a.sig.Run(ctx, a.handle, a.onConnect)
	return nil
}

func (a *Agent) rescan() {
	games := library.Scan(a.cfg)
	a.mu.Lock()
	a.games = games
	a.mu.Unlock()
	log.Printf("library: %d games", len(games))
}

func (a *Agent) onConnect() {
	a.syncLibrary()
	a.sendStatus()
}

func (a *Agent) syncLibrary() {
	a.mu.Lock()
	games := a.games
	a.mu.Unlock()
	if games == nil {
		games = []library.Game{}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := a.sig.Do(ctx, "PUT", "/api/hosts/self/library", map[string]any{"games": games}, nil); err != nil {
		log.Printf("library sync failed: %v", err)
	}
}

func (a *Agent) status() map[string]any {
	st := map[string]any{
		"os": runtime.GOOS, "encoder": a.encoder, "encoders": a.encoders, "otherCodecs": a.others,
		"hardwareEncoding": stream.IsHardware(a.encoder),
	}
	if g := a.launcher.Current(); g != nil {
		st["currentGame"] = g.ID
	}
	a.mu.Lock()
	if a.current != nil {
		st["streaming"] = true
	}
	a.mu.Unlock()
	return st
}

func (a *Agent) sendStatus() {
	b, _ := json.Marshal(a.status())
	_ = a.sig.Send(signal.Message{Type: "status", Status: b})
}

func (a *Agent) handle(m signal.Message) {
	switch m.Type {
	case "session.request":
		go a.startSession(m)
	case "signal":
		a.mu.Lock()
		cur := a.current
		a.mu.Unlock()
		if cur == nil || cur.id != m.SessionID {
			return
		}
		var sig stream.Signal
		if err := json.Unmarshal(m.Data, &sig); err != nil {
			return
		}
		if err := cur.session.HandleSignal(sig); err != nil {
			log.Printf("session %s: signal: %v", m.SessionID, err)
		}
	case "session.end":
		a.mu.Lock()
		match := a.current != nil && a.current.id == m.SessionID
		a.mu.Unlock()
		if match {
			a.endSession(m.Reason)
		}
	case "library.rescan":
		go func() { a.rescan(); a.syncLibrary() }()
	case "game.close":
		go a.closeGame()
	case "paired":
		log.Printf("this PC is now paired with a GameBridge account")
		go a.onConnect()
	}
}

func (a *Agent) event(sessionID string, data map[string]any) {
	b, _ := json.Marshal(data)
	_ = a.sig.Send(signal.Message{Type: "session.event", SessionID: sessionID, Data: b})
}

func (a *Agent) launch(sessionID, gameID string) {
	if gameID == "" {
		return
	}
	if cur := a.launcher.Current(); cur != nil && cur.ID == gameID {
		return // already running: just reconnect to it
	}
	a.mu.Lock()
	g, ok := library.Find(a.games, gameID)
	a.mu.Unlock()
	if !ok {
		a.event(sessionID, map[string]any{"event": "game.error", "message": "Game not found on this PC"})
		return
	}
	if err := a.launcher.Launch(g); err != nil {
		a.event(sessionID, map[string]any{"event": "game.error", "message": err.Error()})
		return
	}
	log.Printf("launched %s", g.Title)
	a.event(sessionID, map[string]any{"event": "game.launched", "gameId": g.ID, "title": g.Title})
	a.sendStatus()
}

func (a *Agent) closeGame() {
	n, err := a.launcher.Close()
	log.Printf("closed game (%d processes, err=%v)", n, err)
	a.sendStatus()
}

func (a *Agent) startSession(m signal.Message) {
	a.endSession("replaced by a new connection")

	var q stream.Quality
	_ = json.Unmarshal(m.Quality, &q)
	q = q.Normalize()

	var ice struct {
		ICEServers []stream.ICEServer `json:"iceServers"`
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	if err := a.sig.Do(ctx, "GET", "/api/hosts/self/ice-servers", nil, &ice); err != nil {
		log.Printf("ice servers: %v (continuing with host candidates only)", err)
	}
	cancel()

	sid := m.SessionID
	act := &active{id: sid, quality: q, pads: &padTracker{Backend: a.in}}
	s, err := stream.NewSession(sid, ice.ICEServers, stream.Callbacks{
		SendSignal: func(sg stream.Signal) {
			b, _ := json.Marshal(sg)
			_ = a.sig.Send(signal.Message{Type: "signal", SessionID: sid, Data: b})
		},
		OnInput: func(data []byte) {
			if err := input.Dispatch(act.pads, data); err != nil && time.Since(act.inputErr) > 5*time.Second {
				act.inputErr = time.Now()
				log.Printf("input: %v", err)
			}
		},
		OnControl: func(s *stream.Session, msg map[string]any) { a.control(act, msg) },
		OnState: func(s *stream.Session, st webrtc.PeerConnectionState) {
			switch st {
			case webrtc.PeerConnectionStateConnected:
				a.onConnected(act)
			case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
				a.mu.Lock()
				mine := a.current == act
				a.mu.Unlock()
				if mine {
					a.endSession("connection " + st.String())
				}
			}
		},
	})
	if err != nil {
		log.Printf("session: %v", err)
		_ = a.sig.Send(signal.Message{Type: "session.end", SessionID: sid, Reason: err.Error()})
		return
	}
	act.session = s
	p, err := stream.NewPipeline(a.cfg.Capture, a.encoder, s.Video, s.Audio)
	if err != nil {
		s.Close()
		_ = a.sig.Send(signal.Message{Type: "session.end", SessionID: sid, Reason: err.Error()})
		return
	}
	act.pipeline = p
	a.mu.Lock()
	a.current = act
	a.mu.Unlock()
	log.Printf("session %s requested by device %s", sid, m.DeviceID)
	_ = a.sig.Send(signal.Message{Type: "session.ready", SessionID: sid})
	// Start the game while ICE negotiates, to save time.
	go a.launch(sid, m.GameID)
}

func (a *Agent) onConnected(act *active) {
	a.mu.Lock()
	if act.started || a.current != act {
		a.mu.Unlock()
		return
	}
	act.started = true
	a.mu.Unlock()
	if err := act.pipeline.Start(act.quality); err != nil {
		log.Printf("capture: %v", err)
		a.event(act.id, map[string]any{"event": "stream.error", "message": err.Error()})
		return
	}
	time.AfterFunc(500*time.Millisecond, func() { a.sendSessionStatus(act) })
	a.sendStatus()
}

func (a *Agent) sendSessionStatus(act *active) {
	q := act.pipeline.Quality()
	st := map[string]any{"t": "status", "encoder": a.encoder, "hardware": stream.IsHardware(a.encoder), "quality": q, "path": act.session.SelectedPair()}
	if g := a.launcher.Current(); g != nil {
		st["game"] = g.Title
		st["gameId"] = g.ID
	}
	_ = act.session.SendControl(st)
}

func num(v any) int {
	f, _ := v.(float64)
	return int(f)
}

func (a *Agent) control(act *active, msg map[string]any) {
	switch msg["t"] {
	case "quality":
		q := stream.Quality{Width: num(msg["width"]), Height: num(msg["height"]), FPS: num(msg["fps"]), BitrateKbps: num(msg["bitrateKbps"])}
		cur := act.pipeline.Quality()
		// A bitrate-only change still needs an encoder restart with ffmpeg; the game keeps running.
		if q.Normalize() == cur {
			return
		}
		if err := act.pipeline.Start(q); err != nil {
			log.Printf("quality change: %v", err)
		}
		a.sendSessionStatus(act)
	case "ping":
		_ = act.session.SendControl(map[string]any{"t": "pong", "ts": msg["ts"]})
	case "close-game":
		a.closeGame()
		a.sendSessionStatus(act)
	case "launch":
		id, _ := msg["gameId"].(string)
		a.launch(act.id, id)
		a.sendSessionStatus(act)
	case "status":
		a.sendSessionStatus(act)
	}
}

// endSession stops the current session (the game keeps running so the user can resume).
func (a *Agent) endSession(reason string) {
	a.mu.Lock()
	cur := a.current
	a.current = nil
	a.mu.Unlock()
	if cur == nil {
		return
	}
	log.Printf("session %s ended: %s", cur.id, reason)
	if cur.pipeline != nil {
		cur.pipeline.Stop()
	}
	cur.session.Close()
	cur.pads.release()
	_ = a.sig.Send(signal.Message{Type: "session.end", SessionID: cur.id, Reason: reason})
	a.sendStatus()
}
