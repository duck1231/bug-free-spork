-- GameBridge PostgreSQL schema. Applied idempotently at server start.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text,                       -- NULL for accounts that only use Google/Apple
  display_name  text NOT NULL DEFAULT '',
  settings      jsonb NOT NULL DEFAULT '{}'::jsonb,  -- synced client settings (stream quality, touch layouts...)
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower ON users (lower(email));

CREATE TABLE IF NOT EXISTS oauth_identities (
  provider   text NOT NULL,                 -- 'google' | 'apple'
  subject    text NOT NULL,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject)
);

-- A signed-in client device (phone, browser, TV). Holds the hashed refresh token.
CREATE TABLE IF NOT EXISTS devices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name               text NOT NULL,
  platform           text NOT NULL DEFAULT 'web',
  refresh_token_hash text NOT NULL,
  refresh_expires_at timestamptz NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_seen_at       timestamptz NOT NULL DEFAULT now(),
  last_ip            text,
  revoked_at         timestamptz
);
CREATE INDEX IF NOT EXISTS devices_user ON devices (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS devices_refresh ON devices (refresh_token_hash);

-- A gaming PC running gamebridge-host. user_id is NULL until it is paired.
CREATE TABLE IF NOT EXISTS hosts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid REFERENCES users(id) ON DELETE CASCADE,
  name         text NOT NULL,
  os           text NOT NULL DEFAULT 'windows',
  secret_hash  text NOT NULL,
  last_status  jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  paired_at    timestamptz,
  last_seen_at timestamptz,
  revoked_at   timestamptz
);
CREATE INDEX IF NOT EXISTS hosts_user ON hosts (user_id);

CREATE TABLE IF NOT EXISTS pairing_codes (
  code_hash  text PRIMARY KEY,
  host_id    uuid NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  attempts   int NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS library_games (
  host_id          uuid NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  game_id          text NOT NULL,
  title            text NOT NULL,
  platform         text NOT NULL,
  kind             text NOT NULL DEFAULT 'pc',
  system           text,
  installed        boolean NOT NULL DEFAULT true,
  artwork          text,
  playtime_minutes int NOT NULL DEFAULT 0,
  last_played      timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (host_id, game_id)
);

CREATE TABLE IF NOT EXISTS favorites (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  host_id    uuid NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  game_id    text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, host_id, game_id)
);

-- Games played through GameBridge (feeds "Continue playing").
CREATE TABLE IF NOT EXISTS play_history (
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  host_id     uuid NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  game_id     text NOT NULL,
  last_played timestamptz NOT NULL DEFAULT now(),
  sessions    int NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, host_id, game_id)
);

CREATE TABLE IF NOT EXISTS connection_logs (
  id         bigserial PRIMARY KEY,
  user_id    uuid REFERENCES users(id) ON DELETE CASCADE,
  host_id    uuid REFERENCES hosts(id) ON DELETE SET NULL,
  device_id  uuid REFERENCES devices(id) ON DELETE SET NULL,
  event      text NOT NULL,
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip         text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS connection_logs_user ON connection_logs (user_id, created_at DESC);
