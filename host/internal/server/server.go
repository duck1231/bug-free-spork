package server

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"net/http"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

type sqlNullString = sql.NullString

// Options configures the embedded server.
type Options struct {
	DBPath     string
	JWTSecret  []byte
	Static     fs.FS // built web client (index.html, app.js, ...); may be nil
	Downloads  fs.FS // optional files served under /download/ (e.g. the Android APK)
	STUN       []string
	TURN       []string
	TURNSecret string
	AccessTTL  time.Duration
	RefreshTTL time.Duration
}

// AndroidOrigin is the secure origin the Android app serves its bundled UI from.
const AndroidOrigin = "https://appassets.androidplatform.net"

// Server is the HTTP + WebSocket backend.
type Server struct {
	opt Options
	db  *sql.DB
	hub *hub
	rl  *limiter
	mux *http.ServeMux
}

// New opens the database and builds the routes.
func New(o Options) (*Server, error) {
	if len(o.JWTSecret) < 32 {
		return nil, errors.New("JWT secret must be at least 32 bytes")
	}
	if o.AccessTTL == 0 {
		o.AccessTTL = 15 * time.Minute
	}
	if o.RefreshTTL == 0 {
		o.RefreshTTL = 60 * 24 * time.Hour
	}
	db, err := openDB(o.DBPath)
	if err != nil {
		return nil, err
	}
	s := &Server{opt: o, db: db, rl: newLimiter(), mux: http.NewServeMux()}
	s.hub = newHub(s)
	s.routes()
	go s.gc()
	return s, nil
}

// Close releases the database.
func (s *Server) Close() error { return s.db.Close() }

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	// The Android app serves the UI from its own bundled files at this origin and calls the API cross-origin.
	if o := r.Header.Get("Origin"); o == AndroidOrigin && strings.HasPrefix(r.URL.Path, "/api/") {
		w.Header().Set("Access-Control-Allow-Origin", o)
		w.Header().Set("Vary", "Origin")
		if r.Method == http.MethodOptions {
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE")
			w.Header().Set("Access-Control-Allow-Headers", "authorization, content-type")
			w.Header().Set("Access-Control-Allow-Private-Network", "true")
			w.Header().Set("Access-Control-Max-Age", "600")
			w.WriteHeader(http.StatusNoContent)
			return
		}
	}
	s.mux.ServeHTTP(w, r)
}

// ---------------------------------------------------------------------------

type httpErr struct {
	status int
	msg    string
}

func (e *httpErr) Error() string      { return e.msg }
func fail(status int, m string) error { return &httpErr{status, m} }

type ctx struct {
	w      http.ResponseWriter
	r      *http.Request
	userID string
	device string
	hostID string
	hostUs string
	body   map[string]any
}

func (c *ctx) ip() string { return clientIP(c.r.RemoteAddr) }

func (c *ctx) s(k string, max int) string {
	v, _ := c.body[k].(string)
	v = strings.TrimSpace(v)
	if v == "" || len(v) > max {
		return ""
	}
	return v
}

type handler func(c *ctx) (any, error)

type auth int

const (
	public auth = iota
	user
	host
)

func (s *Server) handle(pattern string, a auth, limit int, per time.Duration, h handler) {
	s.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		c := &ctx{w: w, r: r}
		out, err := func() (any, error) {
			if !s.rl.allow("all:"+c.ip(), 600, time.Minute) {
				return nil, fail(429, "Too many requests, slow down")
			}
			switch a {
			case user:
				if err := s.authUser(c); err != nil {
					return nil, err
				}
			case host:
				if err := s.authHost(c); err != nil {
					return nil, err
				}
			}
			if limit > 0 {
				key := pattern + ":" + c.ip()
				if c.userID != "" {
					key = pattern + ":" + c.userID
				}
				if !s.rl.allow(key, limit, per) {
					return nil, fail(429, "Too many attempts, try again later")
				}
			}
			if r.Body != nil && (r.Method == "POST" || r.Method == "PUT" || r.Method == "PATCH") {
				b, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
				if err != nil {
					return nil, fail(400, "bad body")
				}
				if len(b) > 0 && json.Unmarshal(b, &c.body) != nil {
					return nil, fail(400, "invalid JSON")
				}
			}
			if c.body == nil {
				c.body = map[string]any{}
			}
			return h(c)
		}()
		w.Header().Set("Content-Type", "application/json")
		if err != nil {
			var he *httpErr
			status, m := 500, "internal error"
			if errors.As(err, &he) {
				status, m = he.status, he.msg
			} else {
				log.Printf("server: %s %s: %v", r.Method, r.URL.Path, err)
			}
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": m})
			return
		}
		_ = json.NewEncoder(w).Encode(out)
	})
}

func (s *Server) clientFromToken(tok string) (claims, error) {
	cl, err := verifyJWT(s.opt.JWTSecret, tok)
	if err != nil {
		return cl, err
	}
	var one int
	if s.db.QueryRow("SELECT 1 FROM devices WHERE id=? AND user_id=? AND revoked_at IS NULL", cl.Did, cl.Sub).Scan(&one) != nil {
		return cl, errors.New("device revoked")
	}
	return cl, nil
}

func (s *Server) authUser(c *ctx) error {
	h := c.r.Header.Get("Authorization")
	if !strings.HasPrefix(h, "Bearer ") {
		return fail(401, "missing token")
	}
	cl, err := verifyJWT(s.opt.JWTSecret, h[7:])
	if err != nil {
		return fail(401, "invalid or expired token")
	}
	var one int
	if s.db.QueryRow("SELECT 1 FROM devices WHERE id=? AND user_id=? AND revoked_at IS NULL", cl.Did, cl.Sub).Scan(&one) != nil {
		return fail(401, "device signed out")
	}
	c.userID, c.device = cl.Sub, cl.Did
	return nil
}

var hostAuthRe = regexp.MustCompile(`^Host ([0-9a-f-]{36}):(.+)$`)

func (s *Server) hostAuth(id, secret string) (userID string, ok bool) {
	var hash string
	var uid sql.NullString
	if s.db.QueryRow("SELECT user_id, secret_hash FROM hosts WHERE id=? AND revoked_at IS NULL", id).Scan(&uid, &hash) != nil {
		return "", false
	}
	if !safeEqual(sha(secret), hash) {
		return "", false
	}
	return uid.String, true
}

func (s *Server) authHost(c *ctx) error {
	m := hostAuthRe.FindStringSubmatch(c.r.Header.Get("Authorization"))
	if m == nil {
		return fail(401, "missing host credentials")
	}
	uid, ok := s.hostAuth(m[1], m[2])
	if !ok {
		return fail(401, "invalid host credentials")
	}
	c.hostID, c.hostUs = m[1], uid
	return nil
}

func (s *Server) log(userID, hostID, deviceID, event string, detail any, ip string) {
	d, _ := json.Marshal(detail)
	if detail == nil {
		d = []byte("{}")
	}
	_, _ = s.db.Exec("INSERT INTO connection_logs (user_id, host_id, device_id, event, detail, ip, created_at) VALUES (?,?,?,?,?,?,?)",
		nullStr(userID), nullStr(hostID), nullStr(deviceID), event, string(d), nullStr(ip), nowMs())
}

func nullStr(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func (s *Server) gc() {
	for range time.Tick(10 * time.Minute) {
		_, _ = s.db.Exec("DELETE FROM pairing_codes WHERE expires_at < ?", nowMs())
		_, _ = s.db.Exec("DELETE FROM hosts WHERE user_id IS NULL AND created_at < ?", nowMs()-7*24*3600*1000)
	}
}

// ---------------------------------------------------------------------------

func (s *Server) routes() {
	ok := map[string]bool{"ok": true}

	s.handle("GET /api/config", public, 0, 0, func(c *ctx) (any, error) {
		return map[string]any{"googleClientId": nil, "appleClientId": nil, "mode": "local"}, nil
	})
	s.handle("GET /api/health", public, 0, 0, func(c *ctx) (any, error) { return ok, s.db.Ping() })

	issue := func(c *ctx, userID string) (any, error) {
		refresh := randomToken()
		name := c.s("deviceName", 80)
		if name == "" {
			name = "Web browser"
		}
		platform := c.s("platform", 30)
		if platform == "" {
			platform = "web"
		}
		id := uuid()
		now := nowMs()
		if _, err := s.db.Exec("INSERT INTO devices (id, user_id, name, platform, refresh_token_hash, refresh_expires_at, created_at, last_seen_at, last_ip) VALUES (?,?,?,?,?,?,?,?,?)",
			id, userID, name, platform, sha(refresh), now+s.opt.RefreshTTL.Milliseconds(), now, now, c.ip()); err != nil {
			return nil, err
		}
		s.log(userID, "", id, "login", map[string]string{"platform": platform}, c.ip())
		return s.tokens(userID, id, refresh), nil
	}

	s.handle("POST /api/auth/register", public, 10, time.Minute, func(c *ctx) (any, error) {
		email, _ := c.body["email"].(string)
		pw, _ := c.body["password"].(string)
		if !validEmail(email) {
			return nil, fail(400, "A valid email address is required")
		}
		if !validPassword(pw) {
			return nil, fail(400, "Password must be at least 10 characters")
		}
		hash, err := hashPassword(pw)
		if err != nil {
			return nil, err
		}
		name := c.s("displayName", 60)
		if name == "" {
			name = strings.Split(email, "@")[0]
		}
		id := uuid()
		if _, err := s.db.Exec("INSERT INTO users (id, email, password_hash, display_name, created_at) VALUES (?,?,?,?,?)", id, strings.ToLower(email), hash, name, nowMs()); err != nil {
			if strings.Contains(err.Error(), "UNIQUE") {
				return nil, fail(409, "An account with this email already exists")
			}
			return nil, err
		}
		return issue(c, id)
	})

	s.handle("POST /api/auth/login", public, 10, time.Minute, func(c *ctx) (any, error) {
		email, _ := c.body["email"].(string)
		pw, _ := c.body["password"].(string)
		if !validEmail(email) || pw == "" {
			return nil, fail(400, "Email and password are required")
		}
		var id string
		var hash sql.NullString
		err := s.db.QueryRow("SELECT id, password_hash FROM users WHERE lower(email)=lower(?)", email).Scan(&id, &hash)
		if err != nil || !verifyPassword(pw, hash) {
			if id != "" {
				s.log(id, "", "", "login.failed", nil, c.ip())
			}
			return nil, fail(401, "Wrong email or password")
		}
		return issue(c, id)
	})

	s.handle("POST /api/auth/oidc", public, 20, time.Minute, func(c *ctx) (any, error) {
		return nil, fail(400, "Sign-in provider not configured")
	})

	s.handle("POST /api/auth/refresh", public, 30, time.Minute, func(c *ctx) (any, error) {
		tok := c.s("refreshToken", 200)
		if tok == "" {
			return nil, fail(400, "refreshToken required")
		}
		next := randomToken()
		now := nowMs()
		var id, uid string
		err := s.db.QueryRow(`UPDATE devices SET refresh_token_hash=?, last_seen_at=?, last_ip=?, refresh_expires_at=?
			WHERE refresh_token_hash=? AND revoked_at IS NULL AND refresh_expires_at > ? RETURNING id, user_id`,
			sha(next), now, c.ip(), now+s.opt.RefreshTTL.Milliseconds(), sha(tok), now).Scan(&id, &uid)
		if err != nil {
			return nil, fail(401, "Session expired, please sign in again")
		}
		return s.tokens(uid, id, next), nil
	})

	s.handle("POST /api/auth/logout", user, 0, 0, func(c *ctx) (any, error) {
		_, _ = s.db.Exec("UPDATE devices SET revoked_at=? WHERE id=?", nowMs(), c.device)
		s.hub.revokeDevice(c.device)
		s.log(c.userID, "", c.device, "logout", nil, c.ip())
		return ok, nil
	})

	s.handle("GET /api/me", user, 0, 0, func(c *ctx) (any, error) {
		var email, name, settings string
		var hash sql.NullString
		var created int64
		if err := s.db.QueryRow("SELECT email, display_name, settings, password_hash, created_at FROM users WHERE id=?", c.userID).Scan(&email, &name, &settings, &hash, &created); err != nil {
			return nil, err
		}
		return map[string]any{"id": c.userID, "email": email, "displayName": name, "settings": json.RawMessage(settings),
			"createdAt": isoMs(sql.NullInt64{Int64: created, Valid: true}), "hasPassword": hash.Valid, "providers": []string{}, "deviceId": c.device}, nil
	})

	s.handle("PATCH /api/me", user, 0, 0, func(c *ctx) (any, error) {
		name := c.s("displayName", 60)
		if name == "" {
			return nil, fail(400, "displayName required")
		}
		_, err := s.db.Exec("UPDATE users SET display_name=? WHERE id=?", name, c.userID)
		return ok, err
	})

	s.handle("PUT /api/me/settings", user, 0, 0, func(c *ctx) (any, error) {
		b, _ := json.Marshal(c.body)
		if len(b) > 256<<10 {
			return nil, fail(400, "settings too large")
		}
		if _, err := s.db.Exec("UPDATE users SET settings=? WHERE id=?", string(b), c.userID); err != nil {
			return nil, err
		}
		s.hub.toUser(c.userID, msg{"type": "settings.updated", "deviceId": c.device})
		return ok, nil
	})

	s.handle("POST /api/me/password", user, 5, time.Minute, func(c *ctx) (any, error) {
		var hash sql.NullString
		_ = s.db.QueryRow("SELECT password_hash FROM users WHERE id=?", c.userID).Scan(&hash)
		cur, _ := c.body["currentPassword"].(string)
		if hash.Valid && !verifyPassword(cur, hash) {
			return nil, fail(401, "Current password is wrong")
		}
		pw, _ := c.body["newPassword"].(string)
		if !validPassword(pw) {
			return nil, fail(400, "Password must be at least 10 characters")
		}
		nh, err := hashPassword(pw)
		if err != nil {
			return nil, err
		}
		_, _ = s.db.Exec("UPDATE users SET password_hash=? WHERE id=?", nh, c.userID)
		rows, err := s.db.Query("UPDATE devices SET revoked_at=? WHERE user_id=? AND id<>? AND revoked_at IS NULL RETURNING id", nowMs(), c.userID, c.device)
		if err != nil {
			return nil, err
		}
		var ids []string
		for rows.Next() {
			var id string
			_ = rows.Scan(&id)
			ids = append(ids, id)
		}
		rows.Close()
		for _, id := range ids {
			s.hub.revokeDevice(id)
		}
		return map[string]any{"ok": true, "signedOut": len(ids)}, nil
	})

	s.handle("GET /api/devices", user, 0, 0, func(c *ctx) (any, error) {
		rows, err := s.db.Query("SELECT id, name, platform, created_at, last_seen_at, last_ip FROM devices WHERE user_id=? AND revoked_at IS NULL ORDER BY last_seen_at DESC", c.userID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := []map[string]any{}
		for rows.Next() {
			var id, name, platform string
			var created, seen sql.NullInt64
			var ip sql.NullString
			_ = rows.Scan(&id, &name, &platform, &created, &seen, &ip)
			out = append(out, map[string]any{"id": id, "name": name, "platform": platform, "createdAt": isoMs(created), "lastSeenAt": isoMs(seen), "lastIp": nullStr(ip.String), "current": id == c.device})
		}
		return out, nil
	})

	s.handle("DELETE /api/devices/{id}", user, 0, 0, func(c *ctx) (any, error) {
		id := c.r.PathValue("id")
		res, _ := s.db.Exec("UPDATE devices SET revoked_at=? WHERE id=? AND user_id=? AND revoked_at IS NULL", nowMs(), id, c.userID)
		if n, _ := res.RowsAffected(); n == 0 {
			return nil, fail(404, "device not found")
		}
		s.hub.revokeDevice(id)
		s.log(c.userID, "", c.device, "device.revoked", map[string]string{"revoked": id}, c.ip())
		return ok, nil
	})

	s.handle("GET /api/logs", user, 0, 0, func(c *ctx) (any, error) {
		rows, err := s.db.Query(`SELECT l.event, l.detail, l.ip, l.created_at, h.name, d.name FROM connection_logs l
			LEFT JOIN hosts h ON h.id=l.host_id LEFT JOIN devices d ON d.id=l.device_id
			WHERE l.user_id=? ORDER BY l.created_at DESC, l.id DESC LIMIT 100`, c.userID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := []map[string]any{}
		for rows.Next() {
			var ev, detail string
			var ip, hn, dn sql.NullString
			var at sql.NullInt64
			_ = rows.Scan(&ev, &detail, &ip, &at, &hn, &dn)
			out = append(out, map[string]any{"event": ev, "detail": json.RawMessage(detail), "ip": nullStr(ip.String), "at": isoMs(at), "host": nullStr(hn.String), "device": nullStr(dn.String)})
		}
		return out, nil
	})

	// ---- hosts ----
	newCode := func(hostID string) (any, error) {
		_, _ = s.db.Exec("DELETE FROM pairing_codes WHERE host_id=? OR expires_at < ?", hostID, nowMs())
		for i := 0; i < 5; i++ {
			code := pairingCode()
			exp := nowMs() + 10*60*1000
			if _, err := s.db.Exec("INSERT INTO pairing_codes (code_hash, host_id, expires_at) VALUES (?,?,?)", sha(code), hostID, exp); err == nil {
				return map[string]any{"pairingCode": code, "expiresAt": isoMs(sql.NullInt64{Int64: exp, Valid: true})}, nil
			}
		}
		return nil, errors.New("could not allocate pairing code")
	}

	s.handle("POST /api/hosts/register", public, 10, time.Hour, func(c *ctx) (any, error) {
		name := c.s("name", 80)
		if name == "" {
			name = "Gaming PC"
		}
		osName := c.s("os", 20)
		if osName == "" {
			osName = "windows"
		}
		id, secret, err := s.RegisterHost(name, osName)
		if err != nil {
			return nil, err
		}
		code, err := newCode(id)
		if err != nil {
			return nil, err
		}
		out := code.(map[string]any)
		out["hostId"], out["hostSecret"] = id, secret
		return out, nil
	})

	s.handle("POST /api/hosts/self/pairing-code", host, 20, time.Hour, func(c *ctx) (any, error) { return newCode(c.hostID) })
	s.handle("GET /api/hosts/self/ice-servers", host, 0, 0, func(c *ctx) (any, error) {
		return map[string]any{"iceServers": s.iceServers(c.hostID)}, nil
	})

	s.handle("PUT /api/hosts/self/library", host, 0, 0, func(c *ctx) (any, error) {
		games, okk := c.body["games"].([]any)
		if !okk || len(games) > 20000 {
			return nil, fail(400, "games array required")
		}
		tx, err := s.db.Begin()
		if err != nil {
			return nil, err
		}
		defer tx.Rollback()
		_, _ = tx.Exec("DELETE FROM library_games WHERE host_id=?", c.hostID)
		n := 0
		for _, gi := range games {
			g, _ := gi.(map[string]any)
			gs := func(k string, max int) string {
				v, _ := g[k].(string)
				if len(v) > max {
					return ""
				}
				return strings.TrimSpace(v)
			}
			id, title := gs("id", 300), gs("title", 300)
			if id == "" || title == "" {
				continue
			}
			platform := gs("platform", 40)
			if platform == "" {
				platform = "manual"
			}
			kind := "pc"
			if g["kind"] == "retro" {
				kind = "retro"
			}
			art := gs("artwork", 500)
			if !strings.HasPrefix(art, "https://") {
				art = ""
			}
			installed := g["installed"] != false
			pt, _ := g["playtimeMinutes"].(float64)
			var lp any
			if t, err := time.Parse(time.RFC3339, gs("lastPlayed", 40)); err == nil {
				lp = t.UnixMilli()
			}
			if _, err := tx.Exec(`INSERT OR IGNORE INTO library_games (host_id, game_id, title, platform, kind, system, installed, artwork, playtime_minutes, last_played)
				VALUES (?,?,?,?,?,?,?,?,?,?)`, c.hostID, id, title, platform, kind, nullStr(gs("system", 80)), installed, nullStr(art), int(max(pt, 0)), lp); err != nil {
				return nil, err
			}
			n++
		}
		if err := tx.Commit(); err != nil {
			return nil, err
		}
		s.hub.toUser(c.hostUs, msg{"type": "library.updated", "hostId": c.hostID})
		return map[string]any{"ok": true, "count": n}, nil
	})

	s.handle("POST /api/hosts/pair", user, 10, 10*time.Minute, func(c *ctx) (any, error) {
		raw := regexp.MustCompile(`\D`).ReplaceAllString(func() string { v, _ := c.body["code"].(string); return v }(), "")
		if len(raw) != 8 {
			return nil, fail(400, "Enter the 8-digit code shown on your PC")
		}
		tx, err := s.db.Begin()
		if err != nil {
			return nil, err
		}
		defer tx.Rollback()
		var hostID string
		if tx.QueryRow("DELETE FROM pairing_codes WHERE code_hash=? AND expires_at > ? RETURNING host_id", sha(raw), nowMs()).Scan(&hostID) != nil {
			tx.Rollback()
			s.log(c.userID, "", "", "pair.failed", nil, c.ip())
			return nil, fail(400, "Code is wrong or has expired. Restart GameBridge on your PC for a new one.")
		}
		var name, osName string
		if tx.QueryRow("UPDATE hosts SET user_id=?, paired_at=? WHERE id=? AND revoked_at IS NULL AND (user_id IS NULL OR user_id=?) RETURNING name, os",
			c.userID, nowMs(), hostID, c.userID).Scan(&name, &osName) != nil {
			return nil, fail(409, "This PC is already paired with another account")
		}
		if err := tx.Commit(); err != nil {
			return nil, err
		}
		s.log(c.userID, hostID, c.device, "host.paired", nil, c.ip())
		s.hub.hostPaired(hostID, c.userID)
		return map[string]any{"id": hostID, "name": name, "os": osName, "online": s.hub.online(hostID)}, nil
	})

	s.handle("GET /api/hosts", user, 0, 0, func(c *ctx) (any, error) {
		rows, err := s.db.Query(`SELECT h.id, h.name, h.os, h.last_status, h.paired_at, h.last_seen_at,
			(SELECT count(*) FROM library_games g WHERE g.host_id=h.id) FROM hosts h WHERE h.user_id=? AND h.revoked_at IS NULL ORDER BY h.paired_at`, c.userID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := []map[string]any{}
		for rows.Next() {
			var id, name, osName, status string
			var paired, seen sql.NullInt64
			var games int
			_ = rows.Scan(&id, &name, &osName, &status, &paired, &seen, &games)
			st := json.RawMessage(status)
			if live := s.hub.hostStatus(id); live != nil {
				st = live
			}
			out = append(out, map[string]any{"id": id, "name": name, "os": osName, "pairedAt": isoMs(paired), "lastSeenAt": isoMs(seen), "games": games, "online": s.hub.online(id), "status": st})
		}
		return out, nil
	})

	own := func(c *ctx) error {
		var one int
		if s.db.QueryRow("SELECT 1 FROM hosts WHERE id=? AND user_id=? AND revoked_at IS NULL", c.r.PathValue("id"), c.userID).Scan(&one) != nil {
			return fail(404, "computer not found")
		}
		return nil
	}
	s.handle("PATCH /api/hosts/{id}", user, 0, 0, func(c *ctx) (any, error) {
		if err := own(c); err != nil {
			return nil, err
		}
		name := c.s("name", 80)
		if name == "" {
			return nil, fail(400, "name required")
		}
		_, err := s.db.Exec("UPDATE hosts SET name=? WHERE id=?", name, c.r.PathValue("id"))
		return ok, err
	})
	s.handle("DELETE /api/hosts/{id}", user, 0, 0, func(c *ctx) (any, error) {
		if err := own(c); err != nil {
			return nil, err
		}
		id := c.r.PathValue("id")
		_, _ = s.db.Exec("UPDATE hosts SET revoked_at=? WHERE id=?", nowMs(), id)
		s.hub.revokeHost(id)
		s.log(c.userID, id, "", "host.revoked", nil, c.ip())
		return ok, nil
	})
	s.handle("POST /api/hosts/{id}/rescan", user, 0, 0, func(c *ctx) (any, error) {
		if err := own(c); err != nil {
			return nil, err
		}
		if !s.hub.command(c.r.PathValue("id"), msg{"type": "library.rescan"}) {
			return nil, fail(409, "Computer is offline")
		}
		return ok, nil
	})
	s.handle("POST /api/hosts/{id}/close-game", user, 0, 0, func(c *ctx) (any, error) {
		if err := own(c); err != nil {
			return nil, err
		}
		if !s.hub.command(c.r.PathValue("id"), msg{"type": "game.close"}) {
			return nil, fail(409, "Computer is offline")
		}
		s.log(c.userID, c.r.PathValue("id"), "", "game.close", nil, c.ip())
		return ok, nil
	})

	s.handle("GET /api/library", user, 0, 0, func(c *ctx) (any, error) {
		rows, err := s.db.Query(`SELECT g.host_id, h.name, g.game_id, g.title, g.platform, g.kind, g.system, g.installed, g.artwork,
			g.playtime_minutes, g.last_played, p.last_played, f.game_id IS NOT NULL
			FROM library_games g JOIN hosts h ON h.id=g.host_id AND h.user_id=? AND h.revoked_at IS NULL
			LEFT JOIN favorites f ON f.user_id=? AND f.host_id=g.host_id AND f.game_id=g.game_id
			LEFT JOIN play_history p ON p.user_id=? AND p.host_id=g.host_id AND p.game_id=g.game_id
			ORDER BY lower(g.title)`, c.userID, c.userID, c.userID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := []map[string]any{}
		for rows.Next() {
			var hostID, hostName, id, title, platform, kind string
			var system, art sql.NullString
			var installed, fav bool
			var pt int
			var lp, gblp sql.NullInt64
			if err := rows.Scan(&hostID, &hostName, &id, &title, &platform, &kind, &system, &installed, &art, &pt, &lp, &gblp, &fav); err != nil {
				return nil, err
			}
			last := lp
			if gblp.Valid && (!lp.Valid || gblp.Int64 > lp.Int64) {
				last = gblp
			}
			out = append(out, map[string]any{"hostId": hostID, "hostName": hostName, "hostOnline": s.hub.online(hostID), "id": id, "title": title,
				"platform": platform, "kind": kind, "system": nullStr(system.String), "installed": installed, "artwork": nullStr(art.String),
				"playtimeMinutes": pt, "lastPlayed": isoMs(last), "favorite": fav})
		}
		return out, nil
	})

	fav := func(add bool) handler {
		return func(c *ctx) (any, error) {
			var one int
			hostID, gameID := c.r.PathValue("hostId"), c.r.PathValue("gameId")
			if s.db.QueryRow("SELECT 1 FROM hosts WHERE id=? AND user_id=? AND revoked_at IS NULL", hostID, c.userID).Scan(&one) != nil {
				return nil, fail(404, "computer not found")
			}
			if gameID == "" || len(gameID) > 300 {
				return nil, fail(400, "gameId required")
			}
			var err error
			if add {
				_, err = s.db.Exec("INSERT OR IGNORE INTO favorites (user_id, host_id, game_id) VALUES (?,?,?)", c.userID, hostID, gameID)
			} else {
				_, err = s.db.Exec("DELETE FROM favorites WHERE user_id=? AND host_id=? AND game_id=?", c.userID, hostID, gameID)
			}
			return ok, err
		}
	}
	s.handle("PUT /api/favorites/{hostId}/{gameId}", user, 0, 0, fav(true))
	s.handle("DELETE /api/favorites/{hostId}/{gameId}", user, 0, 0, fav(false))

	s.handle("GET /api/ice-servers", user, 0, 0, func(c *ctx) (any, error) {
		return map[string]any{"iceServers": s.iceServers(c.userID)}, nil
	})

	upgrader := websocket.Upgrader{ReadBufferSize: 4096, WriteBufferSize: 4096, CheckOrigin: func(*http.Request) bool { return true }}
	s.mux.HandleFunc("GET /ws", func(w http.ResponseWriter, r *http.Request) {
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		go s.hub.accept(ws, clientIP(r.RemoteAddr))
	})

	if s.opt.Downloads != nil {
		s.mux.Handle("GET /download/", http.StripPrefix("/download/", http.FileServer(http.FS(s.opt.Downloads))))
	}
	s.mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(404)
		_, _ = w.Write([]byte(`{"error":"not found"}`))
	})
	if s.opt.Static != nil {
		files := http.FileServer(http.FS(s.opt.Static))
		s.mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			if r.Method != "GET" && r.Method != "HEAD" {
				http.Error(w, "method not allowed", 405)
				return
			}
			p := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
			if p == "" {
				p = "index.html"
			}
			if _, err := fs.Stat(s.opt.Static, p); err != nil {
				r = r.Clone(r.Context())
				r.URL.Path = "/"
			}
			if p == "index.html" || p == "sw.js" {
				w.Header().Set("Cache-Control", "no-cache")
			}
			files.ServeHTTP(w, r)
		})
	}
}

func (s *Server) tokens(userID, deviceID, refresh string) map[string]any {
	now := time.Now()
	tok := signJWT(s.opt.JWTSecret, claims{Sub: userID, Did: deviceID, Iss: "gamebridge", Iat: now.Unix(), Exp: now.Add(s.opt.AccessTTL).Unix()})
	return map[string]any{"accessToken": tok, "refreshToken": refresh, "deviceId": deviceID, "expiresIn": int(s.opt.AccessTTL.Seconds())}
}

func (s *Server) iceServers(who string) []map[string]any {
	out := []map[string]any{}
	if len(s.opt.STUN) > 0 {
		out = append(out, map[string]any{"urls": s.opt.STUN})
	}
	if len(s.opt.TURN) > 0 && s.opt.TURNSecret != "" {
		u, cred := turnCredentials(s.opt.TURNSecret, who, 12*time.Hour)
		out = append(out, map[string]any{"urls": s.opt.TURN, "username": u, "credential": cred})
	}
	return out
}

// RegisterHost creates an (unpaired) host record directly, used by the all-in-one app for its own PC.
func (s *Server) RegisterHost(name, osName string) (id, secret string, err error) {
	id, secret = uuid(), randomToken()
	_, err = s.db.Exec("INSERT INTO hosts (id, name, os, secret_hash, created_at) VALUES (?,?,?,?,?)", id, name, osName, sha(secret), nowMs())
	return
}

// HostStatus reports whether a host exists, is paired and is not revoked.
func (s *Server) HostStatus(id string) (exists, paired bool) {
	var uid sql.NullString
	if s.db.QueryRow("SELECT user_id FROM hosts WHERE id=? AND revoked_at IS NULL", id).Scan(&uid) != nil {
		return false, false
	}
	return true, uid.Valid
}

// NewPairingCode returns a fresh 10-minute code for a host.
func (s *Server) NewPairingCode(hostID string) (string, error) {
	_, _ = s.db.Exec("DELETE FROM pairing_codes WHERE host_id=? OR expires_at < ?", hostID, nowMs())
	code := pairingCode()
	_, err := s.db.Exec("INSERT INTO pairing_codes (code_hash, host_id, expires_at) VALUES (?,?,?)", sha(code), hostID, nowMs()+10*60*1000)
	return code, err
}
