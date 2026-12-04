-- goals-niko — new habit set (Niko's mail of 2 Dec 2026).  4 Dec 2026
-- Run in the SQL editor of the Supabase project index.html points at (ref
-- ykbabwkyojlwculjmbrw - the same one migration-01 ran in). Safe to re-run.
--
-- The app now tracks, in this order:
--   alcohol_free 3 | bed_10pm 3 | phone_off_9pm 5 | reading 3 | cardio 1 |
--   weights 3 | protein 7
-- New keys: bed_10pm, phone_off_9pm, reading. 'protein' comes back under its old
-- key (its May 2026 rows are the same habit). 'sleep' and 'meditation' leave the
-- app; their rows are KEPT as history and stay legal in the CHECK.
--
-- This migration ONLY widens the CHECK on habit_logs.habit. It touches no rows:
-- no INSERT, no UPDATE, no DELETE.

BEGIN;

-- Drop by discovery, not by guessed name (same approach as migration-01).
DO $$
DECLARE c text;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.habit_logs'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%habit%'
  LOOP
    EXECUTE format('ALTER TABLE habit_logs DROP CONSTRAINT %I', c);
  END LOOP;
END $$;

ALTER TABLE habit_logs ADD CONSTRAINT habit_logs_habit_check
  CHECK (habit IN ('alcohol_free','bed_10pm','phone_off_9pm','reading',
                   'cardio','weights','protein',
                   'sleep','meditation'));   -- last two: history only

COMMIT;

-- ── Verify ──────────────────────────────────────────────────────────────────
SELECT habit, count(*) AS rows, min(date) AS first, max(date) AS last
FROM habit_logs GROUP BY habit ORDER BY habit;
-- Expect the same counts as before the run (4 Dec 2026: alcohol_free 21,
-- cardio 4, protein 6, sleep 27, weights 29 = 87 rows, plus whatever he has
-- ticked since).
