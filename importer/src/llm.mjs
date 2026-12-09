// Model access for the pipeline. For the spike this shells out to the Claude
// Code CLI in headless mode; in production the same two functions would call
// the Claude Agent SDK inside a per-job sandbox.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

function run(args, { input, cwd, onLine, timeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let late = false;
    const timer = timeoutMs ? setTimeout(() => { late = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 3000); }, timeoutMs) : null;
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => {
      out += d;
      if (onLine) for (const line of String(d).split('\n')) if (line.trim()) onLine(line);
    });
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => { clearTimeout(timer); if (late) reject(new Error('timed out')); else if (code === 0) resolve(out); else reject(new Error(`claude exited ${code}: ${(err || out).slice(0, 500)}`)); });
    if (input) child.stdin.write(input);
    child.stdin.end();
  });
}

// With an API key (production, or a server), calls go to the Claude API;
// without one, to the signed-in Claude Code CLI (local development).
export const hasApiKey = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
const MODELS = { sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' };
let client;

/** Whether the model can be reached with this key: 'ok', 'no key', or 'rejected (<status>)'. Costs nothing. */
export async function checkModel() {
  if (!hasApiKey()) return 'no key';
  try {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    client ||= new Anthropic();
    await client.models.list({ limit: 1 });
    return 'ok';
  } catch (e) { return `rejected (${e.status || String(e.message).slice(0, 60)})`; }
}

async function extractJsonApi({ prompt, schema, system, model }) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  client ||= new Anthropic();
  const id = MODELS[model] || model;
  const params = {
    model: id, max_tokens: 16000, system,
    messages: [{ role: 'user', content: prompt }],
    // Copying text into fields needs little reasoning.
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
  };
  // On Sonnet a declined request is retried on a fallback model server-side.
  const res = id === MODELS.sonnet
    ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
    : await client.messages.create(params);
  // Billed even when the answer is unusable, so count it first.
  const costUsd = costOf(res);
  record(costUsd);
  if (res.stop_reason === 'refusal') throw new Error(`model declined: ${res.stop_details?.category ?? 'unknown'}`);
  if (res.stop_reason === 'max_tokens') throw new Error('model output was cut off');
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return { data: JSON.parse(text), costUsd };
}

// ---------- spend ----------
// Dollars per million tokens: [input, output, cache read, 5-minute cache write].
const PRICES = [
  [/sonnet-5/, [2, 10, 0.10, 2.5]],
  [/haiku-5/, [0.10, 0.50, 0.01, 0.125]],
  [/opus-5/, [4, 20, 0.20, 5]],
  [/fable-5-2/, [8, 40, 0.20, 10]],
];
// Unknown models are priced like the dearest one, so the cap errs on the safe side.
const priceFor = (model = '') => (PRICES.find(([re]) => re.test(model)) ?? [null, [10, 50, 0.25, 12.5]])[1];
function costOf(res) {
  const u = res.usage ?? {};
  // With server-side fallbacks each attempt is listed, and billed, separately.
  const parts = Array.isArray(u.iterations) && u.iterations.length
    ? u.iterations.map((it) => ({ ...it, model: it.model ?? res.model }))
    : [{ ...u, model: res.model }];
  let usd = 0;
  for (const it of parts) {
    let [inp, out, read, write] = priceFor(it.model);
    const n = (k) => it[k] ?? 0;
    // Haiku 5.5 charges five times as much above a 100K-token prompt.
    if (/haiku-5/.test(it.model ?? '') && n('input_tokens') + n('cache_read_input_tokens') + n('cache_creation_input_tokens') > 100000) [inp, out, read, write] = [inp, out, read, write].map((x) => x * 5);
    usd += (n('input_tokens') * inp + n('output_tokens') * out + n('cache_read_input_tokens') * read + n('cache_creation_input_tokens') * write) / 1e6;
  }
  return usd;
}

// One import runs as several processes, so its spend is kept as one line per
// call in the file IMPORT_SPEND_FILE names; IMPORT_MAX_USD caps the total.
let localSpend = 0;
let held = 0; // likely cost of calls under way in this process
export function spent() {
  const f = process.env.IMPORT_SPEND_FILE;
  if (!f) return localSpend;
  try { return readFileSync(f, 'utf8').split('\n').reduce((a, l) => a + (Number(l) || 0), 0); } catch { return 0; }
}
function record(usd) {
  localSpend += usd;
  if (process.env.IMPORT_SPEND_FILE) appendFileSync(process.env.IMPORT_SPEND_FILE, `${usd.toFixed(6)}\n`);
}
export class SpendCapError extends Error {}
function checkCap() {
  const cap = Number(process.env.IMPORT_MAX_USD);
  if (cap > 0 && spent() + held >= cap) throw new SpendCapError(`spend cap reached ($${spent().toFixed(2)} of $${cap.toFixed(2)})`);
}

/** One-shot structured extraction: prompt in, JSON matching `schema` out. No tools. */
export async function extractJson({ prompt, schema, system, model = 'sonnet', timeoutMs = 180000 }) {
  // Calls run several at once, so each holds its likely cost against the cap
  // until its real cost is known.
  checkCap();
  const [inp, out] = priceFor(MODELS[model] || model);
  const hold = ((prompt.length + system.length) / 3 * inp + 3000 * out) / 1e6;
  held += hold;
  try { return await callModel({ prompt, schema, system, model, timeoutMs }); }
  finally { held -= hold; }
}

async function callModel({ prompt, schema, system, model, timeoutMs }) {
  if (hasApiKey()) return extractJsonApi({ prompt, schema, system, model });
  const out = await run([
    '-p', '--model', model, '--tools', '', '--strict-mcp-config',
    '--system-prompt', system,
    '--output-format', 'json', '--json-schema', JSON.stringify(schema),
  ], { input: prompt, timeoutMs });
  const res = JSON.parse(out);
  if (res.is_error) throw new Error(`model call failed: ${res.result}`);
  record(res.total_cost_usd ?? 0);
  return { data: res.structured_output ?? JSON.parse(res.result), costUsd: res.total_cost_usd ?? 0 };
}

/** A coding agent working inside `cwd` with file and shell tools until it finishes. */
export async function runAgent({ prompt, cwd, addDirs = [], model = 'opus', maxBudgetUsd = 25, onLine, timeoutMs }) {
  const args = [
    '-p', '--model', model, '--strict-mcp-config',
    '--permission-mode', 'acceptEdits',
    '--allowedTools', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash(npm *)', 'Bash(npx *)', 'Bash(node *)', 'Bash(ls *)', 'Bash(mkdir *)',
    '--max-budget-usd', String(maxBudgetUsd),
    '--output-format', 'json',
  ];
  for (const d of addDirs) args.push('--add-dir', d);
  const out = await run(args, { input: prompt, cwd, onLine, timeoutMs });
  const res = JSON.parse(out);
  return { ok: !res.is_error, summary: res.result, costUsd: res.total_cost_usd ?? 0, turns: res.num_turns, seconds: Math.round((res.duration_ms ?? 0) / 1000) };
}
