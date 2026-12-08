// One place for every model call. Rules pick the model; the model never picks access.
//   Haiku 5.5  — fast, cheap: understand the question, short lookups, import-time suggestions and summaries
//   Sonnet 5.5 — answers across several meetings
//   Opus 5.5   — deep analysis across years
// Sonnet and Opus calls opt into server-side fallback (a declined request is retried on the
// model Anthropic recommends). Haiku 5.5 has no server-side fallback.
import Anthropic from '@anthropic-ai/sdk';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ROOT } from './world.mjs';

// Tokens per question: the server opens a scope for each question and every model call in it adds its usage.
export const usageScope = new AsyncLocalStorage();
// Claude API list prices, $ per million tokens (input, output). Thinking is billed as output.
// Haiku 5.5 is $0.10 / $0.50 only while the prompt is 100K tokens or fewer; ours are far below that.
const PRICE = { 'claude-haiku-5-5': [0.1, 0.5], 'claude-sonnet-5-5': [2, 10], 'claude-opus-5-5': [4, 20] };
export function costOf(calls) {
  let usd = 0, tokensIn = 0, tokensOut = 0;
  for (const c of calls) {
    tokensIn += c.input; tokensOut += c.output;
    const p = Object.entries(PRICE).find(([id]) => c.model?.startsWith(id))?.[1];
    if (p) usd += (c.input * p[0] + c.output * p[1]) / 1e6;
  }
  return { calls: calls.length, tokensIn, tokensOut, usd: Math.round(usd * 10000) / 10000 };
}

export const MODELS = {
  haiku: { id: 'claude-haiku-5-5', label: 'Haiku 5.5', fallback: false, maxTokens: 8000 },
  sonnet: { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', fallback: true, maxTokens: 16000 },
  opus: { id: 'claude-opus-5-5', label: 'Opus 5.5', fallback: true, maxTokens: 16000 },
};

let client = null;
export const status = { connected: null, error: null, checkedAt: null };

function getClient() {
  if (!client) client = new Anthropic();
  return client;
}

export async function checkConnection() {
  try {
    await getClient().models.list({ limit: 1 });
    Object.assign(status, { connected: true, error: null, checkedAt: Date.now() });
  } catch (e) {
    client = null;
    Object.assign(status, { connected: false, error: e?.message || String(e), checkedAt: Date.now() });
  }
  return status;
}

export class ModelError extends Error {
  constructor(message, kind) { super(message); this.kind = kind; }
}

// Structured JSON call. `schema` is a JSON schema (all fields required, no extra fields).
export async function callJson({ tier, effort, system, user, schema }) {
  const m = MODELS[tier];
  const params = {
    model: m.id,
    max_tokens: m.maxTokens,
    system,
    messages: [{ role: 'user', content: user }],
    output_config: { effort, format: { type: 'json_schema', schema } },
  };
  const t0 = Date.now();
  let res;
  try {
    res = m.fallback
      ? await getClient().beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : await getClient().messages.create(params);
  } catch (e) {
    const msg = e?.message || String(e);
    if (/credit balance/i.test(msg)) throw new ModelError('The API account has no credits.', 'credits');
    if (/api key|auth|credential|unauthori|could not resolve/i.test(msg)) throw new ModelError('The model is not connected yet.', 'auth');
    console.error('Model call failed:', msg); // the details stay in the server log
    throw new ModelError('The model didn’t answer. Please try again in a minute.', 'api');
  }
  const ms = Date.now() - t0;
  status.connected = true;
  usageScope.getStore()?.push({ model: res.model, input: res.usage?.input_tokens || 0, output: res.usage?.output_tokens || 0 });
  if (res.stop_reason === 'refusal') throw new ModelError('The model declined this request.', 'refusal');
  if (res.stop_reason === 'max_tokens') throw new ModelError('The answer was too long and got cut.', 'max_tokens');
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let data;
  try { data = JSON.parse(text); } catch { throw new ModelError('The model returned something that is not valid JSON.', 'parse'); }
  return { data, ms, model: res.model, label: m.label, effort, usage: res.usage };
}

// Import-time calls are cached so re-running import doesn't pay twice.
const CACHE_FILE = path.join(ROOT, 'data/ai-cache.json');
let cache = null;
function loadCache() { if (!cache) cache = fs.existsSync(CACHE_FILE) ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) : {}; return cache; }
export async function cachedCallJson(args) {
  const key = crypto.createHash('sha1').update(JSON.stringify(args)).digest('hex');
  const c = loadCache();
  if (c[key]) return { ...c[key], cached: true };
  const r = await callJson(args);
  c[key] = { data: r.data, ms: r.ms, model: r.model, label: r.label, effort: r.effort };
  fs.writeFileSync(CACHE_FILE, JSON.stringify(c, null, 1));
  return r;
}
