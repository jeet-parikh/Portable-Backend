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

/** One-shot structured extraction: prompt in, JSON matching `schema` out. No tools. */
export async function extractJson({ prompt, schema, system, model = 'sonnet' }) {
  const out = await run([
    '-p', '--model', model, '--tools', '', '--strict-mcp-config',
    '--system-prompt', system,
    '--output-format', 'json', '--json-schema', JSON.stringify(schema),
  ], { input: prompt });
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
