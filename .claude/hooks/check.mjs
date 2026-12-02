// Stop hook: when src/ or server/ changed, run typecheck + tests and send failures back to Claude (exit 2).
import { execSync } from 'node:child_process';

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  let input = {};
  try { input = JSON.parse(raw || '{}'); } catch { /* no payload */ }
  if (input.stop_hook_active) process.exit(0); // already continued once because of this hook: don't loop

  const sh = (cmd) => {
    try { return { ok: true, out: execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 << 20 }) }; }
    catch (e) { return { ok: false, out: `${e.stdout || ''}${e.stderr || ''}` }; }
  };

  // Nothing to check when no source changed since the last commit.
  const changed = sh('git status --porcelain -- src server').out.trim();
  if (!changed) process.exit(0);

  const problems = [];
  // Known pre-existing noise (see CLAUDE.md): pg typings in server/ and duplicate imports in physics.test.ts.
  const KNOWN = /(server\/[^:(]+\.ts\(\d+,\d+\): error TS70(16|06))|(physics\.test\.ts\(\d+,\d+\): error TS2300)/;
  const tsc = sh('npx tsc --noEmit');
  if (!tsc.ok) {
    const errs = tsc.out.split(/\r?\n/).filter((l) => /error TS\d+/.test(l) && !KNOWN.test(l));
    if (errs.length) problems.push(`Typecheck (${errs.length} new error(s)):\n${errs.slice(0, 15).join('\n')}`);
  }
  const test = sh('npm test --silent');
  if (!test.ok) {
    const lines = test.out.split(/\r?\n/).filter((l) => /not ok|fail|Error|✖/i.test(l));
    problems.push(`Tests failed:\n${lines.slice(0, 20).join('\n')}`);
  }

  if (problems.length === 0) process.exit(0);
  process.stderr.write(`Roadblocks check failed — fix before finishing:\n\n${problems.join('\n\n')}\n`);
  process.exit(2);
});
