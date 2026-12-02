// PreToolUse (Edit|Write): refuse hand edits to generated or secret files.
let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  let file = '';
  try { file = String(JSON.parse(raw).tool_input?.file_path || ''); } catch { process.exit(0); }
  const f = file.replace(/\\/g, '/');
  const rules = [
    [/(^|\/)server\/inline-html\.ts$/, 'server/inline-html.ts is generated: run `npm run build:inline` (or `npm run deploy:neon`) instead of editing it.'],
    [/(^|\/)\.env(\.(?!example$)[^/]*)?$/, '.env files hold secrets and must not be edited by Claude; ask the user to change them.'],
    [/(^|\/)package-lock\.json$/, 'package-lock.json is managed by npm: change dependencies with `npm install <pkg>` instead.'],
  ];
  const hit = rules.find(([re]) => re.test(f));
  if (!hit) process.exit(0);
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: hit[1] },
  }));
});
