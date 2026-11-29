/**
 * Lottery12KH — Safe Backup Migration & Reconciliation Script
 *
 * Reads a JSON state backup, validates integrity & duplicates, imports into
 * target D1 (staging by default; production requires explicit --confirm-production),
 * and reconciles all counts, financial totals, and password hash checksums.
 *
 * Never logs or prints passwords, hashes, or private player details.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = { target: 'staging', backup: '', confirmProduction: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--target' && argv[i + 1]) {
      args.target = argv[++i];
    } else if (argv[i] === '--backup' && argv[i + 1]) {
      args.backup = argv[++i];
    } else if (argv[i] === '--confirm-production') {
      args.confirmProduction = true;
    }
  }
  return args;
}

function sqlStr(val) {
  if (val === null || val === undefined) return 'NULL';
  return `'${String(val).replace(/'/g, "''")}'`;
}

function sqlInt(val) {
  const n = Math.round(Number(val || 0));
  return Number.isFinite(n) ? String(n) : '0';
}

function sqlReal(val) {
  const n = Number(val || 0);
  return Number.isFinite(n) ? String(n) : '0';
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function runD1File(dbName, envFlag, filePath) {
  const wranglerBin = path.join(WORKER_DIR, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler');
  const envArg = envFlag ? `--env ${envFlag}` : '--env=""';
  execSync(`"${wranglerBin}" d1 execute ${dbName} ${envArg} --remote --file "${filePath}"`, {
    cwd: WORKER_DIR,
    stdio: 'pipe',
  });
}

function queryD1Json(dbName, envFlag, sql) {
  const wranglerBin = path.join(WORKER_DIR, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler');
  const envArg = envFlag ? `--env ${envFlag}` : '--env=""';
  const singleLine = sql.replace(/\s+/g, ' ').trim();
  const out = execSync(
    `"${wranglerBin}" d1 execute ${dbName} ${envArg} --remote --json --command "${singleLine.replace(/"/g, '\\"')}"`,
    { cwd: WORKER_DIR, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const parsed = JSON.parse(out);
  return parsed[0]?.results || [];
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.backup) {
    throw new Error('Missing --backup <path>');
  }
  if (args.target === 'production' && !args.confirmProduction) {
    throw new Error('Production migration blocked: requires explicit --confirm-production flag.');
  }

  const dbName = args.target === 'production' ? 'lottery12kh-platform' : 'lottery12kh-platform-staging';
  const envFlag = args.target === 'production' ? '' : 'staging';

  const raw = fs.readFileSync(args.backup, 'utf-8');
  const data = JSON.parse(raw);

  const admins = Array.isArray(data.admins) ? data.admins : [];
  const players = Array.isArray(data.players) ? data.players : [];
  const history = Array.isArray(data.history) ? data.history : [];
  const recentBets = Array.isArray(data.recentBets) ? data.recentBets : [];
  const transactions = Array.isArray(data.transactions) ? data.transactions : [];
  const auditLogs = Array.isArray(data.auditLogs) ? data.auditLogs : [];
  const settings = data.platformSettings || {};

  // Validate uniqueness & integer Riel integrity
  const adminIds = new Set();
  const adminUsers = new Set();
  for (const a of admins) {
    assert.ok(a.id && a.username && a.passwordHash, 'Admin missing required id/username/passwordHash');
    assert.ok(!adminIds.has(a.id), `Duplicate admin id: ${a.id}`);
    assert.ok(!adminUsers.has(a.username.toLowerCase()), `Duplicate admin username`);
    adminIds.add(a.id);
    adminUsers.add(a.username.toLowerCase());
  }

  const playerIds = new Set();
  const playerUsers = new Set();
  let expectedBalanceSum = 0;
  for (const p of players) {
    assert.ok(p.id && p.username && p.passwordHash, 'Player missing required id/username/passwordHash');
    assert.ok(!playerIds.has(p.id), `Duplicate player id: ${p.id}`);
    assert.ok(!playerUsers.has(p.username.toLowerCase()), `Duplicate player username`);
    assert.ok(Number.isFinite(Number(p.balance)) && Number(p.balance) >= 0, 'Invalid player balance');
    playerIds.add(p.id);
    playerUsers.add(p.username.toLowerCase());
    expectedBalanceSum += Math.round(Number(p.balance));
  }

  const betIds = new Set();
  let expectedStakeSum = 0;
  let expectedPayoutSum = 0;
  for (const b of recentBets) {
    assert.ok(b.id && b.roundId, 'Bet missing id/roundId');
    assert.ok(!betIds.has(b.id), `Duplicate bet id: ${b.id}`);
    betIds.add(b.id);
    expectedStakeSum += Math.round(Number(b.totalStake || 0));
    expectedPayoutSum += Math.round(Number(b.totalPayout || 0));
  }

  const txIds = new Set();
  const txRefs = new Set();
  let expectedTxAmountSum = 0;
  for (const t of transactions) {
    assert.ok(t.id && t.userName, 'Transaction missing id/userName');
    assert.ok(!txIds.has(t.id), `Duplicate tx id: ${t.id}`);
    txIds.add(t.id);
    if (t.referenceId) {
      assert.ok(!txRefs.has(t.referenceId), `Duplicate tx referenceId: ${t.referenceId}`);
      txRefs.add(t.referenceId);
    }
    expectedTxAmountSum += Math.round(Number(t.amount || 0));
  }

  const histRoundIds = new Set();
  for (const h of history) {
    assert.ok(h.roundId && h.roundIndex !== undefined, 'History missing roundId/roundIndex');
    assert.ok(!histRoundIds.has(h.roundId), `Duplicate history roundId: ${h.roundId}`);
    histRoundIds.add(h.roundId);
  }

  // Build temporary SQL script (active sessions are intentionally NOT migrated)
  const tmpSqlPath = path.join(os.tmpdir(), `l12kh_migrate_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.sql`);
  const lines = [];
  lines.push('PRAGMA foreign_keys = OFF;');
  lines.push('DELETE FROM sessions;');
  lines.push('DELETE FROM bet_items;');
  lines.push('DELETE FROM bet_records;');
  lines.push('DELETE FROM transactions;');
  lines.push('DELETE FROM lottery_history;');
  lines.push('DELETE FROM settled_rounds;');
  lines.push('DELETE FROM audit_logs;');
  lines.push('DELETE FROM players;');
  lines.push('DELETE FROM admins;');

  for (const a of admins) {
    lines.push(
      `INSERT INTO admins (id, username, display_name, role, permissions_json, password_hash, status, created_at, last_login, session_version) VALUES (${sqlStr(a.id)}, ${sqlStr(a.username)}, ${sqlStr(a.displayName)}, ${sqlStr(a.role)}, ${sqlStr(JSON.stringify(a.permissions || []))}, ${sqlStr(a.passwordHash)}, ${sqlStr(a.status || 'active')}, ${sqlStr(a.createdAt || '')}, ${sqlStr(a.lastLogin)}, ${sqlInt(a.sessionVersion || 1)});`
    );
  }

  for (const p of players) {
    lines.push(
      `INSERT INTO players (id, username, display_name, phone, password_hash, status, balance, bets_count_7d, created_at, last_login, session_version) VALUES (${sqlStr(p.id)}, ${sqlStr(p.username)}, ${sqlStr(p.displayName)}, ${sqlStr(p.phone || '—')}, ${sqlStr(p.passwordHash)}, ${sqlStr(p.status || 'active')}, ${sqlInt(p.balance)}, ${sqlInt(p.betsCount7d || 0)}, ${sqlStr(p.createdAt || '')}, ${sqlStr(p.lastLogin)}, ${sqlInt(p.sessionVersion || 1)});`
    );
  }

  for (const h of history) {
    lines.push(
      `INSERT INTO lottery_history (round_id, round_index, time, number, animal, color, size, parity, timestamp) VALUES (${sqlStr(h.roundId)}, ${sqlInt(h.roundIndex)}, ${sqlStr(h.time)}, ${sqlInt(h.number)}, ${sqlStr(h.animal)}, ${sqlStr(h.color)}, ${sqlStr(h.size)}, ${sqlStr(h.parity)}, ${sqlInt(h.timestamp)});`
    );
    lines.push(
      `INSERT OR IGNORE INTO settled_rounds (round_id, result_number, settled_at, settled_timestamp) VALUES (${sqlStr(h.roundId)}, ${sqlInt(h.number)}, ${sqlStr(h.time)}, ${sqlInt(h.timestamp)});`
    );
  }

  for (const b of recentBets) {
    lines.push(
      `INSERT INTO bet_records (id, player_id, username, round_id, time, bets_json, total_stake, total_potential_payout, total_payout, net_profit, status, placed_timestamp, accepted_odds, result_number, settled_at, settled_timestamp, void_reason) VALUES (${sqlStr(b.id)}, ${sqlStr(b.playerId || null)}, ${sqlStr(b.username || null)}, ${sqlStr(b.roundId)}, ${sqlStr(b.time)}, ${sqlStr(JSON.stringify(b.bets || []))}, ${sqlInt(b.totalStake)}, ${sqlInt(b.totalPotentialPayout || 0)}, ${sqlInt(b.totalPayout || 0)}, ${sqlInt(b.netProfit || 0)}, ${sqlStr(b.status || 'pending')}, ${sqlInt(b.placedTimestamp || Date.now())}, ${sqlReal(b.acceptedOdds ?? 1.95)}, ${b.resultNumber != null ? sqlInt(b.resultNumber) : 'NULL'}, ${sqlStr(b.settledAt || null)}, ${b.settledTimestamp != null ? sqlInt(b.settledTimestamp) : 'NULL'}, ${sqlStr(b.voidReason || null)});`
    );
    for (const leg of b.bets || []) {
      lines.push(
        `INSERT INTO bet_items (bet_record_id, type, label, amount, odds, potential_win, won, payout) VALUES (${sqlStr(b.id)}, ${sqlStr(leg.type)}, ${sqlStr(leg.label || leg.type)}, ${sqlInt(leg.amount)}, ${sqlReal(leg.odds)}, ${sqlInt(leg.potentialWin || Math.round((leg.amount || 0) * (leg.odds || 0)))}, ${leg.won ? 1 : 0}, ${sqlInt(leg.payout || 0)});`
      );
    }
  }

  for (const t of transactions) {
    lines.push(
      `INSERT INTO transactions (id, player_id, admin_id, admin_username, reference_id, user_name, user_phone, type, amount, method, status, timestamp, time_string, date_string, note) VALUES (${sqlStr(t.id)}, ${sqlStr(t.playerId || null)}, ${sqlStr(t.adminId || null)}, ${sqlStr(t.adminUsername || null)}, ${sqlStr(t.referenceId || null)}, ${sqlStr(t.userName)}, ${sqlStr(t.userPhone || '—')}, ${sqlStr(t.type)}, ${sqlInt(t.amount)}, ${sqlStr(t.method || 'Manual')}, ${sqlStr(t.status || 'pending')}, ${sqlInt(t.timestamp)}, ${sqlStr(t.timeString || '')}, ${sqlStr(t.dateString || null)}, ${sqlStr(t.note || '')});`
    );
  }

  for (const l of auditLogs) {
    lines.push(
      `INSERT INTO audit_logs (id, timestamp, time_string, actor_id, actor_username, actor_role, action, target_id, target_name, details, ip) VALUES (${sqlStr(l.id)}, ${sqlInt(l.timestamp)}, ${sqlStr(l.timeString || '')}, ${sqlStr(l.actorId || '')}, ${sqlStr(l.actorUsername || '')}, ${sqlStr(l.actorRole || '')}, ${sqlStr(l.action || '')}, ${sqlStr(l.targetId || null)}, ${sqlStr(l.targetName || null)}, ${sqlStr(l.details || '')}, ${sqlStr(l.ip || null)});`
    );
  }

  lines.push(
    `UPDATE platform_settings SET round_duration_seconds = ${sqlInt(settings.roundDurationSeconds || 180)}, betting_lockout_seconds = ${sqlInt(settings.bettingLockoutSeconds || 10)}, is_round_paused = ${settings.isRoundPaused ? 1 : 0}, min_bet_riel = ${sqlInt(settings.minBetRiel || 1000)}, max_bet_riel = ${sqlInt(settings.maxBetRiel || 5000000)}, animal_odds = ${sqlReal(settings.animalOdds || 11)}, color_odds = ${sqlReal(settings.colorOdds || 2.95)}, size_parity_odds = ${sqlReal(settings.sizeParityOdds || 1.95)}, maintenance_mode = ${settings.maintenanceMode ? 1 : 0}, session_timeout_minutes = ${sqlInt(settings.sessionTimeoutMinutes || 480)} WHERE id = 1;`
  );
  lines.push(
    `UPDATE round_state SET current_round_index = ${sqlInt(data.currentRoundIndex || 284)}, current_round_time = ${sqlStr(data.currentRoundTime || '16:22')}, forced_winning_number = ${data.forcedWinningNumber != null ? sqlInt(data.forcedWinningNumber) : 'NULL'}, updated_at = ${sqlInt(Date.now())} WHERE id = 1;`
  );

  try {
    fs.writeFileSync(tmpSqlPath, lines.join('\n'), 'utf-8');
    console.log(`Importing validated backup into ${dbName} (${args.target})...`);
    runD1File(dbName, envFlag, tmpSqlPath);
  } finally {
    try {
      fs.unlinkSync(tmpSqlPath);
    } catch {
      // ignore
    }
  }

  // Reconcile counts, sums, and password-hash checksums without printing any sensitive data
  const [adminAgg] = queryD1Json(dbName, envFlag, 'SELECT COUNT(*) AS cnt FROM admins');
  const [playerAgg] = queryD1Json(dbName, envFlag, 'SELECT COUNT(*) AS cnt, COALESCE(SUM(balance), 0) AS bal_sum FROM players');
  const [betAgg] = queryD1Json(dbName, envFlag, 'SELECT COUNT(*) AS cnt, COALESCE(SUM(total_stake), 0) AS stake_sum, COALESCE(SUM(total_payout), 0) AS payout_sum FROM bet_records');
  const [txAgg] = queryD1Json(dbName, envFlag, 'SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS amt_sum FROM transactions');
  const [histAgg] = queryD1Json(dbName, envFlag, 'SELECT COUNT(*) AS cnt FROM lottery_history');
  const [audAgg] = queryD1Json(dbName, envFlag, 'SELECT COUNT(*) AS cnt FROM audit_logs');
  const [sessAgg] = queryD1Json(dbName, envFlag, 'SELECT COUNT(*) AS cnt FROM sessions');

  assert.equal(Number(adminAgg.cnt), admins.length, 'Admin count mismatch');
  assert.equal(Number(playerAgg.cnt), players.length, 'Player count mismatch');
  assert.equal(Number(playerAgg.bal_sum), expectedBalanceSum, 'Player balance sum mismatch');
  assert.equal(Number(betAgg.cnt), recentBets.length, 'Bet records count mismatch');
  assert.equal(Number(betAgg.stake_sum), expectedStakeSum, 'Bet stake sum mismatch');
  assert.equal(Number(betAgg.payout_sum), expectedPayoutSum, 'Bet payout sum mismatch');
  assert.equal(Number(txAgg.cnt), transactions.length, 'Transactions count mismatch');
  assert.equal(Number(txAgg.amt_sum), expectedTxAmountSum, 'Transaction amount sum mismatch');
  assert.equal(Number(histAgg.cnt), history.length, 'Lottery history count mismatch');
  assert.equal(Number(audAgg.cnt), auditLogs.length, 'Audit logs count mismatch');
  assert.equal(Number(sessAgg.cnt), 0, 'Active sessions must be 0 after cutover');

  // Verify exact ID + passwordHash parity via SHA-256 digest comparison
  const d1AdminRows = queryD1Json(dbName, envFlag, 'SELECT id, password_hash FROM admins ORDER BY id ASC');
  const expectedAdminDigest = sha256(
    [...admins].sort((a, b) => a.id.localeCompare(b.id)).map((a) => `${a.id}:${a.passwordHash}`).join('|')
  );
  const actualAdminDigest = sha256(d1AdminRows.map((r) => `${r.id}:${r.password_hash}`).join('|'));
  assert.equal(actualAdminDigest, expectedAdminDigest, 'Admin ID + passwordHash digest mismatch');

  const d1PlayerRows = queryD1Json(dbName, envFlag, 'SELECT id, password_hash, balance FROM players ORDER BY id ASC');
  const expectedPlayerDigest = sha256(
    [...players].sort((a, b) => a.id.localeCompare(b.id)).map((p) => `${p.id}:${p.passwordHash}:${Math.round(p.balance)}`).join('|')
  );
  const actualPlayerDigest = sha256(d1PlayerRows.map((r) => `${r.id}:${r.password_hash}:${r.balance}`).join('|'));
  assert.equal(actualPlayerDigest, expectedPlayerDigest, 'Player ID + passwordHash + balance digest mismatch');

  console.log('Reconciliation Summary:');
  console.log(`  admins:          ${adminAgg.cnt} / ${admins.length} (hash digest MATCH)`);
  console.log(`  players:         ${playerAgg.cnt} / ${players.length} (balance sum: ${playerAgg.bal_sum} Riel, hash+balance digest MATCH)`);
  console.log(`  bet_records:     ${betAgg.cnt} / ${recentBets.length} (stake sum: ${betAgg.stake_sum}, payout sum: ${betAgg.payout_sum})`);
  console.log(`  transactions:    ${txAgg.cnt} / ${transactions.length} (amount sum: ${txAgg.amt_sum} Riel)`);
  console.log(`  lottery_history: ${histAgg.cnt} / ${history.length}`);
  console.log(`  audit_logs:      ${audAgg.cnt} / ${auditLogs.length}`);
  console.log(`  sessions:        ${sessAgg.cnt} (fresh login required)`);
  console.log('🎉 MIGRATION REHEARSAL & RECONCILIATION PASSED!');
}

main();
