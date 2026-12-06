// Model access for the pipeline. For the spike this shells out to the Claude
// Code CLI in headless mode; in production the same two functions would call
// the Claude Agent SDK inside a per-job sandbox.
import { spawn } from 'node:child_process';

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
  if (res.stop_reason === 'refusal') throw new Error(`model declined: ${res.stop_details?.category ?? 'unknown'}`);
  if (res.stop_reason === 'max_tokens') throw new Error('model output was cut off');
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return { data: JSON.parse(text), costUsd: 0 };
}

/** One-shot structured extraction: prompt in, JSON matching `schema` out. No tools. */
export async function extractJson({ prompt, schema, system, model = 'sonnet', timeoutMs = 180000 }) {
  if (hasApiKey()) return extractJsonApi({ prompt, schema, system, model });
  const out = await run([
    '-p', '--model', model, '--tools', '', '--strict-mcp-config',
    '--system-prompt', system,
    '--output-format', 'json', '--json-schema', JSON.stringify(schema),
  ], { input: prompt, timeoutMs });
  const res = JSON.parse(out);
  if (res.is_error) throw new Error(`model call failed: ${res.result}`);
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
