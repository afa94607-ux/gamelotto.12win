/**
 * Lottery12KH — Isolated Staging HTTPS Verification Script
 *
 * Tests https://lottery12kh-api-staging.afa94607.workers.dev against
 * the isolated staging D1 database (`lottery12kh-platform-staging`).
 * Uses a temporary randomly generated test admin and cleans up afterward.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_DIR = path.resolve(__dirname, '..');

const STAGING_URL = process.env.STAGING_URL || 'https://lottery12kh-api-staging.afa94607.workers.dev';
const TEST_ADMIN_ID = `ADM-STG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
const TEST_ADMIN_USER = `stg_admin_${crypto.randomBytes(4).toString('hex')}`;
const TEST_ADMIN_PASS = `StgPass_${crypto.randomBytes(12).toString('hex')}!`;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derivedKey}`;
}

function d1ExecStaging(sql) {
  const wranglerBin = path.join(WORKER_DIR, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler');
  const singleLine = sql.replace(/\s+/g, ' ').trim();
  execSync(`"${wranglerBin}" d1 execute lottery12kh-platform-staging --env staging --remote --command "${singleLine.replace(/"/g, '\\"')}"`, {
    cwd: WORKER_DIR,
    stdio: 'pipe',
  });
}

async function api(pathname, options = {}) {
  const { method = 'GET', body, token, cookie, origin } = options;
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (cookie) headers['Cookie'] = cookie;
  if (origin) headers['Origin'] = origin;

  const res = await fetch(`${STAGING_URL}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return { status: res.status, ok: res.ok, headers: res.headers, setCookies, json, text };
}

async function main() {
  console.log(`Testing Staging Worker: ${STAGING_URL}`);

  // 1. Health check
  const health = await api('/api/health');
  assert.equal(health.status, 200, 'Staging /api/health must return 200');
  assert.equal(health.json?.ok, true);
  assert.equal(health.json?.runtime, 'cloudflare-workers-d1');
  console.log('  ✅ [1/6] Staging /api/health returned 200 JSON');

  // 2. Unauthenticated /api/auth/admin/session must return 401 JSON (not HTML!)
  const unauthSess = await api('/api/auth/admin/session');
  assert.equal(unauthSess.status, 401, 'Unauthenticated /api/auth/admin/session must return 401');
  assert.ok(
    (unauthSess.headers.get('content-type') || '').includes('application/json'),
    'Content-Type must be application/json'
  );
  assert.equal(unauthSess.json?.authenticated, false);
  console.log('  ✅ [2/6] Staging /api/auth/admin/session returned 401 JSON (not HTML)');

  // 3. Seed temporary isolated staging test admin
  const hash = hashPassword(TEST_ADMIN_PASS);
  const perms = JSON.stringify(['all', 'users.manage', 'rounds.manage', 'results.manage', 'bets.view', 'finance.manage', 'settings.manage', 'audit.view']);
  d1ExecStaging(
    `INSERT INTO admins (id, username, display_name, role, permissions_json, password_hash, status, created_at, last_login, session_version) VALUES ('${TEST_ADMIN_ID}', '${TEST_ADMIN_USER}', 'Staging Verification Admin', 'super_admin', '${perms}', '${hash}', 'active', '2026-11-20 00:00', NULL, 1);`
  );

  try {
    // 4. Reject invalid password
    const badLogin = await api('/api/auth/admin/login', {
      method: 'POST',
      body: { username: TEST_ADMIN_USER, password: 'WrongPassword!' },
    });
    assert.equal(badLogin.status, 401, 'Invalid password must return 401');

    // 5. Valid login with CORS origin check
    const login = await api('/api/auth/admin/login', {
      method: 'POST',
      origin: 'https://gamelotto-12win.afa94607.workers.dev',
      body: { username: TEST_ADMIN_USER, password: TEST_ADMIN_PASS },
    });
    assert.equal(login.status, 200, 'Staging admin login must succeed');
    assert.ok(login.json?.token, 'Login must return session token');
    assert.equal(
      login.headers.get('access-control-allow-origin'),
      'https://gamelotto-12win.afa94607.workers.dev',
      'CORS must reflect allowed origin'
    );
    const cookieHeader = login.setCookies.map((c) => c.split(';')[0]).join('; ');
    assert.ok(cookieHeader.includes('l12kh_admin_sid='), 'Set-Cookie must include l12kh_admin_sid');
    console.log('  ✅ [3/6] Staging admin login, CORS & HTTPS Set-Cookie verified');

    // 6. Session persistence check (both Cookie and Bearer token)
    const sessByCookie = await api('/api/auth/admin/session', { cookie: cookieHeader });
    assert.equal(sessByCookie.status, 200);
    assert.equal(sessByCookie.json?.authenticated, true);
    assert.equal(sessByCookie.json?.admin?.username, TEST_ADMIN_USER);

    const sessByToken = await api('/api/auth/admin/session', { token: login.json.token });
    assert.equal(sessByToken.status, 200);
    assert.equal(sessByToken.json?.authenticated, true);
    console.log('  ✅ [4/6] Staging /api/auth/admin/session verified with Cookie & Bearer token');

    // 7. Protected admin API
    const overview = await api('/api/admin/overview', { token: login.json.token });
    assert.equal(overview.status, 200);
    assert.ok(overview.json?.metrics, 'Protected /api/admin/overview must return metrics');
    console.log('  ✅ [5/6] Staging protected /api/admin/overview verified');

    // 8. Logout & post-logout session invalidation
    const logout = await api('/api/auth/admin/logout', { method: 'POST', token: login.json.token });
    assert.equal(logout.status, 200);
    const postLogout = await api('/api/auth/admin/session', { token: login.json.token });
    assert.equal(postLogout.status, 401, 'Session must be invalidated after logout');
    console.log('  ✅ [6/6] Staging admin logout & session invalidation verified');
  } finally {
    // Clean up temporary staging test admin & its audit logs
    d1ExecStaging(`DELETE FROM sessions WHERE account_id = '${TEST_ADMIN_ID}';`);
    d1ExecStaging(`DELETE FROM audit_logs WHERE actor_id = '${TEST_ADMIN_ID}';`);
    d1ExecStaging(`DELETE FROM admins WHERE id = '${TEST_ADMIN_ID}';`);
  }

  console.log('\n🎉 ALL STAGING HTTPS VERIFICATION CHECKS PASSED!');
}

main().catch((err) => {
  console.error('\n❌ Staging verification failed:', err);
  process.exit(1);
});
