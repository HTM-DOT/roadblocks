// Roadblocks Self-Hosted PC Launcher (Local Node Server + Tailscale Funnel or Cloudflare Tunnel + GitHub Discovery).
// Tailscale Funnel (stable *.ts.net URL, but routed via New York) is opt-in: ROADBLOCKS_TUNNEL=tailscale.
// Named Tunnel (optional fixed domain): set CLOUDFLARED_TUNNEL_TOKEN=<token> and ROADBLOCKS_PUBLIC_URL=https://api.yourdomain.com
// before running `npm run host:pc`. Default mode uses a free Quick Tunnel (no account or credit card required).

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 3000);
const DATA_FILE = path.join(ROOT, 'data', 'roadblocks.json');
const DATASTORE_FILE = path.join(ROOT, 'data', 'roadblocks-datastore.json');
const BACKUP_DIR = path.join(ROOT, 'data', 'backups');
const MAX_BACKUPS = 10;
const DISCOVERY_BRANCH = 'server-endpoint';

function findBin(candidates) {
  for (const bin of candidates) {
    if (!bin) continue;
    const probe = spawnSync(bin, ['--version'], { encoding: 'utf8', windowsHide: true });
    if (probe.status === 0) return bin;
  }
  return null;
}

function findCloudflared() {
  return findBin([
    'cloudflared',
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'),
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
  ]);
}

// Tailscale Funnel gives a stable https://<machine>.<tailnet>.ts.net URL that networks blocking
// *.trycloudflare.com still reach. Returns { bin, url } when installed and logged in, else null.
function findTailscaleFunnel() {
  const bin = findBin(['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe']);
  if (!bin) return null;
  const res = spawnSync(bin, ['status', '--json'], { encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) return null;
  try {
    const status = JSON.parse(res.stdout);
    const dnsName = String(status?.Self?.DNSName || '').replace(/\.$/, '');
    if (status?.BackendState !== 'Running' || !dnsName) return null;
    return { bin, url: `https://${dnsName}` };
  } catch {
    return null;
  }
}

function backupFileWithRetention(srcFile, prefix, stamp) {
  if (!fs.existsSync(srcFile)) return;
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const dest = path.join(BACKUP_DIR, `${prefix}-${stamp}.json`);
  fs.copyFileSync(srcFile, dest);
  const files = fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.startsWith(`${prefix}-`) && f.endsWith('.json') && (prefix !== 'roadblocks' || !f.startsWith('roadblocks-datastore-')))
    .sort();
  while (files.length > MAX_BACKUPS) {
    const old = files.shift();
    if (old) fs.unlinkSync(path.join(BACKUP_DIR, old));
  }
  console.log(`[host-pc] Backup saved: data/backups/${path.basename(dest)}`);
}

function backupDatabase() {
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    backupFileWithRetention(DATA_FILE, 'roadblocks', stamp);
    backupFileWithRetention(DATASTORE_FILE, 'roadblocks-datastore', stamp);
  } catch (err) {
    console.warn('[host-pc] Backup warning:', err instanceof Error ? err.message : String(err));
  }
}

function runGit(args, input) {
  const res = spawnSync('git', args, {
    cwd: ROOT,
    input,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${(res.stderr || res.stdout || '').trim()}`);
  }
  return (res.stdout || '').trim();
}

function publishDiscoveryEndpoint(publicUrl) {
  const payload = JSON.stringify({ url: publicUrl, updatedAt: new Date().toISOString() }, null, 2) + '\n';
  const blobOid = runGit(['hash-object', '-w', '--stdin'], payload);
  const treeOid = runGit(['mktree'], `100644 blob ${blobOid}\tserver.json\n`);
  const commitOid = runGit(['commit-tree', treeOid, '-m', `chore: update server endpoint (${publicUrl})`]);
  runGit(['push', '--force', 'origin', `${commitOid}:refs/heads/${DISCOVERY_BRANCH}`]);
  console.log(`[host-pc] Published endpoint to origin/${DISCOVERY_BRANCH} (server.json)`);
}

async function waitForHealth(url, attempts = 25, delayMs = 1000) {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(4000) });
      if (res.ok) {
        const json = await res.json();
        if (json && json.ok) return json;
      }
    } catch {
      // retry while starting or propagating DNS
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return null;
}

async function main() {
  const namedToken = process.env.CLOUDFLARED_TUNNEL_TOKEN?.trim();
  const namedPublicUrl = process.env.ROADBLOCKS_PUBLIC_URL?.trim().replace(/\/$/, '');
  // Cloudflare first: its edge is in-country (~20 ms), while Funnel ingress is in New York (~75 ms each way,
  // measured 2026-12-04), which made external players lag. Funnel only with ROADBLOCKS_TUNNEL=tailscale or no cloudflared.
  const wantFunnel = !namedToken && process.env.ROADBLOCKS_TUNNEL === 'tailscale';
  const cloudflaredBin = wantFunnel ? null : findCloudflared();
  const funnel = !cloudflaredBin && !namedToken ? findTailscaleFunnel() : null;
  if (!funnel && !cloudflaredBin) {
    console.error('[host-pc] No tunnel available. Install cloudflared (recommended, lowest latency):');
    console.error('  winget install --id Cloudflare.cloudflared -e');
    console.error('or install and log in to Tailscale (Funnel fallback):');
    console.error('  winget install --id Tailscale.Tailscale -e');
    process.exit(1);
  }

  console.log('[host-pc] Building server...');
  const buildRes = spawnSync('npm run build:server', {
    cwd: ROOT,
    stdio: 'inherit',
    shell: true,
  });
  if (buildRes.status !== 0) {
    console.error('[host-pc] Server build failed.');
    process.exit(buildRes.status || 1);
  }

  backupDatabase();
  const backupTimer = setInterval(backupDatabase, 30 * 60 * 1000);

  const serverEnv = { ...process.env };
  delete serverEnv.DATABASE_URL;
  serverEnv.ROADBLOCKS_SINGLE_INSTANCE = '1';
  serverEnv.TRUST_PROXY = '1';
  serverEnv.PORT = String(PORT);

  console.log(`[host-pc] Starting local Roadblocks server on http://127.0.0.1:${PORT} (storage=local-file)...`);
  const serverProc = spawn(process.execPath, [path.join(ROOT, 'dist-server', 'index.mjs')], {
    cwd: ROOT,
    env: serverEnv,
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  });

  let tunnelProc = null;
  let shuttingDown = false;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(backupTimer);
    if (tunnelProc && !tunnelProc.killed) {
      try { tunnelProc.kill(); } catch { /* ignore */ }
    }
    if (serverProc && serverProc.exitCode === null && !serverProc.killed) {
      // Ask the server to flush DataStore/room saves first (kill() on Windows skips its handlers); force after 6 s.
      const force = setTimeout(() => {
        try { serverProc.kill(); } catch { /* ignore */ }
        process.exit(code);
      }, 6000);
      serverProc.once('exit', () => { clearTimeout(force); process.exit(code); });
      try { serverProc.send('shutdown'); } catch { serverProc.kill(); }
      return;
    }
    process.exit(code);
  };
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  serverProc.on('exit', (code) => {
    if (code && code !== 0) {
      console.error(`[host-pc] Local server exited with code ${code}`);
      shutdown(code);
    }
  });

  const localHealth = await waitForHealth(`http://127.0.0.1:${PORT}`, 20, 500);
  if (!localHealth) {
    console.error('[host-pc] Local server did not become healthy in time.');
    shutdown(1);
    return;
  }
  console.log(
    `[host-pc] Local server healthy: storage=${localHealth.storage} users=${localHealth.users} places=${localHealth.communityPlaces}`
  );

  let publishedUrl = '';
  const onTunnelReady = async (url) => {
    if (publishedUrl) return;
    publishedUrl = url;
    console.log(`[host-pc] Tunnel URL detected: ${url}`);
    console.log('[host-pc] Waiting for public HTTPS tunnel health check...');
    const remoteHealth = await waitForHealth(url, 30, 1000);
    if (!remoteHealth) {
      console.warn('[host-pc] Warning: public health check timed out, publishing anyway...');
    }
    try {
      publishDiscoveryEndpoint(url);
    } catch (err) {
      console.error('[host-pc] Failed to publish discovery endpoint:', err instanceof Error ? err.message : String(err));
    }
    console.log('');
    console.log('============================================================');
    console.log('  ROADBLOCKS PC SERVER ONLINE');
    console.log(`  Public URL : ${url}`);
    console.log(`  Health     : ${remoteHealth ? `OK (storage=${remoteHealth.storage}, users=${remoteHealth.users}, places=${remoteHealth.communityPlaces})` : 'Pending DNS propagation'}`);
    console.log('  Site       : https://htm-dot.github.io/roadblocks/#/catalog');
    console.log('  Press Ctrl+C to stop server and tunnel.');
    console.log('============================================================');
    console.log('');
  };

  if (funnel) {
    // Foreground funnel: stops with this process. Inherit stdio so a "enable Funnel" link is visible.
    console.log(`[host-pc] Opening Tailscale Funnel (${funnel.url})...`);
    tunnelProc = spawn(funnel.bin, ['funnel', String(PORT)], { cwd: ROOT, stdio: 'inherit', windowsHide: true });
    tunnelProc.on('exit', (code) => {
      console.error(`[host-pc] tailscale funnel exited with code ${code ?? 0}`);
      shutdown(code || 0);
    });
    setTimeout(() => { onTunnelReady(funnel.url); }, 2500);
    return;
  }

  const cfArgs = namedToken
    ? ['tunnel', '--no-autoupdate', 'run', '--token', namedToken]
    : ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PORT}`];

  console.log(
    namedToken
      ? '[host-pc] Opening Named Cloudflare Tunnel...'
      : '[host-pc] Opening free Cloudflare Quick Tunnel...'
  );

  tunnelProc = spawn(cloudflaredBin, cfArgs, {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  if (namedToken && namedPublicUrl) {
    setTimeout(() => { onTunnelReady(namedPublicUrl); }, 2500);
  }

  const urlRegex = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
  const handleCfOutput = (chunk) => {
    const text = chunk.toString('utf8');
    if (!publishedUrl) {
      const m = urlRegex.exec(text);
      if (m) onTunnelReady(m[0]);
    }
  };
  tunnelProc.stdout.on('data', handleCfOutput);
  tunnelProc.stderr.on('data', handleCfOutput);
  tunnelProc.on('exit', (code) => {
    console.error(`[host-pc] cloudflared exited with code ${code ?? 0}`);
    shutdown(code || 0);
  });
}

main().catch((err) => {
  console.error('[host-pc] Fatal error:', err);
  process.exit(1);
});
