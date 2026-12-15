// Command gamebridge is the all-in-one GameBridge app for the gaming PC.
// Double-click it: it starts the account/pairing server (SQLite, stored in
// %APPDATA%\GameBridge), the streaming host for this PC, and a LAN discovery
// responder so the Android app finds the PC automatically. Phones on the same
// Wi-Fi connect to http://<this-pc>:8080.
package main

import (
	"archive/zip"
	"context"
	"crypto/rand"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/mdp/qrterminal/v3"
	"rsc.io/qr"

	"github.com/duck1231/bug-free-spork/host/internal/agent"
	"github.com/duck1231/bug-free-spork/host/internal/config"
	"github.com/duck1231/bug-free-spork/host/internal/server"
)

//go:embed all:web
var webFS embed.FS

//go:embed all:dl
var dlFS embed.FS

const (
	httpPort      = 8080
	discoveryPort = 47999
	ffmpegURL     = "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip"
)

func main() {
	log.SetFlags(log.Ltime)
	if err := run(); err != nil {
		log.Printf("FEL: %v", err)
		if runtime.GOOS == "windows" {
			fmt.Println("\nTryck Enter för att stänga.")
			_, _ = fmt.Scanln()
		}
		os.Exit(1)
	}
}

func dataDir() string {
	if d := os.Getenv("GAMEBRIDGE_DATA"); d != "" {
		return d
	}
	if d, err := os.UserConfigDir(); err == nil {
		return filepath.Join(d, "GameBridge")
	}
	return "GameBridge-data"
}

func run() error {
	dir := dataDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	port := httpPort
	if p := os.Getenv("GAMEBRIDGE_PORT"); p != "" {
		fmt.Sscan(p, &port)
	}

	secret, err := loadSecret(filepath.Join(dir, "jwt.secret"))
	if err != nil {
		return err
	}
	static, _ := fs.Sub(webFS, "web")
	if _, err := fs.Stat(static, "index.html"); err != nil {
		return errors.New("this build has no web client embedded (run build-windows.sh)")
	}
	downloads, _ := fs.Sub(dlFS, "dl")
	srv, err := server.New(server.Options{
		DBPath:    filepath.Join(dir, "gamebridge.db"),
		JWTSecret: secret,
		Static:    static,
		Downloads: downloads,
		STUN:      []string{"stun:stun.l.google.com:19302"},
	})
	if err != nil {
		return err
	}
	defer srv.Close()

	ln, err := net.Listen("tcp", fmt.Sprintf(":%d", port))
	if err != nil {
		return fmt.Errorf("port %d is busy — is GameBridge already running? (%w)", port, err)
	}

	// Host config: same file format as gamebridge-host, pointed at our own server.
	cfgPath := os.Getenv("GAMEBRIDGE_HOST_CONFIG")
	if cfgPath == "" {
		cfgPath = filepath.Join(dir, "host.json")
	}
	cfg, err := config.Load(cfgPath)
	if err != nil {
		return err
	}
	pcName, _ := os.Hostname()
	if cfg.Name == "" || cfg.Name == "Gaming PC" {
		cfg.Name = pcName
	}
	cfg.ServerURL = fmt.Sprintf("http://127.0.0.1:%d", port)
	exists, paired := false, false
	if cfg.HostID != "" {
		exists, paired = srv.HostStatus(cfg.HostID)
	}
	if !exists {
		cfg.HostID, cfg.HostSecret, err = srv.RegisterHost(cfg.Name, runtime.GOOS)
		if err != nil {
			return err
		}
	}
	if err := ensureFFmpeg(cfg, dir); err != nil {
		log.Printf("VARNING: %v — streaming fungerar inte förrän ffmpeg finns.", err)
	}
	if err := cfg.Save(); err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	lanIP := localIP()
	base := fmt.Sprintf("http://%s:%d", lanIP, port)
	st := &status{base: base, name: cfg.Name}

	mux := http.NewServeMux()
	mux.Handle("/", srv)
	mux.HandleFunc("GET /local", func(w http.ResponseWriter, r *http.Request) {
		if ip := net.ParseIP(strings.Trim(r.RemoteAddr[:strings.LastIndex(r.RemoteAddr, ":")], "[]")); ip == nil || !ip.IsLoopback() {
			http.Error(w, "only available on this PC", http.StatusForbidden)
			return
		}
		st.page(w, srv, cfg.HostID)
	})
	httpSrv := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = httpSrv.Serve(ln) }()
	go func() { <-ctx.Done(); _ = httpSrv.Close() }()

	go discovery(ctx, cfg.Name, port)

	fmt.Printf(`
  ██████  GameBridge

  Datorn:  %s
  Adress:  %s
  Data:    %s

`, cfg.Name, base, dir)
	if !paired {
		code, err := srv.NewPairingCode(cfg.HostID)
		if err != nil {
			return err
		}
		st.setCode(code)
		link := base + "/#/pair?code=" + code
		fmt.Printf("  PARKOPPLINGSKOD:  %s %s   (giltig 10 min, starta om appen för ny kod)\n\n", code[:4], code[4:])
		fmt.Println("  1. Installera GameBridge-appen på mobilen (APK): " + base + "/download/GameBridge.apk")
		fmt.Println("  2. Öppna appen – den hittar datorn automatiskt (samma Wi-Fi).")
		fmt.Println("  3. Skapa konto, tryck 'Lägg till dator' och skriv koden – eller skanna QR-koden:")
		fmt.Println()
		qrterminal.GenerateHalfBlock(link, qrterminal.L, os.Stdout)
		fmt.Println()
	} else {
		fmt.Println("  Datorn är redan parkopplad. Öppna GameBridge-appen på mobilen.")
	}
	openBrowser(fmt.Sprintf("http://127.0.0.1:%d/local", port))

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for ctx.Err() == nil {
			a, err := agent.New(cfg)
			if err == nil {
				err = a.Run(ctx)
			}
			if err != nil {
				st.setErr(err.Error())
				log.Printf("streaming-värd: %v (försöker igen om 30 s)", err)
				select {
				case <-ctx.Done():
				case <-time.After(30 * time.Second):
				}
			}
		}
	}()
	log.Printf("GameBridge körs. Stäng det här fönstret för att avsluta.")
	<-ctx.Done()
	wg.Wait()
	return nil
}

func loadSecret(p string) ([]byte, error) {
	if b, err := os.ReadFile(p); err == nil && len(b) >= 32 {
		return b, nil
	}
	b := make([]byte, 48)
	_, _ = rand.Read(b)
	return b, os.WriteFile(p, b, 0o600)
}

// localIP picks the address other devices on the LAN can reach us at.
func localIP() string {
	if c, err := net.Dial("udp4", "192.0.2.1:9"); err == nil { // no packet is sent
		defer c.Close()
		return c.LocalAddr().(*net.UDPAddr).IP.String()
	}
	addrs, _ := net.InterfaceAddrs()
	for _, a := range addrs {
		if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil && !n.IP.IsLoopback() {
			return n.IP.String()
		}
	}
	return "127.0.0.1"
}

// discovery answers "GAMEBRIDGE?" broadcasts from the Android app.
func discovery(ctx context.Context, name string, port int) {
	pc, err := net.ListenPacket("udp4", fmt.Sprintf(":%d", discoveryPort))
	if err != nil {
		log.Printf("LAN-sökning avstängd: %v", err)
		return
	}
	go func() { <-ctx.Done(); pc.Close() }()
	reply, _ := json.Marshal(map[string]any{"app": "gamebridge", "name": name, "port": port})
	buf := make([]byte, 256)
	for {
		n, addr, err := pc.ReadFrom(buf)
		if err != nil {
			return
		}
		if strings.HasPrefix(string(buf[:n]), "GAMEBRIDGE?") {
			_, _ = pc.WriteTo(reply, addr)
		}
	}
}

func openBrowser(u string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", u)
	case "darwin":
		cmd = exec.Command("open", u)
	default:
		if os.Getenv("DISPLAY") == "" {
			return
		}
		cmd = exec.Command("xdg-open", u)
	}
	_ = cmd.Start()
}

// ensureFFmpeg finds ffmpeg (config, next to the exe, data dir, PATH) or, on
// Windows, downloads a build into the data dir on first run.
func ensureFFmpeg(cfg *config.Config, dir string) error {
	exe := "ffmpeg"
	if runtime.GOOS == "windows" {
		exe = "ffmpeg.exe"
	}
	cands := []string{}
	if cfg.Capture.FFmpeg != "" && cfg.Capture.FFmpeg != "ffmpeg" {
		cands = append(cands, cfg.Capture.FFmpeg)
	}
	if self, err := os.Executable(); err == nil {
		cands = append(cands, filepath.Join(filepath.Dir(self), exe))
	}
	local := filepath.Join(dir, "ffmpeg", exe)
	cands = append(cands, local)
	for _, c := range cands {
		if fi, err := os.Stat(c); err == nil && !fi.IsDir() {
			cfg.Capture.FFmpeg = c
			return nil
		}
	}
	if p, err := exec.LookPath("ffmpeg"); err == nil {
		cfg.Capture.FFmpeg = p
		return nil
	}
	if runtime.GOOS != "windows" {
		return errors.New("ffmpeg not found; install it with your package manager")
	}
	log.Printf("Laddar ner ffmpeg (krävs för skärmfångst, ca 150 MB, bara första gången)...")
	if err := downloadFFmpeg(local); err != nil {
		return fmt.Errorf("kunde inte ladda ner ffmpeg: %w", err)
	}
	cfg.Capture.FFmpeg = local
	log.Printf("ffmpeg klar.")
	return nil
}

func downloadFFmpeg(dst string) error {
	tmp := dst + ".zip.part"
	_ = os.MkdirAll(filepath.Dir(dst), 0o755)
	resp, err := http.Get(ffmpegURL)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	_, err = io.Copy(f, resp.Body)
	f.Close()
	defer os.Remove(tmp)
	if err != nil {
		return err
	}
	z, err := zip.OpenReader(tmp)
	if err != nil {
		return err
	}
	defer z.Close()
	for _, zf := range z.File {
		if strings.HasSuffix(zf.Name, "/bin/ffmpeg.exe") {
			r, err := zf.Open()
			if err != nil {
				return err
			}
			out, err := os.Create(dst)
			if err != nil {
				r.Close()
				return err
			}
			_, err = io.Copy(out, r)
			r.Close()
			if cerr := out.Close(); err == nil {
				err = cerr
			}
			return err
		}
	}
	return errors.New("ffmpeg.exe not found in archive")
}

// ---- local status page (http://127.0.0.1:8080/local, only from this PC) ----

type status struct {
	mu         sync.Mutex
	base, name string
	code, err  string
}

func (s *status) setCode(c string) { s.mu.Lock(); s.code = c; s.mu.Unlock() }
func (s *status) setErr(e string)  { s.mu.Lock(); s.err = e; s.mu.Unlock() }

func qrSVG(text string) string {
	c, err := qr.Encode(text, qr.M)
	if err != nil {
		return ""
	}
	var b strings.Builder
	n := c.Size
	fmt.Fprintf(&b, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 %d %d" width="260" height="260" shape-rendering="crispEdges"><rect x="-4" y="-4" width="%d" height="%d" fill="#fff"/><path fill="#000" d="`, n+8, n+8, n+8, n+8)
	for y := 0; y < n; y++ {
		for x := 0; x < n; x++ {
			if c.Black(x, y) {
				fmt.Fprintf(&b, "M%d %dh1v1h-1z", x, y)
			}
		}
	}
	b.WriteString(`"/></svg>`)
	return b.String()
}

func (s *status) page(w http.ResponseWriter, srv *server.Server, hostID string) {
	s.mu.Lock()
	code, errMsg := s.code, s.err
	s.mu.Unlock()
	_, paired := srv.HostStatus(hostID)
	if !paired && code == "" {
		code, _ = srv.NewPairingCode(hostID)
		s.setCode(code)
	}
	apk := s.base + "/download/GameBridge.apk"
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	fmt.Fprintf(w, `<!doctype html><html lang="sv"><head><meta charset="utf-8"><title>GameBridge</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="15">
<style>body{margin:0;font-family:system-ui,sans-serif;background:#0d0b1a;color:#e8e6f5;display:flex;justify-content:center}
main{max-width:860px;padding:32px 16px}h1{background:linear-gradient(90deg,#8b5cf6,#3b82f6);-webkit-background-clip:text;color:transparent;font-size:40px;margin:0 0 4px}
.cards{display:flex;flex-wrap:wrap;gap:20px;margin-top:24px}.card{background:#17142b;border:1px solid #2c2650;border-radius:16px;padding:20px;flex:1 1 300px}
.code{font-size:44px;font-weight:700;letter-spacing:4px;color:#a78bfa}.ok{color:#4ade80}.err{color:#f87171;white-space:pre-wrap}
a{color:#93c5fd}ol{line-height:1.8;padding-left:20px}svg{border-radius:8px;margin-top:8px}small{color:#8f8aa8}</style></head><body><main>
<h1>GameBridge</h1><div>Datorn <b>%s</b> är igång på <b>%s</b></div><div class="cards">`, html.EscapeString(s.name), html.EscapeString(s.base))
	fmt.Fprintf(w, `<div class="card"><h2>1. Mobilappen</h2><ol><li>Öppna länken nedan i mobilens webbläsare (samma Wi-Fi)</li><li>Installera APK:n (tillåt "okända appar")</li><li>Öppna GameBridge – datorn hittas automatiskt</li></ol>
<a href="%s">%s</a><br>%s<br><small>Skanna med mobilkameran</small></div>`, apk, apk, qrSVG(apk))
	if paired {
		fmt.Fprint(w, `<div class="card"><h2>2. Parkoppling</h2><p class="ok">✔ Datorn är parkopplad med ditt konto.</p><p>Öppna appen på mobilen och välj ett spel.</p></div>`)
	} else {
		link := s.base + "/#/pair?code=" + code
		fmt.Fprintf(w, `<div class="card"><h2>2. Parkoppla</h2><p>Skapa konto i appen, tryck <b>Lägg till dator</b> och skriv:</p><div class="code">%s %s</div>%s<br><small>…eller skanna i appen. Koden gäller 10 min.</small></div>`, code[:4], code[4:], qrSVG(link))
	}
	if errMsg != "" {
		fmt.Fprintf(w, `<div class="card"><h2>Streaming</h2><p class="err">%s</p></div>`, html.EscapeString(errMsg))
	}
	fmt.Fprint(w, `</div><p><small>Håll det svarta GameBridge-fönstret öppet medan du spelar. Om Windows frågar om brandväggen: tillåt åtkomst för privata nätverk.</small></p></main></body></html>`)
}
