// Package server is the GameBridge backend (accounts, pairing, library,
// signaling) for running on the gaming PC itself, with an embedded SQLite
// database. It exposes the same HTTP/WebSocket API as the Node.js server in
// /server, so the same web and Android clients work with both.
package server

import (
	"database/sql"
	"fmt"
	"time"

	_ "modernc.org/sqlite" // pure-Go SQLite driver (no cgo, cross-compiles to Windows)
)

const schema = `
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL, password_hash TEXT, display_name TEXT NOT NULL DEFAULT '',
  settings TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users (lower(email));
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'web', refresh_token_hash TEXT NOT NULL UNIQUE, refresh_expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, last_ip TEXT, revoked_at INTEGER);
CREATE TABLE IF NOT EXISTS hosts (
  id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, os TEXT NOT NULL DEFAULT 'windows',
  secret_hash TEXT NOT NULL, last_status TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, paired_at INTEGER,
  last_seen_at INTEGER, revoked_at INTEGER);
CREATE TABLE IF NOT EXISTS pairing_codes (
  code_hash TEXT PRIMARY KEY, host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS library_games (
  host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE, game_id TEXT NOT NULL, title TEXT NOT NULL, platform TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'pc', system TEXT, installed INTEGER NOT NULL DEFAULT 1, artwork TEXT,
  playtime_minutes INTEGER NOT NULL DEFAULT 0, last_played INTEGER, PRIMARY KEY (host_id, game_id));
CREATE TABLE IF NOT EXISTS favorites (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL, PRIMARY KEY (user_id, host_id, game_id));
CREATE TABLE IF NOT EXISTS play_history (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL, last_played INTEGER NOT NULL, sessions INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (user_id, host_id, game_id));
CREATE TABLE IF NOT EXISTS connection_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, host_id TEXT, device_id TEXT, event TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}', ip TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS logs_user ON connection_logs (user_id, created_at);
`

func openDB(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1) // SQLite: serialize writers; plenty for one household
	if _, err := db.Exec(schema); err != nil {
		return nil, fmt.Errorf("schema: %w", err)
	}
	return db, nil
}

func nowMs() int64 { return time.Now().UnixMilli() }

func isoMs(v sql.NullInt64) any {
	if !v.Valid {
		return nil
	}
	return time.UnixMilli(v.Int64).UTC().Format(time.RFC3339Nano)
}
