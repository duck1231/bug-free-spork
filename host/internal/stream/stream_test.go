package stream

import (
	"os/exec"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"

	"github.com/duck1231/bug-free-spork/host/internal/config"
)

func TestQualityNormalize(t *testing.T) {
	q := Quality{Width: 9999, Height: 101, FPS: 500, BitrateKbps: 1}.Normalize()
	if q.Width != 3840 || q.Height != 240 || q.FPS != 120 || q.BitrateKbps != 500 {
		t.Fatalf("%+v", q)
	}
	if d := (Quality{}).Normalize(); d.Width != 1920 || d.FPS != 60 {
		t.Fatalf("defaults %+v", d)
	}
}

// TestEndToEndLoopback streams a real ffmpeg-encoded test pattern from a host
// Session to an in-process WebRTC client and checks packets arrive, including
// across an encoder restart (quality change).
func TestEndToEndLoopback(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg not installed")
	}
	if !ProbeEncoder("ffmpeg", "libx264") {
		t.Skip("libx264 unavailable")
	}

	client, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	var host *Session
	var hostMu sync.Mutex
	toClient := make(chan Signal, 32)
	host, err = NewSession("t1", nil, Callbacks{SendSignal: func(s Signal) { toClient <- s }})
	if err != nil {
		t.Fatal(err)
	}
	defer host.Close()

	for _, k := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeVideo, webrtc.RTPCodecTypeAudio} {
		if _, err := client.AddTransceiverFromKind(k, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
			t.Fatal(err)
		}
	}
	ordered := false
	var zero uint16
	if _, err := client.CreateDataChannel("input", &webrtc.DataChannelInit{Ordered: &ordered, MaxRetransmits: &zero}); err != nil {
		t.Fatal(err)
	}

	var videoPkts, audioPkts atomic.Int64
	var videoMime atomic.Value
	client.OnTrack(func(tr *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		if tr.Kind() == webrtc.RTPCodecTypeVideo {
			videoMime.Store(tr.Codec().MimeType)
		}
		for {
			if _, _, err := tr.ReadRTP(); err != nil {
				return
			}
			if tr.Kind() == webrtc.RTPCodecTypeVideo {
				videoPkts.Add(1)
			} else {
				audioPkts.Add(1)
			}
		}
	})
	client.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c != nil {
			ci := c.ToJSON()
			hostMu.Lock()
			_ = host.HandleSignal(Signal{Candidate: &ci})
			hostMu.Unlock()
		}
	})

	offer, err := client.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := client.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	hostMu.Lock()
	err = host.HandleSignal(Signal{SDP: client.LocalDescription()})
	hostMu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		for s := range toClient {
			if s.SDP != nil {
				_ = client.SetRemoteDescription(*s.SDP)
			} else if s.Candidate != nil {
				_ = client.AddICECandidate(*s.Candidate)
			}
		}
	}()

	p, err := NewPipeline(config.Capture{FFmpeg: "ffmpeg", Video: "test", Audio: "test"}, "libx264", host.Video, host.Audio)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Stop()
	if err := p.Start(Quality{Width: 640, Height: 360, FPS: 30, BitrateKbps: 1500}); err != nil {
		t.Fatal(err)
	}

	waitFor := func(what string, cond func() bool) {
		deadline := time.Now().Add(20 * time.Second)
		for !cond() {
			if time.Now().After(deadline) {
				t.Fatalf("timeout waiting for %s (video=%d audio=%d relayed=%d)", what, videoPkts.Load(), audioPkts.Load(), p.VideoPackets())
			}
			time.Sleep(50 * time.Millisecond)
		}
	}
	waitFor("video+audio", func() bool { return videoPkts.Load() > 50 && audioPkts.Load() > 20 })
	if m, _ := videoMime.Load().(string); m != webrtc.MimeTypeH264 {
		t.Fatalf("negotiated %q", m)
	}
	if pair := host.SelectedPair(); pair == "" {
		t.Fatal("no selected candidate pair")
	}

	before := videoPkts.Load()
	if err := p.Start(Quality{Width: 1280, Height: 720, FPS: 30, BitrateKbps: 3000}); err != nil {
		t.Fatal(err)
	}
	waitFor("video after restart", func() bool { return videoPkts.Load() > before+100 })
	if q := p.Quality(); q.Width != 1280 {
		t.Fatalf("quality not applied: %+v", q)
	}
}
