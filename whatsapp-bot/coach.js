#!/usr/bin/env node
// VPS cron:
//   0 5 * * 1   cd /root/goals-niko/whatsapp-bot && node coach.js  (Monday recap)
//   0 5 * * 4   cd /root/goals-niko/whatsapp-bot && node coach.js  (Thursday check-in)

'use strict';
require('dotenv').config();

const { createClient } = require('@supabase/supabase-js');
const Anthropic = require('@anthropic-ai/sdk');

const HABITS = [
  { key: 'alcohol',    label: 'Alcohol',    target: 3, isRisk: true },
  { key: 'cardio',     label: 'Cardio',     target: 2 },
  { key: 'weights',    label: 'Weights',    target: 2 },
  { key: 'protein',    label: 'Protein',    target: 7 },
  { key: 'meditation', label: 'Meditation', target: 7 },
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

const NIKO_NUMBER = process.env.NIKO_WHATSAPP_NUMBER;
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
    if (h.isRisk) {
      const icon = c <= h.target ? '✅' : c >= 5 ? '🔴' : '⚠️';
      return `• Alcohol: ${c} drink${c !== 1 ? 's' : ''} ${icon} (target: ≤${h.target}/wk)`;
    }
    const icon = c >= h.target ? '✅' : c > 0 ? '⚠️' : '❌';
    return `• ${h.label}: ${c}/${h.target} ${icon}`;
  }).join('\n');
}

async function sendWhatsApp(message) {
  const { error } = await familySupa.from('outbound_messages').insert({
    to_number: NIKO_NUMBER,
    message,
    status: 'pending',
  });
  if (error) throw new Error(`WhatsApp queue error: ${error.message}`);
}

// ── Monday: full week recap + intention ───────────────────────────────────────
async function monday() {
  const { monday, sunday } = getMondayInVienna(-1);
  const logs   = await fetchLogs(monday, sunday);
  const counts = countByHabit(logs);
  const lines  = summaryLines(counts);

  const prompt = `You are a warm, direct health coach for Niko. Write a Monday morning WhatsApp message (max 120 words).

Last week's results:
${lines}

Rules:
- Tone: motivational, positive, no shaming
- Open with a brief upbeat greeting
- Acknowledge what went well first (always find something)
- One specific, constructive nudge for the biggest gap
- Close with a short intention-setting sentence for the new week
- Use a handful of emojis, keep it human
- Write in English`;

  const resp = await ai.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 300,
    messages: [{ role: 'user', content: prompt }],
  });

  return resp.content[0].text.trim();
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
    if (h.isRisk) {
      return `• Alcohol: ${c} drink${c !== 1 ? 's' : ''} so far (target ≤${h.target}/wk)`;
    }
    const prorated = Math.round(h.target * daysIn / 7);
    const track = c >= prorated ? 'on track' : `${h.target - c} to go`;
    return `• ${h.label}: ${c}/${h.target} (${track})`;
  }).join('\n');

  const prompt = `You are a warm, direct health coach for Niko. Write a Thursday mid-week WhatsApp check-in (max 100 words).

Progress ${daysLabel} this week:
${lines}

Rules:
- Tone: energising, direct, positive, no shaming
- Quick rundown of where he stands (1–2 sentences)
- One specific push for what to nail in the remaining days (Fri–Sun)
- Short punchy close
- Use a handful of emojis
- Write in English`;

  const resp = await ai.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 250,
    messages: [{ role: 'user', content: prompt }],
  });

  return resp.content[0].text.trim();
}

// ── Main ──────────────────────────────────────────────────────────────────────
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

  await sendWhatsApp(message);
  console.log('Message queued for WhatsApp:', message.slice(0, 80) + '…');
}

main().catch(err => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
