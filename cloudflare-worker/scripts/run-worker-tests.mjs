/**
 * Lottery12KH — Cloudflare Worker + Local D1 + Durable Object E2E Test Suite
 *
 * Uses an isolated temporary `--persist-to` directory in os.tmpdir() and port 8788
 * so it NEVER modifies remote D1 or local dev state.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_DIR = path.resolve(__dirname, '..');

const PORT = Number(process.env.WORKER_TEST_PORT || 8788);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const PERSIST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lottery12kh_worker_d1_'));

// Isolated, randomly generated test credentials (never real or default credentials)
const ADMIN_USER = `test_admin_${crypto.randomBytes(4).toString('hex')}`;
const ADMIN_PASS = `TestAdm_${crypto.randomBytes(12).toString('hex')}!`;
const PLAYER_1_PASS = `TestP1_${crypto.randomBytes(10).toString('hex')}!`;
const PLAYER_2_PASS = `TestP2_${crypto.randomBytes(10).toString('hex')}!`;

function hashTestPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derivedKey}`;
}

function extractSetCookies(res) {
  if (typeof res.headers.getSetCookie === 'function') {
    return res.headers.getSetCookie();
  }
  const raw = res.headers.get('set-cookie');
  return raw ? [raw] : [];
}

function parseCookieHeader(setCookies) {
  return setCookies
    .map((c) => c.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

async function api(pathname, options = {}) {
  const { method = 'GET', body, token, cookie, origin, headers = {} } = options;
  const reqHeaders = { ...headers };
  if (body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  if (token) {
    reqHeaders['Authorization'] = `Bearer ${token}`;
  }
  if (cookie) {
    reqHeaders['Cookie'] = cookie;
  }
  if (origin) {
    reqHeaders['Origin'] = origin;
  }
  const res = await fetch(`${BASE_URL}${pathname}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { _raw: text };
  }
  return {
    status: res.status,
    ok: res.ok,
    headers: res.headers,
    setCookies: extractSetCookies(res),
    json,
  };
}

async function waitForHealth(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch {
      // starting
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Worker dev server did not become healthy on ${BASE_URL} within ${timeoutMs}ms`);
}

function connectWs({ portalMode, playerToken, adminToken }) {
  return new Promise((resolve, reject) => {
    const messages = [];
    const token = portalMode === 'admin' ? adminToken : playerToken;
    const qs = new URLSearchParams({ portal: portalMode });
    if (token) qs.set('token', token);
    const ws = new WebSocket(`${WS_URL}?${qs.toString()}`);
    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      reject(new Error(`WS connect/init timeout for ${portalMode}`));
    }, 10000);

    let initResolved = false;

    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          type: 'AUTH',
          portalMode,
          ...(playerToken ? { playerToken } : {}),
          ...(adminToken ? { adminToken } : {}),
        })
      );
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        messages.push(msg);
        if (!initResolved && msg.type === 'INIT_STATE') {
          initResolved = true;
          clearTimeout(timer);
          resolve({ ws, messages, initPayload: msg.payload });
        }
      } catch {
        // ignore
      }
    });

    ws.on('error', (err) => {
      if (!initResolved) {
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}

async function waitForWsEvent(messages, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = messages.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for WebSocket event');
}

function startWranglerDev() {
  const wranglerBin = path.join(WORKER_DIR, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler');
  const child = spawn(
    wranglerBin,
    ['dev', '--local', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', PERSIST_DIR],
    {
      cwd: WORKER_DIR,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  return child;
}

async function stopProcess(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      execSync(`taskkill /pid ${child.pid} /T /F`, { stdio: 'ignore' });
      return;
    } catch {
      // fallback
    }
  }
  child.kill('SIGKILL');
}

async function main() {
  console.log('Applying local D1 migrations to isolated test DB...');
  const wranglerBin = path.join(WORKER_DIR, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler');
  execSync(`"${wranglerBin}" d1 migrations apply lottery12kh-platform --local --persist-to "${PERSIST_DIR}"`, {
    cwd: WORKER_DIR,
    stdio: 'pipe',
  });

  // Seed isolated random test admin into the temporary local D1 DB only
  const testSeedSql = path.join(PERSIST_DIR, 'seed_test_admin.sql');
  const adminHash = hashTestPassword(ADMIN_PASS);
  const permsJson = JSON.stringify(['all', 'users.manage', 'rounds.manage', 'results.manage', 'bets.view', 'finance.manage', 'settings.manage', 'audit.view']);
  fs.writeFileSync(
    testSeedSql,
    `INSERT INTO admins (id, username, display_name, role, permissions_json, password_hash, status, created_at, last_login, session_version)
     VALUES ('ADM-TEST-001', '${ADMIN_USER}', 'Isolated Test Admin', 'super_admin', '${permsJson}', '${adminHash}', 'active', '2026-11-20 00:00', NULL, 1);\n`,
    'utf-8'
  );
  execSync(`"${wranglerBin}" d1 execute lottery12kh-platform --local --persist-to "${PERSIST_DIR}" --file "${testSeedSql}"`, {
    cwd: WORKER_DIR,
    stdio: 'pipe',
  });

  let server = startWranglerDev();
  const logs = [];
  server.stdout.on('data', (d) => logs.push(d.toString()));
  server.stderr.on('data', (d) => logs.push(d.toString()));

  try {
    await waitForHealth();

    // Test A: Admin Panel Auth & Protection
    const badAdminLogin = await api('/api/auth/admin/login', {
      method: 'POST',
      body: { username: ADMIN_USER, password: 'WrongPassword!' },
    });
    assert.equal(badAdminLogin.status, 401, 'Invalid admin password must be rejected');

    const unauthSession = await api('/api/auth/admin/session');
    assert.equal(unauthSession.status, 401, 'Unauthenticated admin session must return 401 JSON');
    assert.equal(unauthSession.json?.authenticated, false);

    const adminLogin = await api('/api/auth/admin/login', {
      method: 'POST',
      body: { username: ADMIN_USER, password: ADMIN_PASS },
    });
    assert.equal(adminLogin.status, 200, 'Admin login must succeed');
    const adminToken = adminLogin.json.token;
    const adminCookie = parseCookieHeader(adminLogin.setCookies);
    assert.ok(adminToken, 'Admin token must be returned');

    const validAdminSession = await api('/api/auth/admin/session', { cookie: adminCookie });
    assert.equal(validAdminSession.status, 200);
    assert.equal(validAdminSession.json.authenticated, true);
    assert.equal(validAdminSession.json.admin.username, ADMIN_USER);

    const overview = await api('/api/admin/overview', { token: adminToken });
    assert.equal(overview.status, 200);
    assert.ok(overview.json.metrics, 'Admin overview must include metrics');

    console.log('  ✅ [Test A] Admin login, session, overview & unauthorized rejection passed');

    // Test B & C: Player creation, login, and strict isolation
    const p1Res = await api('/api/admin/players', {
      method: 'POST',
      token: adminToken,
      body: { username: 'worker_a001', password: PLAYER_1_PASS, displayName: 'Worker A001', phone: '011111111' },
    });
    assert.equal(p1Res.status, 201);
    const p1Id = p1Res.json.player.id;

    const p2Res = await api('/api/admin/players', {
      method: 'POST',
      token: adminToken,
      body: { username: 'worker_a002', password: PLAYER_2_PASS, displayName: 'Worker A002', phone: '022222222' },
    });
    assert.equal(p2Res.status, 201);
    const p2Id = p2Res.json.player.id;

    const dep1 = await api('/api/transaction', {
      method: 'POST',
      token: adminToken,
      body: { playerId: p1Id, type: 'deposit', amount: 500000, method: 'ABA Bank', status: 'approved', referenceId: 'REF-W-A001' },
    });
    assert.equal(dep1.status, 200);
    assert.equal(dep1.json.newBalance, 500000);

    // Duplicate referenceId must be rejected with 409
    const dupDep = await api('/api/transaction', {
      method: 'POST',
      token: adminToken,
      body: { playerId: p1Id, type: 'deposit', amount: 500000, method: 'ABA Bank', status: 'approved', referenceId: 'REF-W-A001' },
    });
    assert.equal(dupDep.status, 409);

    const dep2 = await api('/api/transaction', {
      method: 'POST',
      token: adminToken,
      body: { playerId: p2Id, type: 'deposit', amount: 250000, method: 'Wing', status: 'approved', referenceId: 'REF-W-A002' },
    });
    assert.equal(dep2.status, 200);
    assert.equal(dep2.json.newBalance, 250000);

    const p1Login = await api('/api/auth/player/login', {
      method: 'POST',
      body: { username: 'worker_a001', password: PLAYER_1_PASS },
    });
    assert.equal(p1Login.status, 200);
    const p1Token = p1Login.json.token;

    const p2Login = await api('/api/auth/player/login', {
      method: 'POST',
      body: { username: 'worker_a002', password: PLAYER_2_PASS },
    });
    assert.equal(p2Login.status, 200);
    const p2Token = p2Login.json.token;

    // Cross-player access must be rejected
    const p1AdminCheck = await api('/api/admin/overview', { token: p1Token });
    assert.equal(p1AdminCheck.status, 403, 'Player token must be rejected from admin APIs');

    const p1CrossReport = await api(`/api/player/win-loss?playerId=${p2Id}`, { token: p1Token });
    assert.equal(p1CrossReport.status, 403, 'A001 cannot view A002 win/loss');

    const p1SelfDeposit = await api('/api/transaction', {
      method: 'POST',
      token: p1Token,
      body: { type: 'deposit', amount: 100000, method: 'ABA Bank' },
    });
    assert.equal(p1SelfDeposit.status, 403, 'Players cannot deposit independently');

    console.log('  ✅ [Test B & C] Player login, A001/A002 isolation, duplicate guard & role separation passed');

    // Test D & F: WebSocket real-time + betting + draw settlement + refund
    const ws1 = await connectWs({ portalMode: 'player', playerToken: p1Token });
    const ws2 = await connectWs({ portalMode: 'player', playerToken: p2Token });

    assert.equal(ws1.initPayload.balance, 500000);
    assert.equal(ws2.initPayload.balance, 250000);

    const currentRoundId = `2004#${ws1.initPayload.currentRoundIndex}`;

    // P1 bets 50,000 on animal_1 (odds 11) -> potential 550,000
    const bet1 = await api('/api/bet', {
      method: 'POST',
      token: p1Token,
      body: {
        betRecord: {
          id: 'bet-w-1',
          roundId: currentRoundId,
          time: '12:00',
          bets: [{ type: 'animal_1', label: 'ជូត', amount: 50000, odds: 11, won: false, payout: 0 }],
          totalStake: 50000,
          totalPotentialPayout: 550000,
          totalPayout: 0,
          netProfit: 0,
          status: 'pending',
        },
      },
    });
    assert.equal(bet1.status, 200);
    assert.equal(bet1.json.newBalance, 450000);

    // P2 bets 20,000 on animal_2 (will lose when 1 is drawn)
    const bet2 = await api('/api/bet', {
      method: 'POST',
      token: p2Token,
      body: {
        betRecord: {
          id: 'bet-w-2',
          roundId: currentRoundId,
          time: '12:00',
          bets: [{ type: 'animal_2', label: 'ឆ្លូវ', amount: 20000, odds: 11, won: false, payout: 0 }],
          totalStake: 20000,
          totalPotentialPayout: 220000,
          totalPayout: 0,
          netProfit: 0,
          status: 'pending',
        },
      },
    });
    assert.equal(bet2.status, 200);
    assert.equal(bet2.json.newBalance, 230000);

    // P2 bets another 10,000 and admin refunds it
    const bet2RefundTarget = await api('/api/bet', {
      method: 'POST',
      token: p2Token,
      body: {
        betRecord: {
          id: 'bet-w-2-ref',
          roundId: currentRoundId,
          time: '12:00',
          bets: [{ type: 'small', label: 'តូច', amount: 10000, odds: 1.95, won: false, payout: 0 }],
          totalStake: 10000,
          totalPotentialPayout: 19500,
          totalPayout: 0,
          netProfit: 0,
          status: 'pending',
        },
      },
    });
    assert.equal(bet2RefundTarget.status, 200);
    assert.equal(bet2RefundTarget.json.newBalance, 220000);

    const refundRes = await api('/api/admin/bets/bet-w-2-ref/refund', {
      method: 'POST',
      token: adminToken,
      body: { reason: 'Test void' },
    });
    assert.equal(refundRes.status, 200);
    assert.equal(refundRes.json.newBalance, 230000);

    // Double refund must be rejected
    const dupRefund = await api('/api/admin/bets/bet-w-2-ref/refund', {
      method: 'POST',
      token: adminToken,
      body: { reason: 'Duplicate' },
    });
    assert.equal(dupRefund.status, 400);

    // Trigger force draw with targetNumber=1 (P1 wins 550,000 -> balance 1,000,000; P2 loses -> balance 230,000)
    const forceDraw = await api('/api/admin/force-draw', {
      method: 'POST',
      token: adminToken,
      body: { targetNumber: 1 },
    });
    assert.equal(forceDraw.status, 200);

    const [fin1, fin2] = await Promise.all([
      waitForWsEvent(ws1.messages, (m) => m.type === 'DRAW_FINISHED', 20000),
      waitForWsEvent(ws2.messages, (m) => m.type === 'DRAW_FINISHED', 20000),
    ]);

    assert.equal(fin1.outcomeResult.number, 1);
    assert.equal(fin2.outcomeResult.number, 1);
    assert.equal(fin1.newBalance, 1000000, 'P1 must receive 550,000 payout (450k + 550k = 1M)');
    assert.equal(fin2.newBalance, 230000, 'P2 balance must remain 230,000');
    assert.ok(fin1.recentBets.every((b) => b.playerId === p1Id), 'P1 WS must only contain P1 bets');
    assert.ok(fin2.recentBets.every((b) => b.playerId === p2Id), 'P2 WS must only contain P2 bets');

    ws1.ws.terminate();
    ws2.ws.terminate();

    console.log('  ✅ [Test D & F] Atomic betting, refund, draw settlement & scoped WebSockets passed');

    // Test E: Restart Worker and verify D1 persistence
    await stopProcess(server);
    await new Promise((r) => setTimeout(r, 1000));

    server = startWranglerDev();
    await waitForHealth();

    const p1StateAfterRestart = await api('/api/state', { token: p1Token });
    assert.equal(p1StateAfterRestart.status, 200);
    assert.equal(p1StateAfterRestart.json.balance, 1000000, 'P1 balance must persist across Worker restart');
    assert.equal(p1StateAfterRestart.json.recentBets[0].status, 'won', 'P1 settled bet must persist');

    const adminOverviewAfterRestart = await api('/api/admin/overview', { token: adminToken });
    assert.equal(adminOverviewAfterRestart.status, 200);
    assert.equal(adminOverviewAfterRestart.json.ownerLottery12Report.summary.totalValidStakes, 70000);
    assert.equal(adminOverviewAfterRestart.json.ownerLottery12Report.summary.totalPayouts, 550000);

    // Admin logout revokes session
    const logoutRes = await api('/api/auth/admin/logout', { method: 'POST', token: adminToken });
    assert.equal(logoutRes.status, 200);
    const postLogoutCheck = await api('/api/auth/admin/session', { token: adminToken });
    assert.equal(postLogoutCheck.status, 401);

    console.log('  ✅ [Test E] D1 persistence across Worker restart & admin logout revocation passed');
    console.log('\n🎉 ALL CLOUDFLARE WORKER + D1 + DURABLE OBJECT E2E TESTS PASSED!');
  } catch (err) {
    console.error('\n❌ Worker E2E Test Failed:', err);
    if (logs.length > 0) {
      console.error('--- Wrangler Dev Logs ---\n' + logs.slice(-25).join(''));
    }
    process.exitCode = 1;
  } finally {
    await stopProcess(server);
    try {
      fs.rmSync(PERSIST_DIR, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

main();
