package server

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/scrypt"
)

const scryptN, scryptR, scryptP = 1 << 15, 8, 1

func hashPassword(pw string) (string, error) {
	salt := make([]byte, 16)
	_, _ = rand.Read(salt)
	key, err := scrypt.Key([]byte(pw), salt, scryptN, scryptR, scryptP, 32)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("scrypt$%d$%d$%d$%s$%s", scryptN, scryptR, scryptP, base64.StdEncoding.EncodeToString(salt), base64.StdEncoding.EncodeToString(key)), nil
}

func verifyPassword(pw string, stored sqlNullString) bool {
	if !stored.Valid {
		return false
	}
	p := strings.Split(stored.String, "$")
	if len(p) != 6 || p[0] != "scrypt" {
		return false
	}
	n, _ := strconv.Atoi(p[1])
	r, _ := strconv.Atoi(p[2])
	pp, _ := strconv.Atoi(p[3])
	salt, _ := base64.StdEncoding.DecodeString(p[4])
	want, _ := base64.StdEncoding.DecodeString(p[5])
	key, err := scrypt.Key([]byte(pw), salt, n, r, pp, len(want))
	return err == nil && subtle.ConstantTimeCompare(key, want) == 1
}

func sha(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

func randomToken() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func uuid() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func pairingCode() string {
	n, _ := rand.Int(rand.Reader, big.NewInt(100_000_000))
	return fmt.Sprintf("%08d", n.Int64())
}

func safeEqual(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

// --- minimal HS256 JWT (same claims as the Node server) ---

type claims struct {
	Sub string `json:"sub"`
	Did string `json:"did"`
	Iss string `json:"iss"`
	Iat int64  `json:"iat"`
	Exp int64  `json:"exp"`
}

var b64 = base64.RawURLEncoding

func signJWT(secret []byte, c claims) string {
	head := b64.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	body, _ := json.Marshal(c)
	msg := head + "." + b64.EncodeToString(body)
	m := hmac.New(sha256.New, secret)
	m.Write([]byte(msg))
	return msg + "." + b64.EncodeToString(m.Sum(nil))
}

func verifyJWT(secret []byte, tok string) (claims, error) {
	var c claims
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		return c, errors.New("bad token")
	}
	var hdr struct{ Alg string }
	hb, err := b64.DecodeString(parts[0])
	if err != nil || json.Unmarshal(hb, &hdr) != nil || hdr.Alg != "HS256" {
		return c, errors.New("bad token")
	}
	m := hmac.New(sha256.New, secret)
	m.Write([]byte(parts[0] + "." + parts[1]))
	sig, err := b64.DecodeString(parts[2])
	if err != nil || !hmac.Equal(sig, m.Sum(nil)) {
		return c, errors.New("bad signature")
	}
	body, err := b64.DecodeString(parts[1])
	if err != nil || json.Unmarshal(body, &c) != nil {
		return c, errors.New("bad token")
	}
	if c.Iss != "gamebridge" || c.Sub == "" || c.Did == "" || time.Now().Unix() >= c.Exp {
		return c, errors.New("expired or invalid")
	}
	return c, nil
}

// turnCredentials implements the coturn use-auth-secret scheme.
func turnCredentials(secret, user string, ttl time.Duration) (string, string) {
	u := fmt.Sprintf("%d:%s", time.Now().Add(ttl).Unix(), user)
	m := hmac.New(sha1.New, []byte(secret))
	m.Write([]byte(u))
	return u, base64.StdEncoding.EncodeToString(m.Sum(nil))
}

var emailRe = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)

func validEmail(e string) bool    { return len(e) <= 254 && emailRe.MatchString(e) }
func validPassword(p string) bool { return len(p) >= 10 && len(p) <= 200 }

// --- rate limiting (fixed window per key) ---

type limiter struct {
	mu   sync.Mutex
	hits map[string]*window
}
type window struct {
	start time.Time
	n     int
}

func newLimiter() *limiter { return &limiter{hits: map[string]*window{}} }

func (l *limiter) allow(key string, max int, per time.Duration) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.hits[key]
	now := time.Now()
	if w == nil || now.Sub(w.start) > per {
		if len(l.hits) > 50000 {
			l.hits = map[string]*window{}
		}
		w = &window{start: now}
		l.hits[key] = w
	}
	w.n++
	return w.n <= max
}
