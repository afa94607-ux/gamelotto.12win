import type {
  AccountStatus,
  AdminRole,
  MasterRole,
  StoredMasterAccount,
  WalletLedgerEntry,
  AuditLogEntry,
  BetHistoryRecord,
  BetItem,
  ColorGroup,
  DrawResult,
  Env,
  ParityGroup,
  PlatformSettings,
  SessionRecord,
  SizeGroup,
  StoredAdminAccount,
  StoredPlayerAccount,
  TransactionRecord,
} from './types';
import { ANIMALS_DATA, checkIsCategoryWon } from './types';
import {
  CAMBODIA_TZ,
  formatNowTimestamp,
  formatPhnomPenhDate,
  formatPhnomPenhDateTime,
  formatPhnomPenhTime,
  formatShortTime,
  generateSecureToken,
  parseCookies,
} from './utils';

let seededChecked = false;

const INITIAL_HISTORY_SEED: Array<{
  roundId: string;
  roundIndex: number;
  time: string;
  number: number;
  animal: string;
  color: ColorGroup;
  size: SizeGroup;
  parity: ParityGroup;
  offsetMs: number;
}> = [
  { roundId: '2004#283', roundIndex: 283, time: '16:19', number: 1, animal: 'ជូត', color: 'red', size: 'small', parity: 'odd', offsetMs: 60000 },
  { roundId: '2004#282', roundIndex: 282, time: '16:15', number: 9, animal: 'វក', color: 'blue', size: 'big', parity: 'odd', offsetMs: 120000 },
  { roundId: '2004#281', roundIndex: 281, time: '16:12', number: 8, animal: 'មមែ', color: 'green', size: 'big', parity: 'even', offsetMs: 180000 },
  { roundId: '2004#280', roundIndex: 280, time: '16:08', number: 10, animal: 'រកា', color: 'red', size: 'big', parity: 'even', offsetMs: 240000 },
  { roundId: '2004#279', roundIndex: 279, time: '16:05', number: 11, animal: 'ច', color: 'green', size: 'big', parity: 'odd', offsetMs: 300000 },
  { roundId: '2004#278', roundIndex: 278, time: '16:01', number: 12, animal: 'កុរ', color: 'blue', size: 'big', parity: 'even', offsetMs: 360000 },
  { roundId: '2004#277', roundIndex: 277, time: '15:58', number: 9, animal: 'វក', color: 'blue', size: 'big', parity: 'odd', offsetMs: 420000 },
  { roundId: '2004#276', roundIndex: 276, time: '15:54', number: 10, animal: 'រកា', color: 'red', size: 'big', parity: 'even', offsetMs: 480000 },
  { roundId: '2004#275', roundIndex: 275, time: '15:50', number: 8, animal: 'មមែ', color: 'green', size: 'big', parity: 'even', offsetMs: 540000 },
  { roundId: '2004#274', roundIndex: 274, time: '15:47', number: 6, animal: 'ម្សាញ់', color: 'blue', size: 'small', parity: 'even', offsetMs: 600000 },
  { roundId: '2004#273', roundIndex: 273, time: '15:43', number: 2, animal: 'ឆ្លូវ', color: 'green', size: 'small', parity: 'even', offsetMs: 660000 },
  { roundId: '2004#272', roundIndex: 272, time: '15:40', number: 12, animal: 'កុរ', color: 'blue', size: 'big', parity: 'even', offsetMs: 720000 },
  { roundId: '2004#271', roundIndex: 271, time: '15:36', number: 6, animal: 'ម្សាញ់', color: 'blue', size: 'small', parity: 'even', offsetMs: 780000 },
  { roundId: '2004#270', roundIndex: 270, time: '15:32', number: 8, animal: 'មមែ', color: 'green', size: 'big', parity: 'even', offsetMs: 840000 },
  { roundId: '2004#269', roundIndex: 269, time: '15:28', number: 11, animal: 'ច', color: 'green', size: 'big', parity: 'odd', offsetMs: 900000 },
  { roundId: '2004#268', roundIndex: 268, time: '15:25', number: 6, animal: 'ម្សាញ់', color: 'blue', size: 'small', parity: 'even', offsetMs: 960000 },
  { roundId: '2004#267', roundIndex: 267, time: '15:21', number: 7, animal: 'មមី', color: 'red', size: 'big', parity: 'odd', offsetMs: 1020000 },
  { roundId: '2004#266', roundIndex: 266, time: '15:18', number: 5, animal: 'រោង', color: 'green', size: 'small', parity: 'odd', offsetMs: 1080000 },
  { roundId: '2004#265', roundIndex: 265, time: '15:14', number: 5, animal: 'រោង', color: 'green', size: 'small', parity: 'odd', offsetMs: 1140000 },
  { roundId: '2004#264', roundIndex: 264, time: '15:10', number: 1, animal: 'ជូត', color: 'red', size: 'small', parity: 'odd', offsetMs: 1200000 },
  { roundId: '2004#263', roundIndex: 263, time: '15:06', number: 6, animal: 'ម្សាញ់', color: 'blue', size: 'small', parity: 'even', offsetMs: 1260000 },
  { roundId: '2004#262', roundIndex: 262, time: '15:02', number: 10, animal: 'រកា', color: 'red', size: 'big', parity: 'even', offsetMs: 1320000 },
  { roundId: '2004#261', roundIndex: 261, time: '14:58', number: 7, animal: 'មមី', color: 'red', size: 'big', parity: 'odd', offsetMs: 1380000 },
  { roundId: '2004#260', roundIndex: 260, time: '14:54', number: 1, animal: 'ជូត', color: 'red', size: 'small', parity: 'odd', offsetMs: 1440000 },
  { roundId: '2004#259', roundIndex: 259, time: '14:50', number: 12, animal: 'កុរ', color: 'blue', size: 'big', parity: 'even', offsetMs: 1500000 },
  { roundId: '2004#258', roundIndex: 258, time: '14:46', number: 2, animal: 'ឆ្លូវ', color: 'green', size: 'small', parity: 'even', offsetMs: 1560000 },
  { roundId: '2004#257', roundIndex: 257, time: '14:42', number: 12, animal: 'កុរ', color: 'blue', size: 'big', parity: 'even', offsetMs: 1620000 },
];

export async function ensureSeeded(db: D1Database, _env: Env): Promise<void> {
  if (seededChecked) return;

  // Fast 1-row check so cold isolates do not scan lottery_history
  const existingSettings = await db
    .prepare('SELECT id FROM platform_settings WHERE id = 1 LIMIT 1')
    .first<{ id: number }>();
  if (existingSettings) {
    seededChecked = true;
    return;
  }

  const now = Date.now();
  const stmts: D1PreparedStatement[] = [
    db.prepare(
      `INSERT OR IGNORE INTO platform_settings (id, round_duration_seconds, betting_lockout_seconds, is_round_paused, min_bet_riel, max_bet_riel, animal_odds, color_odds, size_parity_odds, maintenance_mode, session_timeout_minutes)
       VALUES (1, 180, 10, 0, 1000, 5000000, 11, 2.95, 1.95, 0, 480)`
    ),
    db
      .prepare(
        `INSERT OR IGNORE INTO round_state (id, current_round_index, current_round_time, forced_winning_number, updated_at)
         VALUES (1, 284, '16:22', NULL, ?)`
      )
      .bind(now),
  ];

  const historyCountRow = await db.prepare('SELECT round_id FROM lottery_history LIMIT 1').first();
  if (!historyCountRow) {
    for (const h of INITIAL_HISTORY_SEED) {
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO lottery_history (round_id, round_index, time, number, animal, color, size, parity, timestamp)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(h.roundId, h.roundIndex, h.time, h.number, h.animal, h.color, h.size, h.parity, now - h.offsetMs)
      );
    }
  }

  await db.batch(stmts);
  seededChecked = true;
}

export function resetSeededCacheForTest() {
  seededChecked = false;
}

export function mapPlayerRow(row: Record<string, unknown>): StoredPlayerAccount {
  return {
    id: String(row.id),
    username: String(row.username),
    nickname: row.nickname ? String(row.nickname) : '',
    displayName: String(row.display_name),
    phone: String(row.phone || '—'),
    passwordHash: String(row.password_hash),
    status: (row.status as AccountStatus) === 'disabled' ? 'disabled' : 'active',
    balance: Math.round(Number(row.balance || 0)),
    betsCount7d: Number(row.bets_count_7d || 0),
    createdAt: String(row.created_at),
    lastLogin: row.last_login ? String(row.last_login) : null,
    sessionVersion: Number(row.session_version || 1),
    mustChangePassword: Boolean(row.must_change_password),
    parentMasterId: row.parent_master_id ? String(row.parent_master_id) : null,
    parentMasterRole:
      row.parent_master_role === 'MASTER_1' || row.parent_master_role === 'MASTER_2'
        ? (row.parent_master_role as MasterRole)
        : null,
    createdById: row.created_by_id ? String(row.created_by_id) : null,
    createdByRole: row.created_by_role ? String(row.created_by_role) : null,
    createdByUsername: row.created_by_username ? String(row.created_by_username) : null,
  };
}

export function mapMasterRow(row: Record<string, unknown>): StoredMasterAccount {
  const uname = String(row.username);
  const role: MasterRole = row.role === 'MASTER_1' ? 'MASTER_1' : 'MASTER_2';
  const defaultPrefix = role === 'MASTER_1' ? uname.toLowerCase() : uname;
  return {
    id: String(row.id),
    username: uname,
    nickname: row.nickname ? String(row.nickname) : '',
    usernamePrefix: row.username_prefix ? String(row.username_prefix) : defaultPrefix,
    displayName: String(row.display_name),
    role,
    parentMasterId: row.parent_master_id ? String(row.parent_master_id) : null,
    createdById: String(row.created_by_id || 'ADMIN'),
    createdByUsername: String(row.created_by_username || 'Admin'),
    passwordHash: String(row.password_hash),
    status: (row.status as AccountStatus) === 'disabled' ? 'disabled' : 'active',
    balance: Math.round(Number(row.balance || 0)),
    mustChangePassword: Boolean(row.must_change_password),
    canCreateMaster2: row.can_create_master2 === undefined || row.can_create_master2 === null ? true : Boolean(row.can_create_master2),
    createdAt: String(row.created_at),
    lastLogin: row.last_login ? String(row.last_login) : null,
    sessionVersion: Number(row.session_version || 1),
  };
}

function mapAdminRow(row: Record<string, unknown>): StoredAdminAccount {
  let permissions: string[] = [];
  try {
    permissions = JSON.parse(String(row.permissions_json || '[]'));
  } catch {
    permissions = [];
  }
  return {
    id: String(row.id),
    username: String(row.username),
    nickname: row.nickname ? String(row.nickname) : '',
    displayName: String(row.display_name),
    role: row.role as AdminRole,
    permissions,
    passwordHash: String(row.password_hash),
    status: (row.status as AccountStatus) === 'disabled' ? 'disabled' : 'active',
    createdAt: String(row.created_at),
    lastLogin: row.last_login ? String(row.last_login) : null,
    sessionVersion: Number(row.session_version || 1),
  };
}

function mapBetRow(row: Record<string, unknown>): BetHistoryRecord {
  let bets: BetItem[] = [];
  try {
    bets = JSON.parse(String(row.bets_json || '[]'));
  } catch {
    bets = [];
  }
  return {
    id: String(row.id),
    playerId: row.player_id ? String(row.player_id) : undefined,
    username: row.username ? String(row.username) : undefined,
    roundId: String(row.round_id),
    time: String(row.time),
    bets,
    totalStake: Math.round(Number(row.total_stake || 0)),
    totalPotentialPayout: Math.round(Number(row.total_potential_payout || 0)),
    totalPayout: Math.round(Number(row.total_payout || 0)),
    netProfit: Math.round(Number(row.net_profit || 0)),
    status: row.status as BetHistoryRecord['status'],
    placedTimestamp: row.placed_timestamp != null ? Number(row.placed_timestamp) : undefined,
    acceptedOdds: row.accepted_odds != null ? Number(row.accepted_odds) : undefined,
    resultNumber: row.result_number != null ? Number(row.result_number) : undefined,
    settledAt: row.settled_at ? String(row.settled_at) : undefined,
    settledTimestamp: row.settled_timestamp != null ? Number(row.settled_timestamp) : undefined,
    voidReason: row.void_reason ? String(row.void_reason) : undefined,
  };
}

function mapTransactionRow(row: Record<string, unknown>): TransactionRecord {
  return {
    id: String(row.id),
    playerId: row.player_id ? String(row.player_id) : undefined,
    adminId: row.admin_id ? String(row.admin_id) : undefined,
    adminUsername: row.admin_username ? String(row.admin_username) : undefined,
    referenceId: row.reference_id ? String(row.reference_id) : undefined,
    userName: String(row.user_name),
    userPhone: String(row.user_phone || '—'),
    type: row.type as TransactionRecord['type'],
    amount: Math.round(Number(row.amount || 0)),
    method: row.method as TransactionRecord['method'],
    status: row.status as TransactionRecord['status'],
    timestamp: Number(row.timestamp),
    timeString: String(row.time_string),
    dateString: row.date_string ? String(row.date_string) : undefined,
    note: row.note ? String(row.note) : undefined,
  };
}

export async function getPlatformSettings(db: D1Database): Promise<PlatformSettings> {
  const row = await db.prepare('SELECT * FROM platform_settings WHERE id = 1').first<Record<string, unknown>>();
  if (!row) {
    return {
      roundDurationSeconds: 180,
      bettingLockoutSeconds: 10,
      isRoundPaused: false,
      minBetRiel: 1000,
      maxBetRiel: 5000000,
      animalOdds: 11,
      colorOdds: 2.95,
      sizeParityOdds: 1.95,
      maintenanceMode: false,
      sessionTimeoutMinutes: 480,
    };
  }
  return {
    roundDurationSeconds: Number(row.round_duration_seconds || 180),
    bettingLockoutSeconds: Number(row.betting_lockout_seconds || 10),
    isRoundPaused: Boolean(row.is_round_paused),
    minBetRiel: Number(row.min_bet_riel || 1000),
    maxBetRiel: Number(row.max_bet_riel || 5000000),
    animalOdds: Number(row.animal_odds || 11),
    colorOdds: Number(row.color_odds || 2.95),
    sizeParityOdds: Number(row.size_parity_odds || 1.95),
    maintenanceMode: Boolean(row.maintenance_mode),
    sessionTimeoutMinutes: Number(row.session_timeout_minutes || 480),
  };
}

export async function getLotteryHistory(db: D1Database, limit = 200): Promise<DrawResult[]> {
  const res = await db
    .prepare('SELECT * FROM lottery_history ORDER BY round_index DESC, timestamp DESC LIMIT ?')
    .bind(limit)
    .all<Record<string, unknown>>();
  return (res.results || []).map((r) => ({
    roundId: String(r.round_id),
    roundIndex: Number(r.round_index),
    time: String(r.time),
    number: Number(r.number),
    animal: String(r.animal),
    color: r.color as ColorGroup,
    size: r.size as SizeGroup,
    parity: r.parity as ParityGroup,
    timestamp: Number(r.timestamp),
  }));
}

export async function getAllPlayers(db: D1Database): Promise<StoredPlayerAccount[]> {
  const res = await db.prepare('SELECT * FROM players ORDER BY created_at DESC').all<Record<string, unknown>>();
  return (res.results || []).map(mapPlayerRow);
}

export async function getPlayerBalancesMap(db: D1Database): Promise<Record<string, number>> {
  const res = await db.prepare('SELECT id, balance FROM players').all<{ id: string; balance: number }>();
  const map: Record<string, number> = {};
  for (const r of res.results || []) {
    map[r.id] = Math.round(Number(r.balance || 0));
  }
  return map;
}

export async function sanitizePlayer(db: D1Database, p: StoredPlayerAccount) {
  const now = Date.now();
  const [betsCountRow, sessCountRow] = await Promise.all([
    db
      .prepare('SELECT COUNT(*) AS cnt FROM bet_records WHERE player_id = ? OR LOWER(username) = LOWER(?)')
      .bind(p.id, p.username)
      .first<{ cnt: number }>(),
    db
      .prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE account_id = ? AND expires_at > ?')
      .bind(p.id, now)
      .first<{ cnt: number }>(),
  ]);
  const recordedBetsCount = Number(betsCountRow?.cnt || 0);
  return {
    id: p.id,
    username: p.username,
    nickname: p.nickname || '',
    displayName: p.displayName,
    phone: p.phone,
    status: p.status,
    balance: p.balance,
    betsCount7d: Math.max(p.betsCount7d || 0, recordedBetsCount),
    createdAt: p.createdAt,
    lastLogin: p.lastLogin,
    activeSessionsCount: Number(sessCountRow?.cnt || 0),
    parentMasterId: p.parentMasterId,
    parentMasterRole: p.parentMasterRole,
    createdById: p.createdById,
    createdByRole: p.createdByRole,
    createdByUsername: p.createdByUsername,
  };
}

export function sanitizeMaster(m: StoredMasterAccount) {
  return {
    id: m.id,
    username: m.username,
    nickname: m.nickname || '',
    usernamePrefix: m.usernamePrefix,
    displayName: m.displayName,
    role: m.role,
    parentMasterId: m.parentMasterId,
    createdById: m.createdById,
    createdByUsername: m.createdByUsername,
    status: m.status,
    balance: m.balance,
    mustChangePassword: m.mustChangePassword,
    canCreateMaster2: m.canCreateMaster2,
    createdAt: m.createdAt,
    lastLogin: m.lastLogin,
  };
}

export async function getWalletLedger(db: D1Database, accountId?: string, limit = 100): Promise<WalletLedgerEntry[]> {
  try {
    const res = accountId
      ? await db
          .prepare(
            'SELECT * FROM wallet_ledger WHERE source_id = ? OR target_id = ? OR operator_id = ? ORDER BY timestamp DESC LIMIT ?'
          )
          .bind(accountId, accountId, accountId, limit)
          .all<Record<string, unknown>>()
      : await db
          .prepare('SELECT * FROM wallet_ledger ORDER BY timestamp DESC LIMIT ?')
          .bind(limit)
          .all<Record<string, unknown>>();

    return (res.results || []).map((r) => ({
      id: String(r.id),
      referenceId: String(r.reference_id),
      transferKind: String(r.transfer_kind) as WalletLedgerEntry['transferKind'],
      operatorId: String(r.operator_id),
      operatorUsername: String(r.operator_username),
      operatorRole: String(r.operator_role),
      sourceType: String(r.source_type) as WalletLedgerEntry['sourceType'],
      sourceId: String(r.source_id),
      sourceUsername: String(r.source_username),
      targetType: String(r.target_type) as WalletLedgerEntry['targetType'],
      targetId: String(r.target_id),
      targetUsername: String(r.target_username),
      amount: Math.round(Number(r.amount || 0)),
      sourceBalanceBefore: r.source_balance_before != null ? Math.round(Number(r.source_balance_before)) : null,
      sourceBalanceAfter: r.source_balance_after != null ? Math.round(Number(r.source_balance_after)) : null,
      targetBalanceBefore: r.target_balance_before != null ? Math.round(Number(r.target_balance_before)) : null,
      targetBalanceAfter: r.target_balance_after != null ? Math.round(Number(r.target_balance_after)) : null,
      note: String(r.note || ''),
      status: String(r.status || 'completed'),
      timestamp: Number(r.timestamp),
      dateString: String(r.date_string),
    }));
  } catch {
    return [];
  }
}

export async function getAllMasters(db: D1Database): Promise<StoredMasterAccount[]> {
  try {
    const res = await db.prepare('SELECT * FROM masters ORDER BY created_at DESC').all<Record<string, unknown>>();
    return (res.results || []).map(mapMasterRow);
  } catch {
    return [];
  }
}

export async function getNextMasterId(db: D1Database, role: MasterRole): Promise<string> {
  const prefix = role === 'MASTER_1' ? 'M1-' : 'M2-';
  const rows = await db
    .prepare('SELECT id FROM masters WHERE role = ?')
    .bind(role)
    .all<{ id: string }>();
  let maxNum = 0;
  for (const r of rows.results || []) {
    const m = String(r.id).match(/(\d+)$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `${prefix}${String(maxNum + 1).padStart(3, '0')}`;
}

export function sanitizeAdmin(a: StoredAdminAccount) {
  return {
    id: a.id,
    username: a.username,
    displayName: a.displayName,
    role: a.role,
    permissions: a.permissions,
    status: a.status,
    createdAt: a.createdAt,
    lastLogin: a.lastLogin,
  };
}

export function hasAdminPermission(admin: StoredAdminAccount, permission: string): boolean {
  if (!admin) return false;
  if (admin.role === 'super_admin' || admin.permissions.includes('all')) return true;
  return admin.permissions.includes(permission);
}

export async function checkRateLimit(
  db: D1Database,
  key: string,
  maxAttempts = 20,
  windowMs = 5 * 60 * 1000
): Promise<boolean> {
  const now = Date.now();
  const entry = await db
    .prepare('SELECT count, reset_at FROM rate_limits WHERE key = ?')
    .bind(key)
    .first<{ count: number; reset_at: number }>();

  if (!entry || now > entry.reset_at) {
    await db
      .prepare(
        'INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, reset_at = excluded.reset_at'
      )
      .bind(key, now + windowMs)
      .run();
    return true;
  }
  if (entry.count >= maxAttempts) {
    return false;
  }
  await db.prepare('UPDATE rate_limits SET count = count + 1 WHERE key = ?').bind(key).run();
  return true;
}

export async function clearRateLimit(db: D1Database, key: string): Promise<void> {
  await db.prepare('DELETE FROM rate_limits WHERE key = ?').bind(key).run();
}

export async function validatePlayerToken(db: D1Database, token?: string | null): Promise<StoredPlayerAccount | null> {
  if (!token) return null;
  const sessRow = await db.prepare('SELECT * FROM sessions WHERE token = ?').bind(token).first<Record<string, unknown>>();
  if (!sessRow) return null;
  if (String(sessRow.role) !== 'player' || Date.now() > Number(sessRow.expires_at)) {
    if (Date.now() > Number(sessRow.expires_at)) {
      await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    }
    return null;
  }
  const playerRow = await db
    .prepare('SELECT * FROM players WHERE id = ?')
    .bind(String(sessRow.account_id))
    .first<Record<string, unknown>>();
  if (!playerRow) return null;
  const player = mapPlayerRow(playerRow);
  if (player.status !== 'active' || player.sessionVersion !== Number(sessRow.session_version)) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  return player;
}

export async function validateAdminToken(db: D1Database, token?: string | null): Promise<StoredAdminAccount | null> {
  if (!token) return null;
  const sessRow = await db.prepare('SELECT * FROM sessions WHERE token = ?').bind(token).first<Record<string, unknown>>();
  if (!sessRow) return null;
  if (String(sessRow.role) === 'player' || Date.now() > Number(sessRow.expires_at)) {
    if (Date.now() > Number(sessRow.expires_at)) {
      await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    }
    return null;
  }
  const adminRow = await db
    .prepare('SELECT * FROM admins WHERE id = ?')
    .bind(String(sessRow.account_id))
    .first<Record<string, unknown>>();
  if (!adminRow) return null;
  const admin = mapAdminRow(adminRow);
  if (admin.status !== 'active' || admin.sessionVersion !== Number(sessRow.session_version)) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  return admin;
}

export async function extractPlayerSession(
  req: Request,
  db: D1Database
): Promise<{ session: SessionRecord; player: StoredPlayerAccount } | null> {
  const cookies = parseCookies(req.headers.get('cookie'));
  const authHeader = req.headers.get('authorization') || '';
  const headerToken =
    req.headers.get('x-player-token') ||
    (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '');
  const token = headerToken || cookies['l12kh_player_sid'];
  if (!token) return null;

  const sessRow = await db.prepare('SELECT * FROM sessions WHERE token = ?').bind(token).first<Record<string, unknown>>();
  if (!sessRow) return null;
  if (Date.now() > Number(sessRow.expires_at)) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  if (String(sessRow.role) !== 'player') return null;

  const playerRow = await db
    .prepare('SELECT * FROM players WHERE id = ?')
    .bind(String(sessRow.account_id))
    .first<Record<string, unknown>>();
  if (!playerRow) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  const player = mapPlayerRow(playerRow);
  if (player.status !== 'active' || player.sessionVersion !== Number(sessRow.session_version)) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }

  return {
    session: {
      token: String(sessRow.token),
      csrfToken: String(sessRow.csrf_token),
      accountId: String(sessRow.account_id),
      username: String(sessRow.username),
      role: 'player',
      sessionVersion: Number(sessRow.session_version),
      createdAt: Number(sessRow.created_at),
      expiresAt: Number(sessRow.expires_at),
      ip: String(sessRow.ip),
      userAgent: String(sessRow.user_agent),
    },
    player,
  };
}

export async function extractAdminSession(
  req: Request,
  db: D1Database
): Promise<{ session: SessionRecord; admin: StoredAdminAccount } | null> {
  const cookies = parseCookies(req.headers.get('cookie'));
  const authHeader = req.headers.get('authorization') || '';
  const headerToken =
    req.headers.get('x-admin-token') ||
    (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '');
  const token = headerToken || cookies['l12kh_admin_sid'];
  if (!token) return null;

  const sessRow = await db.prepare('SELECT * FROM sessions WHERE token = ?').bind(token).first<Record<string, unknown>>();
  if (!sessRow) return null;
  if (Date.now() > Number(sessRow.expires_at)) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  const sessRole = String(sessRow.role);
  if (sessRole === 'player' || sessRole === 'MASTER_1' || sessRole === 'MASTER_2') return null;

  const adminRow = await db
    .prepare('SELECT * FROM admins WHERE id = ?')
    .bind(String(sessRow.account_id))
    .first<Record<string, unknown>>();
  if (!adminRow) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  const admin = mapAdminRow(adminRow);
  if (admin.status !== 'active' || admin.sessionVersion !== Number(sessRow.session_version)) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }

  return {
    session: {
      token: String(sessRow.token),
      csrfToken: String(sessRow.csrf_token),
      accountId: String(sessRow.account_id),
      username: String(sessRow.username),
      role: sessRow.role as AdminRole,
      sessionVersion: Number(sessRow.session_version),
      createdAt: Number(sessRow.created_at),
      expiresAt: Number(sessRow.expires_at),
      ip: String(sessRow.ip),
      userAgent: String(sessRow.user_agent),
    },
    admin,
  };
}

export async function extractMasterSession(
  req: Request,
  db: D1Database
): Promise<{ session: SessionRecord; master: StoredMasterAccount } | null> {
  const cookies = parseCookies(req.headers.get('cookie'));
  const authHeader = req.headers.get('authorization') || '';
  const headerToken =
    req.headers.get('x-master-token') ||
    (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '');
  const token = headerToken || cookies['l12kh_master_sid'];
  if (!token) return null;

  const sessRow = await db.prepare('SELECT * FROM sessions WHERE token = ?').bind(token).first<Record<string, unknown>>();
  if (!sessRow) return null;
  if (Date.now() > Number(sessRow.expires_at)) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  const sessRole = String(sessRow.role);
  if (sessRole !== 'MASTER_1' && sessRole !== 'MASTER_2') return null;

  const masterRow = await db
    .prepare('SELECT * FROM masters WHERE id = ?')
    .bind(String(sessRow.account_id))
    .first<Record<string, unknown>>();
  if (!masterRow) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  const master = mapMasterRow(masterRow);
  if (master.status !== 'active' || master.sessionVersion !== Number(sessRow.session_version)) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }

  return {
    session: {
      token: String(sessRow.token),
      csrfToken: String(sessRow.csrf_token),
      accountId: String(sessRow.account_id),
      username: String(sessRow.username),
      role: sessRole as MasterRole,
      sessionVersion: Number(sessRow.session_version),
      createdAt: Number(sessRow.created_at),
      expiresAt: Number(sessRow.expires_at),
      ip: String(sessRow.ip),
      userAgent: String(sessRow.user_agent),
    },
    master,
  };
}

export async function addAuditLog(
  db: D1Database,
  entry: Omit<AuditLogEntry, 'id' | 'timestamp' | 'timeString'>
): Promise<AuditLogEntry> {
  const now = Date.now();
  const newEntry: AuditLogEntry = {
    ...entry,
    id: `aud-${now}-${generateSecureToken(3)}`,
    timestamp: now,
    timeString: formatNowTimestamp(now),
  };
  await db
    .prepare(
      `INSERT INTO audit_logs (id, timestamp, time_string, actor_id, actor_username, actor_role, action, target_id, target_name, details, ip)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      newEntry.id,
      newEntry.timestamp,
      newEntry.timeString,
      newEntry.actorId,
      newEntry.actorUsername,
      newEntry.actorRole,
      newEntry.action,
      newEntry.targetId || null,
      newEntry.targetName || null,
      newEntry.details,
      newEntry.ip || null
    )
    .run();
  return newEntry;
}

export async function getPlayerBets(db: D1Database, player: StoredPlayerAccount): Promise<BetHistoryRecord[]> {
  const res = await db
    .prepare(
      `SELECT * FROM bet_records
       WHERE player_id = ? OR (player_id IS NULL AND LOWER(username) = LOWER(?))
       ORDER BY placed_timestamp DESC`
    )
    .bind(player.id, player.username)
    .all<Record<string, unknown>>();
  return (res.results || []).map(mapBetRow);
}

export async function getAllBets(db: D1Database): Promise<BetHistoryRecord[]> {
  const res = await db
    .prepare('SELECT * FROM bet_records ORDER BY placed_timestamp DESC')
    .all<Record<string, unknown>>();
  return (res.results || []).map(mapBetRow);
}

export async function getPlayerTransactions(db: D1Database, player: StoredPlayerAccount): Promise<TransactionRecord[]> {
  const res = await db
    .prepare(
      `SELECT * FROM transactions
       WHERE player_id = ? OR (player_id IS NULL AND LOWER(user_name) = LOWER(?))
       ORDER BY timestamp DESC`
    )
    .bind(player.id, player.username)
    .all<Record<string, unknown>>();
  return (res.results || []).map(mapTransactionRow);
}

export async function getAllTransactions(db: D1Database): Promise<TransactionRecord[]> {
  const res = await db
    .prepare('SELECT * FROM transactions ORDER BY timestamp DESC')
    .all<Record<string, unknown>>();
  return (res.results || []).map(mapTransactionRow);
}

export async function getNextPlayerId(db: D1Database): Promise<string> {
  const res = await db.prepare('SELECT id FROM players').all<{ id: string }>();
  let maxNum = 2456;
  for (const r of res.results || []) {
    const m = r.id.match(/^P0*(\d+)$/i);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `P${String(maxNum + 1).padStart(7, '0')}`;
}

export async function settleRoundBetsInDb(db: D1Database, outcome: DrawResult): Promise<boolean> {
  const settledTimestamp = Date.now();
  const settledAt = formatPhnomPenhDateTime(settledTimestamp);

  // Atomic idempotency guard: if this round_id already exists in settled_rounds, do NOT settle again
  const lockRes = await db
    .prepare(
      `INSERT OR IGNORE INTO settled_rounds (round_id, result_number, settled_at, settled_timestamp)
       VALUES (?, ?, ?, ?)`
    )
    .bind(outcome.roundId, outcome.number, settledAt, settledTimestamp)
    .run();

  if (!lockRes.meta?.changes || lockRes.meta.changes === 0) {
    return false;
  }

  const pendingRows = await db
    .prepare("SELECT * FROM bet_records WHERE round_id = ? AND status = 'pending'")
    .bind(outcome.roundId)
    .all<Record<string, unknown>>();

  const pendingBets = (pendingRows.results || []).map(mapBetRow);
  if (pendingBets.length === 0) {
    return true;
  }

  const batchStmts: D1PreparedStatement[] = [];
  const playerCredits = new Map<string, number>();

  for (const rec of pendingBets) {
    let recordWonPayout = 0;
    const updatedBets = rec.bets.map((b) => {
      const won = checkIsCategoryWon(b.type, outcome.number);
      const payout = won ? Math.round(b.amount * b.odds) : 0;
      if (won) recordWonPayout += payout;
      return { ...b, won, payout };
    });

    const isWon = recordWonPayout > 0;
    const netProfit = isWon ? recordWonPayout - rec.totalStake : -rec.totalStake;
    const nextStatus = isWon ? 'won' : 'lost';

    batchStmts.push(
      db
        .prepare(
          `UPDATE bet_records
           SET bets_json = ?, total_payout = ?, net_profit = ?, result_number = ?, settled_at = ?, settled_timestamp = ?, status = ?
           WHERE id = ? AND status = 'pending'`
        )
        .bind(
          JSON.stringify(updatedBets),
          recordWonPayout,
          netProfit,
          outcome.number,
          settledAt,
          settledTimestamp,
          nextStatus,
          rec.id
        )
    );

    if (isWon && rec.playerId) {
      playerCredits.set(rec.playerId, (playerCredits.get(rec.playerId) || 0) + recordWonPayout);
    }
  }

  for (const [playerId, credit] of playerCredits.entries()) {
    batchStmts.push(
      db.prepare('UPDATE players SET balance = balance + ? WHERE id = ?').bind(credit, playerId)
    );
  }

  if (batchStmts.length > 0) {
    await db.batch(batchStmts);
  }

  return true;
}

export function filterBetsByScope(
  bets: BetHistoryRecord[],
  currentRoundIndex: number,
  opts: { playerId?: string; username?: string; roundId?: string; period?: string }
): BetHistoryRecord[] {
  const { playerId, username, roundId, period } = opts;
  const now = Date.now();
  const currentRoundId = `2004#${currentRoundIndex}`;
  const todayDate = formatPhnomPenhDate(now);
  const sevenDaysMs = now - 7 * 24 * 60 * 60 * 1000;

  return bets.filter((rec) => {
    if (playerId && rec.playerId !== playerId) return false;
    if (username && rec.username?.toLowerCase() !== username.toLowerCase()) return false;
    if (roundId && roundId !== 'all') {
      const targetRound = roundId === 'current' ? currentRoundId : roundId;
      if (rec.roundId !== targetRound) return false;
    }
    if (period && period !== 'all') {
      const ts = rec.placedTimestamp || rec.settledTimestamp || now;
      if (period === 'today' && formatPhnomPenhDate(ts) !== todayDate) return false;
      if (period === '7d' && ts < sevenDaysMs) return false;
    }
    return true;
  });
}

export function computeExposureForBets(filteredBets: BetHistoryRecord[]) {
  const activeAccepted = filteredBets.filter((b) => b.status !== 'refunded' && b.status !== 'voided');
  const unsettledBets = activeAccepted.filter((b) => b.status === 'pending');
  const settledBets = activeAccepted.filter((b) => b.status === 'won' || b.status === 'lost');
  const refundedBets = filteredBets.filter((b) => b.status === 'refunded' || b.status === 'voided');

  const totalWager = activeAccepted.reduce((sum, b) => sum + (b.totalStake || 0), 0);
  const unsettledStake = unsettledBets.reduce((sum, b) => sum + (b.totalStake || 0), 0);
  const settledStakes = settledBets.reduce((sum, b) => sum + (b.totalStake || 0), 0);
  const settledPayouts = settledBets.reduce((sum, b) => sum + (b.totalPayout || 0), 0);
  const netPL = settledStakes - settledPayouts;

  const betsByRound = new Map<string, BetHistoryRecord[]>();
  for (const b of unsettledBets) {
    const arr = betsByRound.get(b.roundId) || [];
    arr.push(b);
    betsByRound.set(b.roundId, arr);
  }

  let maximumExposure = 0;
  let maxGrossPayout = 0;
  const roundBreakdown: {
    roundId: string;
    unsettledStake: number;
    maxNetExposure: number;
    maxGrossPayout: number;
    worstCaseNumber: number;
  }[] = [];

  for (const [roundId, roundBets] of betsByRound.entries()) {
    const roundStake = roundBets.reduce((s, b) => s + (b.totalStake || 0), 0);
    let roundMaxNet = 0;
    let roundMaxGross = 0;
    let worstNum = 1;

    for (let num = 1; num <= 12; num++) {
      let payoutForNum = 0;
      for (const rec of roundBets) {
        for (const leg of rec.bets || []) {
          if (checkIsCategoryWon(leg.type, num)) {
            payoutForNum += Math.round((leg.amount || 0) * (leg.odds || 0));
          }
        }
      }
      const netExposureForNum = Math.max(0, payoutForNum - roundStake);
      if (payoutForNum > roundMaxGross) roundMaxGross = payoutForNum;
      if (netExposureForNum > roundMaxNet) {
        roundMaxNet = netExposureForNum;
        worstNum = num;
      }
    }

    maximumExposure += roundMaxNet;
    maxGrossPayout += roundMaxGross;
    roundBreakdown.push({
      roundId,
      unsettledStake: roundStake,
      maxNetExposure: roundMaxNet,
      maxGrossPayout: roundMaxGross,
      worstCaseNumber: worstNum,
    });
  }

  return {
    totalWager,
    maximumExposure,
    maxGrossPayout,
    netPL,
    unsettledStake,
    settledStakes,
    settledPayouts,
    totalBetsCount: activeAccepted.length,
    unsettledCount: unsettledBets.length,
    settledCount: settledBets.length,
    refundedCount: refundedBets.length,
    roundBreakdown,
  };
}

export function computeOwnerLottery12Report(params: {
  history: DrawResult[];
  allBets: BetHistoryRecord[];
  players: StoredPlayerAccount[];
  currentRoundIndex: number;
  period?: string;
  roundId?: string;
  player?: StoredPlayerAccount | null;
}) {
  const nowMs = Date.now();
  const serverDate = formatPhnomPenhDate(nowMs);
  const serverDateTime = formatPhnomPenhDateTime(nowMs);
  const period = params.period || 'all';
  const roundFilter = params.roundId || 'all';

  const historyByRound = new Map<string, DrawResult>();
  for (const h of params.history) {
    if (!historyByRound.has(h.roundId)) {
      historyByRound.set(h.roundId, h);
    }
  }

  const resolveBetTimestamp = (rec: BetHistoryRecord, draw?: DrawResult): number => {
    return rec.settledTimestamp || draw?.timestamp || rec.placedTimestamp || nowMs;
  };

  const sourceBets = params.player
    ? params.allBets.filter(
        (b) =>
          b.playerId === params.player!.id ||
          (!b.playerId && b.username?.toLowerCase() === params.player!.username.toLowerCase())
      )
    : params.allBets;

  const scopedBets = sourceBets.filter((rec) => {
    if (roundFilter !== 'all') {
      const target = roundFilter === 'current' ? `2004#${params.currentRoundIndex}` : roundFilter;
      if (rec.roundId !== target) return false;
    }
    if (period !== 'all') {
      const draw = historyByRound.get(rec.roundId);
      const ts = resolveBetTimestamp(rec, draw);
      if (period === 'today' && formatPhnomPenhDate(ts) !== serverDate) return false;
      if (period === '7d' && ts < nowMs - 7 * 24 * 60 * 60 * 1000) return false;
    }
    return true;
  });

  let totalAcceptedWagers = 0;
  let totalValidBets = 0;
  let totalValidStakes = 0;
  let totalPayouts = 0;
  let totalOwnerProfit = 0;
  let totalOwnerLoss = 0;
  let totalRefundsVoided = 0;
  let pendingStakes = 0;
  let wonCount = 0;
  let lostCount = 0;
  let pendingCount = 0;
  let refundedCount = 0;

  type RoundAccum = {
    roundId: string;
    resultNumber?: number;
    animal?: string;
    color?: ColorGroup;
    size?: SizeGroup;
    parity?: ParityGroup;
    timestamp: number;
    date: string;
    time: string;
    dateTime: string;
    betsCount: number;
    validBetsCount: number;
    acceptedWagers: number;
    settledStakes: number;
    actualPayouts: number;
    refunds: number;
    refundedCount: number;
    pendingStakes: number;
    ownerProfit: number;
    ownerLoss: number;
    netPlatformWinLoss: number;
  };

  const roundMap = new Map<string, RoundAccum>();
  const dailyMap = new Map<
    string,
    {
      date: string;
      settledRounds: Set<string>;
      totalValidBets: number;
      totalValidStakes: number;
      totalPayouts: number;
      refundedStakes: number;
      ownerProfit: number;
      ownerLoss: number;
      netProfitLoss: number;
    }
  >();
  const playerMap = new Map<
    string,
    {
      playerId: string;
      username: string;
      betsCount: number;
      validBetsCount: number;
      acceptedWagers: number;
      settledStakes: number;
      actualPayouts: number;
      refunds: number;
      pendingStakes: number;
      ownerProfit: number;
      ownerLoss: number;
      netPlatformWinLoss: number;
    }
  >();

  const getOrCreateRound = (roundId: string, fallbackTs: number, resultNum?: number): RoundAccum => {
    const existing = roundMap.get(roundId);
    if (existing) return existing;
    const draw = historyByRound.get(roundId);
    const num = draw?.number ?? resultNum;
    const animalMeta = num ? ANIMALS_DATA[num] : undefined;
    const ts = draw?.timestamp || fallbackTs;
    const entry: RoundAccum = {
      roundId,
      resultNumber: num,
      animal: draw?.animal || animalMeta?.khmerName,
      color: draw?.color || animalMeta?.color,
      size: draw?.size || animalMeta?.size,
      parity: draw?.parity || animalMeta?.parity,
      timestamp: ts,
      date: formatPhnomPenhDate(ts),
      time: draw?.time || formatPhnomPenhTime(ts),
      dateTime: formatPhnomPenhDateTime(ts),
      betsCount: 0,
      validBetsCount: 0,
      acceptedWagers: 0,
      settledStakes: 0,
      actualPayouts: 0,
      refunds: 0,
      refundedCount: 0,
      pendingStakes: 0,
      ownerProfit: 0,
      ownerLoss: 0,
      netPlatformWinLoss: 0,
    };
    roundMap.set(roundId, entry);
    return entry;
  };

  const getOrCreateDay = (dateKey: string) => {
    let day = dailyMap.get(dateKey);
    if (!day) {
      day = {
        date: dateKey,
        settledRounds: new Set<string>(),
        totalValidBets: 0,
        totalValidStakes: 0,
        totalPayouts: 0,
        refundedStakes: 0,
        ownerProfit: 0,
        ownerLoss: 0,
        netProfitLoss: 0,
      };
      dailyMap.set(dateKey, day);
    }
    return day;
  };

  for (const h of params.history) {
    if (roundFilter !== 'all' && h.roundId !== roundFilter) continue;
    if (period === 'today' && formatPhnomPenhDate(h.timestamp) !== serverDate) continue;
    if (period === '7d' && h.timestamp < nowMs - 7 * 24 * 60 * 60 * 1000) continue;
    const r = getOrCreateRound(h.roundId, h.timestamp, h.number);
    const d = getOrCreateDay(r.date);
    d.settledRounds.add(h.roundId);
  }

  for (const rec of scopedBets) {
    const stake = Number(rec.totalStake) || 0;
    const payout = Number(rec.totalPayout) || 0;
    const isVoided = rec.status === 'refunded' || rec.status === 'voided';
    const isSettled = rec.status === 'won' || rec.status === 'lost';
    const isPending = rec.status === 'pending';

    const draw = historyByRound.get(rec.roundId);
    const betTs = resolveBetTimestamp(rec, draw);
    const betDate = formatPhnomPenhDate(betTs);

    let betOwnerProfit = 0;
    let betOwnerLoss = 0;
    if (isSettled) {
      const betOwnerNet = stake - payout;
      if (betOwnerNet >= 0) betOwnerProfit = betOwnerNet;
      else betOwnerLoss = Math.abs(betOwnerNet);
    }

    if (isVoided) {
      refundedCount++;
      totalRefundsVoided += stake;
    } else {
      totalAcceptedWagers += stake;
      if (isSettled) {
        totalValidBets++;
        totalValidStakes += stake;
        totalPayouts += payout;
        totalOwnerProfit += betOwnerProfit;
        totalOwnerLoss += betOwnerLoss;
        if (rec.status === 'won') wonCount++;
        if (rec.status === 'lost') lostCount++;
      } else if (isPending) {
        pendingCount++;
        pendingStakes += stake;
      }
    }

    const rEntry = getOrCreateRound(rec.roundId, betTs, rec.resultNumber);
    rEntry.betsCount += 1;
    if (isVoided) {
      rEntry.refunds += stake;
      rEntry.refundedCount += 1;
    } else {
      rEntry.acceptedWagers += stake;
      if (isSettled) {
        rEntry.validBetsCount += 1;
        rEntry.settledStakes += stake;
        rEntry.actualPayouts += payout;
        rEntry.ownerProfit += betOwnerProfit;
        rEntry.ownerLoss += betOwnerLoss;
      } else if (isPending) {
        rEntry.pendingStakes += stake;
      }
    }
    rEntry.netPlatformWinLoss = rEntry.settledStakes - rEntry.actualPayouts;

    const dEntry = getOrCreateDay(betDate);
    if (isVoided) {
      dEntry.refundedStakes += stake;
    } else if (isSettled) {
      dEntry.settledRounds.add(rec.roundId);
      dEntry.totalValidBets += 1;
      dEntry.totalValidStakes += stake;
      dEntry.totalPayouts += payout;
      dEntry.ownerProfit += betOwnerProfit;
      dEntry.ownerLoss += betOwnerLoss;
      dEntry.netProfitLoss = dEntry.totalValidStakes - dEntry.totalPayouts;
    }

    const pId = rec.playerId || 'unknown';
    const matchedPlayer = params.players.find((p) => p.id === pId);
    const pEntry = playerMap.get(pId) || {
      playerId: pId,
      username: matchedPlayer?.username || rec.username || pId,
      betsCount: 0,
      validBetsCount: 0,
      acceptedWagers: 0,
      settledStakes: 0,
      actualPayouts: 0,
      refunds: 0,
      pendingStakes: 0,
      ownerProfit: 0,
      ownerLoss: 0,
      netPlatformWinLoss: 0,
    };
    pEntry.betsCount += 1;
    if (isVoided) {
      pEntry.refunds += stake;
    } else {
      pEntry.acceptedWagers += stake;
      if (isSettled) {
        pEntry.validBetsCount += 1;
        pEntry.settledStakes += stake;
        pEntry.actualPayouts += payout;
        pEntry.ownerProfit += betOwnerProfit;
        pEntry.ownerLoss += betOwnerLoss;
      } else if (isPending) {
        pEntry.pendingStakes += stake;
      }
    }
    pEntry.netPlatformWinLoss = pEntry.settledStakes - pEntry.actualPayouts;
    playerMap.set(pId, pEntry);
  }

  const completedRounds = Array.from(roundMap.values())
    .filter((r) => r.resultNumber !== undefined || r.validBetsCount > 0)
    .sort((a, b) => b.timestamp - a.timestamp)
    .map(({ timestamp: _ts, ...rest }) => rest);

  const dailySummaries = Array.from(dailyMap.values())
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((d) => ({
      date: d.date,
      settledRoundsCount: d.settledRounds.size,
      totalValidBets: d.totalValidBets,
      totalValidStakes: d.totalValidStakes,
      totalPayouts: d.totalPayouts,
      refundedStakes: d.refundedStakes,
      ownerProfit: d.ownerProfit,
      ownerLoss: d.ownerLoss,
      netProfitLoss: d.totalValidStakes - d.totalPayouts,
    }));

  const todayDayRow = dailySummaries.find((d) => d.date === serverDate);
  const todaySummary = todayDayRow
    ? {
        date: serverDate,
        settledRoundsCount: todayDayRow.settledRoundsCount,
        totalValidBets: todayDayRow.totalValidBets,
        totalValidStakes: todayDayRow.totalValidStakes,
        totalPayouts: todayDayRow.totalPayouts,
        ownerProfit: todayDayRow.ownerProfit,
        ownerLoss: todayDayRow.ownerLoss,
        netProfitLoss: todayDayRow.netProfitLoss,
      }
    : {
        date: serverDate,
        settledRoundsCount: 0,
        totalValidBets: 0,
        totalValidStakes: 0,
        totalPayouts: 0,
        ownerProfit: 0,
        ownerLoss: 0,
        netProfitLoss: 0,
      };

  const latestDraw = params.history[0];
  const latestRound = latestDraw
    ? completedRounds.find((r) => r.roundId === latestDraw.roundId) || {
        roundId: latestDraw.roundId,
        resultNumber: latestDraw.number,
        animal: latestDraw.animal,
        color: latestDraw.color,
        size: latestDraw.size,
        parity: latestDraw.parity,
        date: formatPhnomPenhDate(latestDraw.timestamp),
        time: latestDraw.time || formatPhnomPenhTime(latestDraw.timestamp),
        dateTime: formatPhnomPenhDateTime(latestDraw.timestamp),
        betsCount: 0,
        validBetsCount: 0,
        acceptedWagers: 0,
        settledStakes: 0,
        actualPayouts: 0,
        refunds: 0,
        refundedCount: 0,
        pendingStakes: 0,
        ownerProfit: 0,
        ownerLoss: 0,
        netPlatformWinLoss: 0,
      }
    : completedRounds[0] || null;

  const netOwnerProfitLoss = totalValidStakes - totalPayouts;

  return {
    timezone: CAMBODIA_TZ,
    serverDate,
    serverDateTime,
    summary: {
      totalBetsCount: scopedBets.length,
      totalValidBets,
      totalValidStakes,
      totalPayouts,
      totalOwnerProfit,
      totalOwnerLoss,
      netOwnerProfitLoss,
      totalSettledRounds: completedRounds.length,
      totalAcceptedWagers,
      totalSettledStakes: totalValidStakes,
      totalActualWinningPayouts: totalPayouts,
      totalRefundsVoided,
      pendingStakes,
      netPlatformWinLoss: netOwnerProfitLoss,
      wonCount,
      lostCount,
      pendingCount,
      refundedCount,
    },
    todaySummary,
    latestRound,
    byRound: completedRounds,
    dailySummaries,
    byPlayer: Array.from(playerMap.values()),
  };
}
