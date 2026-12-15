package stream

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"sync"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
)

// ICEServer mirrors RTCIceServer as returned by the GameBridge server.
type ICEServer struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username,omitempty"`
	Credential string   `json:"credential,omitempty"`
}

// Signal is a message exchanged with the client through the signaling server.
type Signal struct {
	SDP       *webrtc.SessionDescription `json:"sdp,omitempty"`
	Candidate *webrtc.ICECandidateInit   `json:"candidate,omitempty"`
}

// Callbacks connect a Session to the rest of the host.
type Callbacks struct {
	SendSignal func(Signal)
	OnInput    func(data []byte)
	OnControl  func(s *Session, msg map[string]any)
	OnState    func(s *Session, state webrtc.PeerConnectionState)
}

// Session is one client connection: a PeerConnection with a video track,
// an audio track and data channels: "input" (unordered, no retransmits) for
// gamepad state and mouse motion, "input-r" (reliable) for key/button edges,
// and "control" (reliable) for quality changes and status.
type Session struct {
	ID    string
	pc    *webrtc.PeerConnection
	Video *webrtc.TrackLocalStaticRTP
	Audio *webrtc.TrackLocalStaticRTP
	cb    Callbacks

	mu        sync.Mutex
	control   *webrtc.DataChannel
	pending   []webrtc.ICECandidateInit
	remoteSet bool
	closed    bool
}

// NewSession creates the PeerConnection. The client is the offerer.
func NewSession(id string, servers []ICEServer, cb Callbacks) (*Session, error) {
	var se webrtc.SettingEngine
	// Resolve browsers' obfuscated "*.local" host candidates so LAN connections stay direct.
	se.SetICEMulticastDNSMode(ice.MulticastDNSModeQueryOnly)
	se.SetICETimeouts(5*time.Second, 15*time.Second, 1*time.Second)

	m := &webrtc.MediaEngine{}
	if err := m.RegisterDefaultCodecs(); err != nil {
		return nil, err
	}
	api := webrtc.NewAPI(webrtc.WithMediaEngine(m), webrtc.WithSettingEngine(se))

	conf := webrtc.Configuration{}
	for _, s := range servers {
		conf.ICEServers = append(conf.ICEServers, webrtc.ICEServer{URLs: s.URLs, Username: s.Username, Credential: s.Credential})
	}
	pc, err := api.NewPeerConnection(conf)
	if err != nil {
		return nil, err
	}
	s := &Session{ID: id, pc: pc, cb: cb}

	s.Video, err = webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{
		MimeType:    webrtc.MimeTypeH264,
		ClockRate:   90000,
		SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
	}, "video", "gamebridge")
	if err != nil {
		pc.Close()
		return nil, err
	}
	s.Audio, err = webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}, "audio", "gamebridge")
	if err != nil {
		pc.Close()
		return nil, err
	}

	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c == nil {
			return
		}
		init := c.ToJSON()
		cb.SendSignal(Signal{Candidate: &init})
	})
	pc.OnConnectionStateChange(func(st webrtc.PeerConnectionState) {
		log.Printf("session %s: %s", id, st)
		if cb.OnState != nil {
			cb.OnState(s, st)
		}
	})
	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		switch dc.Label() {
		case "input", "input-r": // unreliable (gamepad state, mouse motion) and reliable (keys, buttons)
			dc.OnMessage(func(m webrtc.DataChannelMessage) {
				if cb.OnInput != nil {
					cb.OnInput(m.Data)
				}
			})
		case "control":
			s.mu.Lock()
			s.control = dc
			s.mu.Unlock()
			dc.OnMessage(func(m webrtc.DataChannelMessage) {
				var msg map[string]any
				if json.Unmarshal(m.Data, &msg) == nil && cb.OnControl != nil {
					cb.OnControl(s, msg)
				}
			})
		default:
			dc.Close()
		}
	})
	return s, nil
}

// SelectedPair describes the active ICE candidate pair (local/remote type), e.g. "host/srflx".
func (s *Session) SelectedPair() string {
	for _, st := range s.pc.GetStats() {
		if p, ok := st.(webrtc.ICECandidatePairStats); ok && p.Nominated && p.State == webrtc.StatsICECandidatePairStateSucceeded {
			var lt, rt string
			for _, x := range s.pc.GetStats() {
				if c, ok := x.(webrtc.ICECandidateStats); ok {
					if c.ID == p.LocalCandidateID {
						lt = c.CandidateType.String()
					}
					if c.ID == p.RemoteCandidateID {
						rt = c.CandidateType.String()
					}
				}
			}
			return lt + "/" + rt
		}
	}
	return ""
}

// HandleSignal processes an offer or ICE candidate from the client.
func (s *Session) HandleSignal(sig Signal) error {
	if sig.SDP != nil {
		if sig.SDP.Type != webrtc.SDPTypeOffer {
			return fmt.Errorf("expected offer, got %s", sig.SDP.Type)
		}
		if err := s.pc.SetRemoteDescription(*sig.SDP); err != nil {
			return err
		}
		vs, err := s.pc.AddTrack(s.Video)
		if err != nil {
			return err
		}
		as, err := s.pc.AddTrack(s.Audio)
		if err != nil {
			return err
		}
		go s.readRTCP(vs)
		go s.readRTCP(as)
		answer, err := s.pc.CreateAnswer(nil)
		if err != nil {
			return err
		}
		if err := s.pc.SetLocalDescription(answer); err != nil {
			return err
		}
		s.mu.Lock()
		s.remoteSet = true
		pending := s.pending
		s.pending = nil
		s.mu.Unlock()
		for _, c := range pending {
			_ = s.pc.AddICECandidate(c)
		}
		s.cb.SendSignal(Signal{SDP: s.pc.LocalDescription()})
		return nil
	}
	if sig.Candidate != nil {
		s.mu.Lock()
		if !s.remoteSet {
			s.pending = append(s.pending, *sig.Candidate)
			s.mu.Unlock()
			return nil
		}
		s.mu.Unlock()
		return s.pc.AddICECandidate(*sig.Candidate)
	}
	return errors.New("empty signal")
}

// readRTCP drains RTCP so pion's interceptors (NACK retransmission, receiver reports) work.
func (s *Session) readRTCP(sender *webrtc.RTPSender) {
	buf := make([]byte, 1500)
	for {
		if _, _, err := sender.Read(buf); err != nil {
			return
		}
	}
}

// SendControl sends a JSON message on the control channel.
func (s *Session) SendControl(v any) error {
	s.mu.Lock()
	dc := s.control
	s.mu.Unlock()
	if dc == nil || dc.ReadyState() != webrtc.DataChannelStateOpen {
		return errors.New("control channel not open")
	}
	b, _ := json.Marshal(v)
	return dc.SendText(string(b))
}

// Close ends the session.
func (s *Session) Close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	s.mu.Unlock()
	_ = s.pc.Close()
}
