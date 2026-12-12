CREATE TABLE IF NOT EXISTS subscriptions (
  endpoint TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  times TEXT NOT NULL,
  watches TEXT NOT NULL,
  expires INTEGER NOT NULL,
  checked INTEGER NOT NULL,
  seen TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS owner_subscriptions ON subscriptions(owner);
CREATE INDEX IF NOT EXISTS scheduled_subscriptions ON subscriptions(checked);
