#!/usr/bin/env node
// Niko's habit coach. Runs on James, cron:
//   0 5 * * 1   cd ~/Code/goals-niko/whatsapp-bot && node coach.js  (Monday recap)
//   0 5 * * 4   cd ~/Code/goals-niko/whatsapp-bot && node coach.js  (Thursday check-in)
//
// Delivery is SIGNAL, not WhatsApp (3 Sep 2026). Nothing here had to change to make
// that true: this file queues into the hosted family-apps `outbound_messages` table,
// and since 12 Jul 2026 signal-server's james-voice drains that queue and sends from
// James's Signal number. Niko is mapped in signal-server/recipients.js. The July
// migration swapped the transport underneath the queue, not the queue itself.

'use strict';
// The live .env sits at the REPO ROOT, one level up - not next to this file.
// dotenv defaults to the CWD, and the cron cd's into whatsapp-bot/, so the
// bare config() found nothing and the job died at startup on every run from
// Jun 2026 until this was pinned (3 Sep 2026).
const fs   = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

// Freshness marker. There is no healthcheck UUID for this job - the free plan
// is at its 20/20 cap, and this job's old UUID was repurposed to james-family-days
// on 7 Jul 2026, so pinging it would corrupt THAT check. Instead services-watchdog
// raises niko-coach-stale via james-services if this file goes >5 days cold.
const MARKER = path.join(__dirname, '..', '.last-run');

const { createClient } = require('@supabase/supabase-js');
const Anthropic = require('@anthropic-ai/sdk');

// Must stay in step with HABITS in ../index.html.
const HABITS = [
  { key: 'alcohol_free',  label: 'Alcohol-free days',   target: 3 },
  { key: 'bed_10pm',      label: 'In bed by 10pm',      target: 3 },
  { key: 'phone_off_9pm', label: 'Phone off by 9pm',    target: 5 },
  { key: 'reading',       label: 'Reading 20 min',      target: 3 },
  { key: 'cardio',        label: 'Cardio',              target: 1 },
  { key: 'weights',       label: 'Weights',             target: 3 },
  { key: 'protein',       label: 'Protein target hit',  target: 7 },
];

const habitSupa  = createClient(
  process.env.HABIT_SUPABASE_URL,
  process.env.HABIT_SUPABASE_SERVICE_KEY
);
const familySupa = createClient(
  process.env.FAMILY_SUPABASE_URL,
  process.env.FAMILY_SUPABASE_SERVICE_KEY
);
const ai = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const NIKO_NUMBER = process.env.NIKO_SIGNAL_NUMBER || process.env.NIKO_WHATSAPP_NUMBER;
const USER_ID     = 'niko';
const TIMEZONE    = 'Europe/Vienna';

// ── Helpers ───────────────────────────────────────────────────────────────────
function fmt(d) {
  return d.toLocaleDateString('en-CA', { timeZone: TIMEZONE }); // YYYY-MM-DD
}

function getMondayInVienna(offset = 0) {
  const nowInVienna = new Date(new Date().toLocaleString('en-US', { timeZone: TIMEZONE }));
  const dow = nowInVienna.getDay(); // 0=Sun
  const monday = new Date(nowInVienna);
  monday.setDate(nowInVienna.getDate() - (dow === 0 ? 6 : dow - 1) + offset * 7);
  monday.setHours(0, 0, 0, 0);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return { monday, sunday };
}

async function fetchLogs(from, to) {
  const { data, error } = await habitSupa
    .from('habit_logs')
    .select('date, habit')
    .eq('user_id', USER_ID)
    .gte('date', fmt(from))
    .lte('date', fmt(to));
  if (error) throw new Error(`Supabase read error: ${error.message}`);
  return data || [];
}

function countByHabit(logs) {
  const counts = Object.fromEntries(HABITS.map(h => [h.key, 0]));
  logs.forEach(l => { if (l.habit in counts) counts[l.habit]++; });
  return counts;
}

function summaryLines(counts) {
  return HABITS.map(h => {
    const c = counts[h.key];
    const icon = c >= h.target ? '✅' : c > 0 ? '⚠️' : '❌';
    return `• ${h.label}: ${c}/${h.target} ${icon}`;
  }).join('\n');
}

async function queueForSignal(message) {
  const { error } = await familySupa.from('outbound_messages').insert({
    to_number: NIKO_NUMBER,
    message,
    status: 'pending',
  });
  if (error) throw new Error(`Signal queue error: ${error.message}`);
}

// ── Monday: full week recap + intention ───────────────────────────────────────
async function monday() {
  const { monday, sunday } = getMondayInVienna(-1);
  const logs   = await fetchLogs(monday, sunday);
  const counts = countByHabit(logs);
  const lines  = summaryLines(counts);

  const prompt = `You are a warm, direct health coach for Niko. Write a Monday morning Signal message (max 120 words).

Last week's results:
${lines}

Rules:
- Tone: motivational, positive, no shaming
- Open with a brief upbeat greeting
- Acknowledge what went well first (always find something)
- One specific, constructive nudge for the biggest gap
- Close with a short intention-setting sentence for the new week
- Use a handful of emojis, keep it human
- Plain text only - no markdown. Signal renders **stars** literally
- Write in English`;

  return await write(prompt);
}

// ── Thursday: mid-week check-in ───────────────────────────────────────────────
async function thursday() {
  const { monday } = getMondayInVienna(0);
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: TIMEZONE }));
  now.setHours(0,0,0,0);

  const logs   = await fetchLogs(monday, now);
  const counts = countByHabit(logs);

  const dayNames = ['Mon','Tue','Wed','Thu'];
  const dow = now.getDay(); // 4 = Thursday
  const daysIn = dow === 0 ? 7 : dow; // should be 4
  const daysLabel = dayNames.slice(0, Math.min(daysIn, 4)).join('–') || 'this week';

  const lines = HABITS.map(h => {
    const c = counts[h.key];
    const prorated = Math.round(h.target * daysIn / 7);
    const track = c >= h.target ? 'done' : c >= prorated ? 'on track' : `${h.target - c} to go`;
    return `• ${h.label}: ${c}/${h.target} (${track})`;
  }).join('\n');

  const prompt = `You are a warm, direct health coach for Niko. Write a Thursday mid-week Signal check-in (max 100 words).

Progress ${daysLabel} this week:
${lines}

Rules:
- Tone: energising, direct, positive, no shaming
- Quick rundown of where he stands (1–2 sentences)
- One specific push for what to nail in the remaining days (Fri–Sun)
- Short punchy close
- Use a handful of emojis
- Plain text only - no markdown. Signal renders **stars** literally
- Write in English`;

  return await write(prompt);
}

// ── Main ──────────────────────────────────────────────────────────────────────
// One place to call the model. max_tokens is generous because adaptive thinking
// draws on the same budget - the visible message stays ~100 words because the
// prompt says so, not because the ceiling cuts it off. effort 'low' suits a short
// generative note. Server-side fallback: this runs unattended at 05:00, so a policy
// decline should re-route rather than silently send nothing.
async function write(prompt) {
  const resp = await ai.beta.messages.create({
    model: 'claude-opus-5',
    max_tokens: 4000,
    output_config: { effort: 'low' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{ role: 'user', content: prompt }],
  });

  // content[0] is NOT the message: thinking (and any fallback block) come first.
  const text = resp.content.find(b => b.type === 'text');
  if (!text) throw new Error(`No text block (stop_reason: ${resp.stop_reason})`);
  return text.text.trim();
}

async function main() {
  const nowInVienna = new Date(new Date().toLocaleString('en-US', { timeZone: TIMEZONE }));
  const dow = nowInVienna.getDay(); // 1=Mon, 4=Thu

  let message;
  if (dow === 1) {
    console.log('Monday — generating weekly recap…');
    message = await monday();
  } else if (dow === 4) {
    console.log('Thursday — generating mid-week check-in…');
    message = await thursday();
  } else {
    console.log(`Day ${dow} — no message today (runs Mon=1, Thu=4). Exiting.`);
    return;
  }

  // COACH_DRY_RUN=1 renders the message without queuing it — for testing the
  // tone or a prompt change without messaging Niko.
  if (process.env.COACH_DRY_RUN === '1') {
    console.log('--- DRY RUN, not queued ---\n' + message);
    return;
  }

  await queueForSignal(message);
  fs.writeFileSync(MARKER, new Date().toISOString() + '\n');
  console.log('Message queued for Signal:', message.slice(0, 80) + '…');
}

main().catch(err => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
