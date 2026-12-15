package stream

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pion/rtp"

	"github.com/duck1231/bug-free-spork/host/internal/config"
)

// RTPWriter receives packets (pion's TrackLocalStaticRTP implements it).
type RTPWriter interface {
	WriteRTP(*rtp.Packet) error
}

// relay reads RTP packets that ffmpeg sends to a localhost UDP port and
// forwards them to a WebRTC track. Sequence numbers and timestamps are
// rewritten so the outgoing stream stays continuous when the encoder is
// restarted (e.g. on a quality change), so clients don't need to renegotiate.
type relay struct {
	conn      *net.UDPConn
	out       RTPWriter
	clockRate uint32

	mu       sync.Mutex
	seq      uint16
	lastTS   uint32
	lastWall time.Time
	srcSSRC  uint32
	tsOffset uint32
	started  bool
	packets  uint64
}

func newRelay(out RTPWriter, clockRate uint32) (*relay, error) {
	c, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		return nil, err
	}
	_ = c.SetReadBuffer(4 << 20)
	return &relay{conn: c, out: out, clockRate: clockRate, seq: uint16(time.Now().UnixNano())}, nil
}

func (r *relay) port() int { return r.conn.LocalAddr().(*net.UDPAddr).Port }

func (r *relay) run() {
	buf := make([]byte, 1600)
	for {
		n, _, err := r.conn.ReadFromUDP(buf)
		if err != nil {
			return
		}
		var p rtp.Packet
		if p.Unmarshal(buf[:n]) != nil {
			continue
		}
		r.mu.Lock()
		if !r.started || p.SSRC != r.srcSSRC {
			// New encoder instance: continue the timeline from where the last one stopped.
			next := r.lastTS
			if r.started {
				next += uint32(time.Since(r.lastWall).Seconds()*float64(r.clockRate)) + 1
			}
			r.tsOffset = next - p.Timestamp
			r.srcSSRC = p.SSRC
			r.started = true
		}
		p.SequenceNumber = r.seq
		r.seq++
		p.Timestamp += r.tsOffset
		r.lastTS = p.Timestamp
		r.lastWall = time.Now()
		r.packets++
		r.mu.Unlock()
		if err := r.out.WriteRTP(&p); err != nil && !errors.Is(err, io.ErrClosedPipe) {
			log.Printf("stream: write rtp: %v", err)
		}
	}
}

func (r *relay) close() { _ = r.conn.Close() }

// Pipeline owns the ffmpeg processes for one streaming session.
type Pipeline struct {
	cfg     config.Capture
	encoder string
	video   *relay
	audio   *relay

	mu      sync.Mutex
	quality Quality
	cancel  context.CancelFunc
	done    chan struct{}
	stopped bool
}

// NewPipeline prepares relays for the given tracks; Start launches capture.
func NewPipeline(cfg config.Capture, encoder string, video, audio RTPWriter) (*Pipeline, error) {
	vr, err := newRelay(video, 90000)
	if err != nil {
		return nil, err
	}
	p := &Pipeline{cfg: cfg, encoder: encoder, video: vr}
	go vr.run()
	if audio != nil && cfg.Audio != "none" {
		ar, err := newRelay(audio, 48000)
		if err != nil {
			vr.close()
			return nil, err
		}
		p.audio = ar
		go ar.run()
	}
	return p, nil
}

// Encoder returns the encoder in use.
func (p *Pipeline) Encoder() string { return p.encoder }

// Quality returns the active quality.
func (p *Pipeline) Quality() Quality {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.quality
}

// Start (or restart with new settings) the capture processes. The game keeps running.
func (p *Pipeline) Start(q Quality) error {
	q = q.Normalize()
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.stopped {
		return errors.New("pipeline stopped")
	}
	p.stopLocked()
	ctx, cancel := context.WithCancel(context.Background())
	p.cancel = cancel
	p.done = make(chan struct{})
	p.quality = q

	vargs, err := p.videoArgs(q)
	if err != nil {
		cancel()
		return err
	}
	var wg sync.WaitGroup
	if err := p.spawn(ctx, &wg, "video", vargs); err != nil {
		cancel()
		return err
	}
	if p.audio != nil {
		if aargs := p.audioArgs(); aargs != nil {
			if err := p.spawn(ctx, &wg, "audio", aargs); err != nil {
				log.Printf("stream: audio disabled: %v", err)
			}
		} else {
			log.Printf("stream: no audio capture device configured; streaming without audio")
		}
	}
	done := p.done
	go func() { wg.Wait(); close(done) }()
	log.Printf("stream: started %dx%d@%d %dkbps with %s", q.Width, q.Height, q.FPS, q.BitrateKbps, p.encoder)
	return nil
}

func (p *Pipeline) spawn(ctx context.Context, wg *sync.WaitGroup, name string, args []string) error {
	cmd := exec.CommandContext(ctx, p.cfg.FFmpeg, args...)
	stderr, _ := cmd.StderrPipe()
	hideWindow(cmd)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start ffmpeg (%s): %w", name, err)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		sc := bufio.NewScanner(stderr)
		for sc.Scan() {
			log.Printf("ffmpeg[%s]: %s", name, sc.Text())
		}
		if err := cmd.Wait(); err != nil && ctx.Err() == nil {
			log.Printf("ffmpeg[%s] exited: %v", name, err)
		}
	}()
	return nil
}

func (p *Pipeline) stopLocked() {
	if p.cancel != nil {
		p.cancel()
		select {
		case <-p.done:
		case <-time.After(3 * time.Second):
		}
		p.cancel = nil
	}
}

// Stop ends capture and releases the relays.
func (p *Pipeline) Stop() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.stopLocked()
	p.stopped = true
	p.video.close()
	if p.audio != nil {
		p.audio.close()
	}
}

// VideoPackets returns how many RTP packets were relayed (for diagnostics/tests).
func (p *Pipeline) VideoPackets() uint64 {
	p.video.mu.Lock()
	defer p.video.mu.Unlock()
	return p.video.packets
}

func (p *Pipeline) videoArgs(q Quality) ([]string, error) {
	args := []string{"-hide_banner", "-loglevel", "warning", "-fflags", "nobuffer", "-flags", "low_delay"}
	scale := fmt.Sprintf("scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2", q.Width, q.Height, q.Width, q.Height)
	fps := strconv.Itoa(q.FPS)
	var vf string
	switch {
	case len(p.cfg.VideoInputArgs) > 0:
		args = append(args, p.cfg.VideoInputArgs...)
		vf = scale
	case p.cfg.Video == "test":
		args = append(args, "-re", "-f", "lavfi", "-i", fmt.Sprintf("testsrc2=size=%dx%d:rate=%s", q.Width, q.Height, fps))
	default:
		switch runtime.GOOS {
		case "windows":
			// Desktop Duplication API capture (works for fullscreen DirectX games), ffmpeg >= 6.0.
			args = append(args, "-f", "lavfi", "-i", "ddagrab=output_idx=0:draw_mouse=1:framerate="+fps+",hwdownload,format=bgra,"+scale)
		case "linux":
			disp := os.Getenv("DISPLAY")
			if disp == "" {
				return nil, errors.New("DISPLAY not set: Linux capture currently supports X11 only (set capture.videoInputArgs for kmsgrab/pipewire)")
			}
			args = append(args, "-f", "x11grab", "-framerate", fps, "-draw_mouse", "1", "-i", disp)
			vf = scale
		case "darwin":
			args = append(args, "-f", "avfoundation", "-framerate", fps, "-capture_cursor", "1", "-i", "1:none")
			vf = scale
		default:
			return nil, fmt.Errorf("no default screen capture for %s", runtime.GOOS)
		}
	}
	if p.encoder == "h264_vaapi" {
		args = append(args, "-vaapi_device", "/dev/dri/renderD128")
		if vf != "" {
			vf += ","
		}
		vf += "format=nv12,hwupload"
	}
	if vf != "" {
		args = append(args, "-vf", vf)
	}
	args = append(args, "-an", "-r", fps)
	args = append(args, encoderArgs(p.encoder, q)...)
	// Re-insert SPS/PPS before every keyframe so a client can (re)join at any keyframe.
	args = append(args, "-bsf:v", "dump_extra=freq=keyframe",
		"-f", "rtp", "-payload_type", "96", fmt.Sprintf("rtp://127.0.0.1:%d?pkt_size=1200", p.video.port()))
	return args, nil
}

func (p *Pipeline) audioArgs() []string {
	in := p.cfg.AudioInputArgs
	if len(in) == 0 {
		switch {
		case p.cfg.Audio == "test":
			in = []string{"-re", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"}
		case runtime.GOOS == "linux":
			in = []string{"-f", "pulse", "-i", "@DEFAULT_MONITOR@"}
		case runtime.GOOS == "windows":
			dev := findWindowsLoopback(p.cfg.FFmpeg)
			if dev == "" {
				return nil
			}
			in = []string{"-f", "dshow", "-audio_buffer_size", "20", "-i", "audio=" + dev}
		default:
			return nil
		}
	}
	args := []string{"-hide_banner", "-loglevel", "warning", "-fflags", "nobuffer"}
	args = append(args, in...)
	return append(args, "-vn", "-ac", "2", "-ar", "48000", "-c:a", "libopus", "-b:a", "128k",
		"-application", "lowdelay", "-frame_duration", "10",
		"-f", "rtp", "-payload_type", "111", fmt.Sprintf("rtp://127.0.0.1:%d?pkt_size=1200", p.audio.port()))
}

var dshowAudioRe = regexp.MustCompile(`"([^"]+)"\s+\(audio\)`)

// findWindowsLoopback picks a DirectShow device that records what the PC plays
// ("Stereo Mix", VB-Audio "CABLE Output", or screen-capture-recorder's virtual-audio-capturer).
func findWindowsLoopback(ffmpeg string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, ffmpeg, "-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy")
	hideWindow(cmd)
	out, _ := cmd.CombinedOutput()
	var devices []string
	for _, m := range dshowAudioRe.FindAllStringSubmatch(string(out), -1) {
		devices = append(devices, m[1])
	}
	for _, want := range []string{"virtual-audio-capturer", "cable output", "stereo mix", "stereomix", "what u hear", "wave out"} {
		for _, d := range devices {
			if strings.Contains(strings.ToLower(d), want) {
				return d
			}
		}
	}
	return ""
}
