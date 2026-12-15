// Package signal talks to the GameBridge server: REST calls authenticated with
// the host secret, and a persistent WebSocket for session signaling.
package signal

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/rand/v2"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// Message is the WebSocket envelope.
type Message struct {
	Type      string          `json:"type"`
	SessionID string          `json:"sessionId,omitempty"`
	Data      json.RawMessage `json:"data,omitempty"`
	GameID    string          `json:"gameId,omitempty"`
	Quality   json.RawMessage `json:"quality,omitempty"`
	UserID    string          `json:"userId,omitempty"`
	DeviceID  string          `json:"deviceId,omitempty"`
	Reason    string          `json:"reason,omitempty"`
	HostID    string          `json:"hostId,omitempty"`
	Secret    string          `json:"secret,omitempty"`
	Status    json.RawMessage `json:"status,omitempty"`
}

// Client is a host's connection to the server.
type Client struct {
	BaseURL string
	HostID  string
	Secret  string
	HTTP    *http.Client

	mu   sync.Mutex
	conn *websocket.Conn
}

// New creates a client.
func New(base, hostID, secret string) *Client {
	return &Client{BaseURL: strings.TrimRight(base, "/"), HostID: hostID, Secret: secret, HTTP: &http.Client{Timeout: 20 * time.Second}}
}

// APIError is a non-2xx response.
type APIError struct {
	Status int
	Body   string
}

func (e *APIError) Error() string { return fmt.Sprintf("server returned %d: %s", e.Status, e.Body) }

// Do performs a JSON request. Host-authenticated unless HostID is empty.
func (c *Client) Do(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, body)
	if err != nil {
		return err
	}
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.HostID != "" {
		req.Header.Set("Authorization", "Host "+c.HostID+":"+c.Secret)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode/100 != 2 {
		return &APIError{Status: resp.StatusCode, Body: string(b)}
	}
	if out != nil && len(b) > 0 {
		return json.Unmarshal(b, out)
	}
	return nil
}

// Registration is returned when a host registers.
type Registration struct {
	HostID      string `json:"hostId"`
	HostSecret  string `json:"hostSecret"`
	PairingCode string `json:"pairingCode"`
	ExpiresAt   string `json:"expiresAt"`
}

// Register creates a new, unpaired host record.
func Register(ctx context.Context, base, name, os string) (*Registration, error) {
	c := New(base, "", "")
	var r Registration
	err := c.Do(ctx, "POST", "/api/hosts/register", map[string]string{"name": name, "os": os}, &r)
	return &r, err
}

// NewPairingCode issues a fresh code for an existing host.
func (c *Client) NewPairingCode(ctx context.Context) (*Registration, error) {
	var r Registration
	err := c.Do(ctx, "POST", "/api/hosts/self/pairing-code", struct{}{}, &r)
	return &r, err
}

// Run keeps the WebSocket connected (with backoff) and delivers messages to handle.
func (c *Client) Run(ctx context.Context, handle func(Message), onConnect func()) {
	backoff := time.Second
	for ctx.Err() == nil {
		start := time.Now()
		err := c.runOnce(ctx, handle, onConnect)
		if ctx.Err() != nil {
			return
		}
		var ae *APIError
		if errors.As(err, &ae) && ae.Status == 401 {
			log.Printf("signal: host credentials rejected (host revoked?). Run `gamebridge-host pair` again.")
		}
		if time.Since(start) > time.Minute {
			backoff = time.Second
		}
		wait := backoff + time.Duration(rand.Int64N(int64(backoff/2)+1))
		log.Printf("signal: disconnected (%v); reconnecting in %s", err, wait.Round(time.Millisecond))
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		backoff = min(backoff*2, 30*time.Second)
	}
}

func (c *Client) wsURL() (string, error) {
	u, err := url.Parse(c.BaseURL)
	if err != nil {
		return "", err
	}
	switch u.Scheme {
	case "https":
		u.Scheme = "wss"
	default:
		u.Scheme = "ws"
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/ws"
	return u.String(), nil
}

func (c *Client) runOnce(ctx context.Context, handle func(Message), onConnect func()) error {
	u, err := c.wsURL()
	if err != nil {
		return err
	}
	d := websocket.Dialer{HandshakeTimeout: 15 * time.Second, Proxy: http.ProxyFromEnvironment}
	conn, _, err := d.DialContext(ctx, u, nil)
	if err != nil {
		return err
	}
	defer conn.Close()
	conn.SetReadLimit(1 << 20)
	if err := conn.WriteJSON(Message{Type: "auth", HostID: c.HostID, Secret: c.Secret}); err != nil {
		return err
	}
	var first Message
	_ = conn.SetReadDeadline(time.Now().Add(15 * time.Second))
	if err := conn.ReadJSON(&first); err != nil {
		return err
	}
	if first.Type != "auth.ok" {
		return &APIError{Status: 401, Body: first.Reason}
	}
	c.mu.Lock()
	c.conn = conn
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		c.conn = nil
		c.mu.Unlock()
	}()
	log.Printf("signal: connected to %s", c.BaseURL)
	if onConnect != nil {
		go onConnect()
	}

	// Keepalive: the server closes idle sockets; NAT/proxies drop them too.
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		t := time.NewTicker(20 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-stop:
				return
			case <-ctx.Done():
				conn.Close()
				return
			case <-t.C:
				_ = c.Send(Message{Type: "ping"})
			}
		}
	}()
	for {
		_ = conn.SetReadDeadline(time.Now().Add(70 * time.Second))
		var m Message
		if err := conn.ReadJSON(&m); err != nil {
			return err
		}
		if m.Type == "pong" {
			continue
		}
		handle(m)
	}
}

// Send writes a message if connected.
func (c *Client) Send(m Message) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn == nil {
		return errors.New("not connected")
	}
	_ = c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return c.conn.WriteJSON(m)
}
