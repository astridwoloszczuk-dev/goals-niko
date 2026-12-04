-- Run in the astrid-efficiency Supabase project (SQL editor)
-- Table: habit_logs
CREATE TABLE IF NOT EXISTS habit_logs (
  id          UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id     TEXT        NOT NULL DEFAULT 'niko',
  date        DATE        NOT NULL,
  -- 'sleep' and 'meditation' are retired (history only); see migration-02-habits-2026-12.sql
  habit       TEXT        NOT NULL CONSTRAINT habit_logs_habit_check CHECK (habit IN ('alcohol_free','bed_10pm','phone_off_9pm','reading','cardio','weights','protein','sleep','meditation')),
  checked     BOOLEAN     NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT habit_logs_unique UNIQUE (user_id, date, habit)
);

-- Index for fast weekly range queries
CREATE INDEX IF NOT EXISTS habit_logs_user_date ON habit_logs (user_id, date);

-- RLS: open to anon key (personal tracker, no multi-user auth needed)
ALTER TABLE habit_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "anon_all" ON habit_logs FOR ALL USING (true) WITH CHECK (true);
