package server

import (
	"encoding/json"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// Signaling hub: relays WebRTC offers/answers/candidates between a user's
// devices and the PCs they own. Mirrors server/src/hub.ts.

type conn struct {
	ws *websocket.Conn
	mu sync.Mutex
}

func (c *conn) send(v any) {
	c.mu.Lock()
	defer c.mu.Unlock()
	_ = c.ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
	_ = c.ws.WriteJSON(v)
}

type clientConn struct {
	*conn
	userID, deviceID, ip string
}

type hostConn struct {
	*conn
	hostID string
	userID string
	status json.RawMessage
}

type session struct {
	id, hostID, userID, deviceID, gameID string
	client                               *clientConn
	created                              time.Time
}

type hub struct {
	s        *Server
	mu       sync.Mutex
	hosts    map[string]*hostConn
	clients  map[*clientConn]bool
	sessions map[string]*session
}

func newHub(s *Server) *hub {
	return &hub{s: s, hosts: map[string]*hostConn{}, clients: map[*clientConn]bool{}, sessions: map[string]*session{}}
}

type msg map[string]any

func (h *hub) online(hostID string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.hosts[hostID] != nil
}

func (h *hub) hostStatus(hostID string) json.RawMessage {
	h.mu.Lock()
	defer h.mu.Unlock()
	if hc := h.hosts[hostID]; hc != nil && hc.status != nil {
		return hc.status
	}
	return nil
}

func (h *hub) accept(ws *websocket.Conn, ip string) {
	ws.SetReadLimit(64 << 10)
	c := &conn{ws: ws}
	_ = ws.SetReadDeadline(time.Now().Add(10 * time.Second))
	var first struct {
		Type   string `json:"type"`
		Token  string `json:"token"`
		HostID string `json:"hostId"`
		Secret string `json:"secret"`
	}
	if err := ws.ReadJSON(&first); err != nil || first.Type != "auth" {
		ws.Close()
		return
	}
	switch {
	case first.Token != "":
		cl, err := h.s.clientFromToken(first.Token)
		if err != nil {
			c.send(msg{"type": "auth.error", "reason": "unauthorized"})
			ws.Close()
			return
		}
		h.runClient(&clientConn{conn: c, userID: cl.Sub, deviceID: cl.Did, ip: ip})
	case first.HostID != "":
		userID, ok := h.s.hostAuth(first.HostID, first.Secret)
		if !ok {
			c.send(msg{"type": "auth.error", "reason": "unauthorized"})
			ws.Close()
			return
		}
		h.runHost(&hostConn{conn: c, hostID: first.HostID, userID: userID}, ip)
	default:
		ws.Close()
	}
}

func (h *hub) runClient(c *clientConn) {
	h.mu.Lock()
	h.clients[c] = true
	var online []*hostConn
	for _, hc := range h.hosts {
		if hc.userID == c.userID {
			online = append(online, hc)
		}
	}
	h.mu.Unlock()
	c.send(msg{"type": "auth.ok", "userId": c.userID, "deviceId": c.deviceID})
	for _, hc := range online {
		c.send(msg{"type": "host.status", "hostId": hc.hostID, "online": true, "status": rawOr(hc.status)})
	}
	defer func() {
		h.mu.Lock()
		delete(h.clients, c)
		var mine []string
		for id, s := range h.sessions {
			if s.client == c {
				mine = append(mine, id)
			}
		}
		h.mu.Unlock()
		for _, id := range mine {
			h.endSession(id, "client disconnected", "client")
		}
	}()
	for {
		_ = c.ws.SetReadDeadline(time.Now().Add(90 * time.Second))
		var m map[string]json.RawMessage
		if err := c.ws.ReadJSON(&m); err != nil {
			return
		}
		h.onClient(c, m)
	}
}

func str(m map[string]json.RawMessage, k string) string {
	var s string
	_ = json.Unmarshal(m[k], &s)
	return s
}

func rawOr(r json.RawMessage) any {
	if len(r) == 0 {
		return msg{}
	}
	return r
}

func (h *hub) onClient(c *clientConn, m map[string]json.RawMessage) {
	switch str(m, "type") {
	case "ping":
		c.send(msg{"type": "pong"})
	case "session.start":
		hostID := str(m, "hostId")
		h.mu.Lock()
		hc := h.hosts[hostID]
		h.mu.Unlock()
		reqID := rawOr(m["requestId"])
		if hc == nil || hc.userID != c.userID {
			reason := "host offline"
			if hc != nil {
				reason = "forbidden"
			}
			c.send(msg{"type": "session.error", "requestId": reqID, "reason": reason})
			return
		}
		gameID := str(m, "gameId")
		if len(gameID) > 200 {
			gameID = gameID[:200]
		}
		s := &session{id: uuid(), hostID: hostID, userID: c.userID, deviceID: c.deviceID, gameID: gameID, client: c, created: time.Now()}
		h.mu.Lock()
		h.sessions[s.id] = s
		h.mu.Unlock()
		c.send(msg{"type": "session.created", "requestId": reqID, "sessionId": s.id})
		req := msg{"type": "session.request", "sessionId": s.id, "userId": c.userID, "deviceId": c.deviceID}
		if gameID != "" {
			req["gameId"] = gameID
		}
		if q := m["quality"]; len(q) > 0 && q[0] == '{' {
			req["quality"] = q
		}
		hc.send(req)
		h.s.log(c.userID, hostID, c.deviceID, "session.start", msg{"gameId": gameID}, c.ip)
		if gameID != "" {
			_, _ = h.s.db.Exec(`INSERT INTO play_history (user_id, host_id, game_id, last_played) VALUES (?,?,?,?)
				ON CONFLICT (user_id, host_id, game_id) DO UPDATE SET last_played=excluded.last_played, sessions=sessions+1`, c.userID, hostID, gameID, nowMs())
		}
	case "signal":
		h.mu.Lock()
		s := h.sessions[str(m, "sessionId")]
		var hc *hostConn
		if s != nil && s.client == c {
			hc = h.hosts[s.hostID]
		}
		h.mu.Unlock()
		if hc != nil {
			hc.send(msg{"type": "signal", "sessionId": s.id, "data": rawOr(m["data"])})
		}
	case "session.end":
		h.mu.Lock()
		s := h.sessions[str(m, "sessionId")]
		h.mu.Unlock()
		if s != nil && s.client == c {
			h.endSession(s.id, "ended by client", "client")
		}
	}
}

func (h *hub) runHost(hc *hostConn, ip string) {
	h.mu.Lock()
	if prev := h.hosts[hc.hostID]; prev != nil {
		prev.ws.Close()
	}
	h.hosts[hc.hostID] = hc
	h.mu.Unlock()
	_, _ = h.s.db.Exec("UPDATE hosts SET last_seen_at=? WHERE id=?", nowMs(), hc.hostID)
	hc.send(msg{"type": "auth.ok"})
	if hc.userID != "" {
		h.s.log(hc.userID, hc.hostID, "", "host.online", nil, ip)
	}
	h.toUser(hc.userID, msg{"type": "host.status", "hostId": hc.hostID, "online": true, "status": msg{}})
	defer func() {
		h.mu.Lock()
		if h.hosts[hc.hostID] != hc {
			h.mu.Unlock()
			return
		}
		delete(h.hosts, hc.hostID)
		var mine []string
		for id, s := range h.sessions {
			if s.hostID == hc.hostID {
				mine = append(mine, id)
			}
		}
		h.mu.Unlock()
		for _, id := range mine {
			h.endSession(id, "host went offline", "host")
		}
		h.toUser(hc.userID, msg{"type": "host.status", "hostId": hc.hostID, "online": false})
		_, _ = h.s.db.Exec("UPDATE hosts SET last_seen_at=? WHERE id=?", nowMs(), hc.hostID)
	}()
	for {
		_ = hc.ws.SetReadDeadline(time.Now().Add(90 * time.Second))
		var m map[string]json.RawMessage
		if err := hc.ws.ReadJSON(&m); err != nil {
			return
		}
		switch t := str(m, "type"); t {
		case "ping":
			hc.send(msg{"type": "pong"})
		case "status":
			st := m["status"]
			if len(st) == 0 || st[0] != '{' {
				st = json.RawMessage("{}")
			}
			h.mu.Lock()
			hc.status = st
			h.mu.Unlock()
			_, _ = h.s.db.Exec("UPDATE hosts SET last_status=?, last_seen_at=? WHERE id=?", string(st), nowMs(), hc.hostID)
			h.toUser(hc.userID, msg{"type": "host.status", "hostId": hc.hostID, "online": true, "status": st})
		case "signal", "session.ready", "session.event":
			h.mu.Lock()
			s := h.sessions[str(m, "sessionId")]
			h.mu.Unlock()
			if s != nil && s.hostID == hc.hostID {
				s.client.send(msg{"type": t, "sessionId": s.id, "data": rawOr(m["data"])})
			}
		case "session.end":
			h.mu.Lock()
			s := h.sessions[str(m, "sessionId")]
			h.mu.Unlock()
			if s != nil && s.hostID == hc.hostID {
				reason := str(m, "reason")
				if reason == "" {
					reason = "ended by host"
				}
				h.endSession(s.id, reason, "host")
			}
		}
	}
}

func (h *hub) endSession(id, reason, by string) {
	h.mu.Lock()
	s := h.sessions[id]
	delete(h.sessions, id)
	var hc *hostConn
	if s != nil {
		hc = h.hosts[s.hostID]
	}
	h.mu.Unlock()
	if s == nil {
		return
	}
	if by != "client" {
		s.client.send(msg{"type": "session.end", "sessionId": id, "reason": reason})
	}
	if hc != nil && by != "host" {
		hc.send(msg{"type": "session.end", "sessionId": id, "reason": reason})
	}
	h.s.log(s.userID, s.hostID, s.deviceID, "session.end", msg{"reason": reason, "seconds": int(time.Since(s.created).Seconds())}, "")
}

func (h *hub) hostPaired(hostID, userID string) {
	h.mu.Lock()
	hc := h.hosts[hostID]
	if hc != nil {
		hc.userID = userID
	}
	h.mu.Unlock()
	if hc != nil {
		hc.send(msg{"type": "paired"})
		h.toUser(userID, msg{"type": "host.status", "hostId": hostID, "online": true, "status": rawOr(hc.status)})
	}
}

func (h *hub) command(hostID string, m msg) bool {
	h.mu.Lock()
	hc := h.hosts[hostID]
	h.mu.Unlock()
	if hc == nil {
		return false
	}
	hc.send(m)
	return true
}

func (h *hub) revokeDevice(deviceID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.clients {
		if c.deviceID == deviceID {
			c.mu.Lock()
			_ = c.ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4403, "device revoked"), time.Now().Add(time.Second))
			c.mu.Unlock()
			c.ws.Close()
		}
	}
}

func (h *hub) revokeHost(hostID string) {
	h.mu.Lock()
	hc := h.hosts[hostID]
	h.mu.Unlock()
	if hc != nil {
		hc.mu.Lock()
		_ = hc.ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4403, "host revoked"), time.Now().Add(time.Second))
		hc.mu.Unlock()
		hc.ws.Close()
	}
}

func (h *hub) toUser(userID string, m msg) {
	if userID == "" {
		return
	}
	h.mu.Lock()
	var targets []*clientConn
	for c := range h.clients {
		if c.userID == userID {
			targets = append(targets, c)
		}
	}
	h.mu.Unlock()
	for _, c := range targets {
		c.send(m)
	}
}

func clientIP(remote string) string {
	if i := strings.LastIndex(remote, ":"); i > 0 {
		return strings.Trim(remote[:i], "[]")
	}
	return remote
}
