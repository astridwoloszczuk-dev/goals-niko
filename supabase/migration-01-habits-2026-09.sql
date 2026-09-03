-- goals-niko — habit set rework + date-bug repair.  3 Sep 2026
-- Run in the astrid-efficiency Supabase project (SQL editor). Safe to re-run.
--
-- 1. Every stored date is one day early. index.html's fmt() called toISOString()
--    on a local-midnight Date; in Vienna that is 22:00 the PREVIOUS day in UTC.
--    Reads and writes were shifted equally, so the app looked self-consistent —
--    but coach.js computes correct Vienna dates, so it read the wrong window.
-- 2. 'alcohol' (a tick meant "drank today") becomes 'alcohol_free' (a tick means
--    "did not drink today"), target 4/wk = the arithmetic twin of the old <=3.
-- 3. 'protein' retired from the app. Its rows are KEPT as history and stay legal
--    in the CHECK; nothing renders them. To purge instead, see the note at 4b.
-- 4. 'sleep' (7.5h+) added, target 5/wk.

BEGIN;

-- ── 0. Widen the CHECK first, so the new keys are writable ──────────────────
-- Drop by discovery, not by guessed name: the constraint was created inline in
-- schema.sql, so its name is whatever Postgres auto-assigned.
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
  CHECK (habit IN ('alcohol_free','cardio','weights','sleep','meditation',
                   'alcohol','protein'));   -- last two: legacy, see 4b

-- ── 1. Shift every date forward one day ─────────────────────────────────────
-- Done as +1000 then -999, NOT as a single +1. habit_logs_unique is checked per
-- row, not at statement end, so a plain +1 over consecutive days collides with
-- itself: 10 May protein lands on 11 May protein before that row has moved.
-- Hopping the whole block into empty space (2029) and back avoids any overlap.
-- Both statements are guarded so a second run cannot double-shift: they only
-- fire while 'alcohol' rows exist, which is true exactly once, before step 2
-- deletes them.
UPDATE habit_logs
SET date = date + 1000
WHERE EXISTS (SELECT 1 FROM habit_logs WHERE habit = 'alcohol');

UPDATE habit_logs
SET date = date - 999
WHERE EXISTS (SELECT 1 FROM habit_logs WHERE habit = 'alcohol');

-- ── 2. Reconstruct alcohol-free days ────────────────────────────────────────
-- Only for days he demonstrably tracked — a day carrying at least one OTHER
-- habit row — and on which no alcohol was logged. Days with no rows at all are
-- left alone: "didn't open the app" is not evidence of "didn't drink".
INSERT INTO habit_logs (user_id, date, habit, checked)
SELECT DISTINCT l.user_id, l.date, 'alcohol_free', true
FROM habit_logs l
WHERE l.habit NOT IN ('alcohol', 'alcohol_free')
  -- Same one-shot guard as step 1, and it matters MORE here: the DELETE below
  -- destroys the evidence that he drank, so on a second run every one of those
  -- days would look alcohol-free and be wrongly ticked. Proven by rehearsal.
  AND EXISTS (SELECT 1 FROM habit_logs WHERE habit = 'alcohol')
  AND NOT EXISTS (
    SELECT 1 FROM habit_logs a
    WHERE a.user_id = l.user_id AND a.date = l.date AND a.habit = 'alcohol')
ON CONFLICT (user_id, date, habit) DO NOTHING;

DELETE FROM habit_logs WHERE habit = 'alcohol';

-- ── 3. Retire 'alcohol' from the allowed set, now that no rows use it ───────
ALTER TABLE habit_logs DROP CONSTRAINT habit_logs_habit_check;
ALTER TABLE habit_logs ADD CONSTRAINT habit_logs_habit_check
  CHECK (habit IN ('alcohol_free','cardio','weights','sleep','meditation',
                   'protein'));   -- 'protein' = history only, app never writes it

COMMIT;

-- ── 4a. Verify ──────────────────────────────────────────────────────────────
SELECT habit, count(*) AS rows, min(date) AS first, max(date) AS last
FROM habit_logs GROUP BY habit ORDER BY habit;
-- Expect: alcohol_free 4 | protein 6 | weights 6, all dated 11–21 May + 19 Jun.
-- No 'alcohol' row should remain.

-- ── 4b. Optional, destructive: purge the retired protein history ────────────
-- DELETE FROM habit_logs WHERE habit = 'protein';
-- ALTER TABLE habit_logs DROP CONSTRAINT habit_logs_habit_check;
-- ALTER TABLE habit_logs ADD CONSTRAINT habit_logs_habit_check
--   CHECK (habit IN ('alcohol_free','cardio','weights','sleep','meditation'));
