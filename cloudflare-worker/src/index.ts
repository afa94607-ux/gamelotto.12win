import { LotteryRoom } from './durableRoom';
import type {
  BetHistoryRecord,
  DrawResult,
  Env,
  MasterRole,
  RoomRuntimeState,
  StoredAdminAccount,
  StoredMasterAccount,
  StoredPlayerAccount,
  TransactionRecord,
  WalletLedgerEntry,
} from './types';
import { ANIMALS_DATA } from './types';
import {
  addAuditLog,
  checkRateLimit,
  clearRateLimit,
  computeExposureForBets,
  computeOwnerLottery12Report,
  ensureSeeded,
  extractAdminSession,
  extractMasterSession,
  extractPlayerSession,
  filterBetsByScope,
  getAllBets,
  getAllMasters,
  getAllPlayers,
  getAllTransactions,
  getLotteryHistory,
  getNextMasterId,
  getNextPlayerId,
  getPlatformSettings,
  getPlayerBalancesMap,
  getPlayerBets,
  getPlayerTransactions,
  getWalletLedger,
  hasAdminPermission,
  mapMasterRow,
  mapPlayerRow,
  sanitizeAdmin,
  sanitizeMaster,
  sanitizePlayer,
} from './db';
import {
  applyCorsHeaders,
  buildSessionCookie,
  CAMBODIA_TZ,
  formatNowTimestamp,
  formatPhnomPenhDate,
  formatPhnomPenhDateTime,
  formatShortTime,
  generateSecureToken,
  getClientIp,
  hashPassword,
  jsonResponse,
  parseCookies,
  verifyPassword,
} from './utils';

export { LotteryRoom };

const STARTED_AT = Date.now();

function getRoomStub(env: Env): DurableObjectStub {
  const id = env.LOTTERY_ROOM.idFromName('global-lottery-room');
  return env.LOTTERY_ROOM.get(id);
}

async function getRoomState(env: Env): Promise<RoomRuntimeState> {
  const stub = getRoomStub(env);
  const res = await stub.fetch('https://lottery-room/internal/state');
  return (await res.json()) as RoomRuntimeState;
}

async function getCachedHistory(env: Env): Promise<DrawResult[]> {
  const stub = getRoomStub(env);
  const res = await stub.fetch('https://lottery-room/internal/history');
  if (res.ok) {
    return (await res.json()) as DrawResult[];
  }
  return getLotteryHistory(env.DB);
}

async function broadcastToRoom(
  env: Env,
  payload: {
    scope: 'public' | 'admin' | 'player_and_admins';
    targetPlayerId?: string;
    publicMsg?: object;
    adminMsg?: object;
    playerMsg?: object;
  }
) {
  const stub = getRoomStub(env);
  await stub.fetch('https://lottery-room/internal/broadcast', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

async function readJsonBody<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}

async function requireAdminAuth(
  req: Request,
  env: Env
): Promise<{ admin: StoredAdminAccount; sessionToken: string } | Response> {
  const cookies = parseCookies(req.headers.get('cookie'));
  const authHeader = req.headers.get('authorization') || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  const playerToken = req.headers.get('x-player-token') || bearerToken || cookies['l12kh_player_sid'];

  const adminAuth = await extractAdminSession(req, env.DB);
  if (!adminAuth) {
    const masterAuth = await extractMasterSession(req, env.DB);
    if (masterAuth) {
      return jsonResponse(
        req,
        env,
        {
          error: 'គណនី Master មិនមានសិទ្ធិចូលប្រើ API អ្នកគ្រប់គ្រងប្រព័ន្ធទេ! / Forbidden: Master sessions cannot access Owner Admin APIs.',
          code: 'FORBIDDEN_MASTER_ROLE',
        },
        403
      );
    }
    if (playerToken) {
      const sess = await env.DB.prepare('SELECT role FROM sessions WHERE token = ?')
        .bind(playerToken)
        .first<{ role: string }>();
      if (sess?.role === 'player') {
        return jsonResponse(
          req,
          env,
          {
            error:
              'គណនីអ្នកលេងមិនមានសិទ្ធិចូលប្រើប្រាស់ API អ្នកគ្រប់គ្រងទេ! / Forbidden: Player sessions cannot access administrator APIs.',
            code: 'FORBIDDEN_PLAYER_ROLE',
          },
          403
        );
      }
    }
    return jsonResponse(
      req,
      env,
      {
        error: 'សូមចូលគណនីអ្នកគ្រប់គ្រងជាមុនសិន! / Unauthorized: Valid administrator session required.',
        code: 'ADMIN_AUTH_REQUIRED',
      },
      401
    );
  }

  return { admin: adminAuth.admin, sessionToken: adminAuth.session.token };
}

function requirePermission(req: Request, env: Env, admin: StoredAdminAccount, permission: string): Response | null {
  if (!hasAdminPermission(admin, permission)) {
    return jsonResponse(
      req,
      env,
      {
        error: `គណនីអ្នកគ្រប់គ្រងនេះមិនមានសិទ្ធិ "${permission}" ទេ! / Insufficient permissions: requires ${permission}`,
        code: 'INSUFFICIENT_ADMIN_PERMISSION',
      },
      403
    );
  }
  return null;
}

async function requireMasterAuth(
  req: Request,
  env: Env
): Promise<{ master: StoredMasterAccount; sessionToken: string } | Response> {
  const masterAuth = await extractMasterSession(req, env.DB);
  if (!masterAuth) {
    return jsonResponse(
      req,
      env,
      {
        error: 'សូមចូលគណនី Master ជាមុនសិន! / Unauthorized: Valid Master session required.',
        code: 'MASTER_AUTH_REQUIRED',
      },
      401
    );
  }
  return { master: masterAuth.master, sessionToken: masterAuth.session.token };
}

function resolveSubordinateUsername(
  prefix: string,
  rawSuffix?: string,
  rawFullUsername?: string
): { ok: true; username: string; suffix: string } | { ok: false; error: string } {
  const cleanPrefix = String(prefix || '').trim();
  if (!cleanPrefix) {
    return { ok: false, error: 'Inherited username prefix is missing.' };
  }
  let suffix = String(rawSuffix || '').trim();
  if (!suffix && rawFullUsername) {
    const full = String(rawFullUsername).trim();
    if (!full.startsWith(cleanPrefix)) {
      return {
        ok: false,
        error: `ឈ្មោះគណនីត្រូវតែចាប់ផ្តើមដោយ "${cleanPrefix}"! / Username must start with inherited prefix "${cleanPrefix}".`,
      };
    }
    suffix = full.slice(cleanPrefix.length);
  }
  if (!suffix || !/^[a-zA-Z0-9_]+$/.test(suffix)) {
    return {
      ok: false,
      error: 'ផ្នែកខាងក្រោយ (Suffix) ត្រូវប្រើអក្សរ ឬលេខ (a-z, A-Z, 0-9, _) ប៉ុណ្ណោះ! / Suffix must contain only letters, numbers, or underscore.',
    };
  }
  const username = `${cleanPrefix}${suffix}`;
  if (username.length < 3 || username.length > 32) {
    return { ok: false, error: 'Total username length must be 3 to 32 characters.' };
  }
  return { ok: true, username, suffix };
}

function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map((v) => parseInt(v, 10));
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function resolveCambodiaPeriodBounds(
  period: string,
  customStart?: string | null,
  customEnd?: string | null,
  yearParam?: string | null,
  monthParam?: string | null,
  dayParam?: string | null
): { startDate: string | null; endDate: string | null } {
  const today = formatPhnomPenhDate(Date.now());
  const [yy, mm] = today.split('-').map((v) => parseInt(v, 10));

  if ((period === 'ymd' || (yearParam && yearParam !== 'all')) && yearParam && /^\d{4}$/.test(yearParam)) {
    const y = parseInt(yearParam, 10);
    if (monthParam && monthParam !== 'all' && /^(0?[1-9]|1[0-2])$/.test(monthParam)) {
      const m = parseInt(monthParam, 10);
      const mStr = String(m).padStart(2, '0');
      const maxDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      if (dayParam && dayParam !== 'all' && /^(0?[1-9]|[12]\d|3[01])$/.test(dayParam)) {
        const d = Math.min(parseInt(dayParam, 10), maxDay);
        const dStr = String(d).padStart(2, '0');
        return { startDate: `${y}-${mStr}-${dStr}`, endDate: `${y}-${mStr}-${dStr}` };
      }
      return {
        startDate: `${y}-${mStr}-01`,
        endDate: `${y}-${mStr}-${String(maxDay).padStart(2, '0')}`,
      };
    }
    return { startDate: `${y}-01-01`, endDate: `${y}-12-31` };
  }

  switch (period) {
    case 'today':
      return { startDate: today, endDate: today };
    case 'yesterday': {
      const y = addDaysToDateKey(today, -1);
      return { startDate: y, endDate: y };
    }
    case '7d':
      return { startDate: addDaysToDateKey(today, -6), endDate: today };
    case 'this_month': {
      const start = `${yy}-${String(mm).padStart(2, '0')}-01`;
      return { startDate: start, endDate: today };
    }
    case 'last_month': {
      const prevM = mm === 1 ? 12 : mm - 1;
      const prevY = mm === 1 ? yy - 1 : yy;
      const lastDay = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate();
      return {
        startDate: `${prevY}-${String(prevM).padStart(2, '0')}-01`,
        endDate: `${prevY}-${String(prevM).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
      };
    }
    case 'custom': {
      const s = customStart && /^\d{4}-\d{2}-\d{2}$/.test(customStart) ? customStart : today;
      const e = customEnd && /^\d{4}-\d{2}-\d{2}$/.test(customEnd) ? customEnd : s;
      return s <= e ? { startDate: s, endDate: e } : { startDate: e, endDate: s };
    }
    case 'all':
    default:
      return { startDate: null, endDate: null };
  }
}

async function revokeSessionsForAccount(env: Env, accountId: string): Promise<number> {
  const res = await env.DB.prepare('DELETE FROM sessions WHERE account_id = ?').bind(accountId).run();
  await broadcastToRoom(env, {
    scope: 'player_and_admins',
    targetPlayerId: accountId,
    playerMsg: { type: 'SESSION_REVOKED', accountId },
    adminMsg: { type: 'SESSION_REVOKED', accountId },
  });
  return res.meta?.changes || 0;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method === 'OPTIONS') {
      const headers = new Headers();
      applyCorsHeaders(headers, req, env);
      return new Response(null, { status: 204, headers });
    }

    const url = new URL(req.url);
    const pathname = url.pathname;

    try {
      // WebSocket endpoint
      if (pathname === '/ws') {
        if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
          return jsonResponse(req, env, { error: 'Expected WebSocket upgrade' }, 426);
        }
        const stub = getRoomStub(env);
        return stub.fetch(req);
      }

      // Ensure DB is initialized/seeded once
      await ensureSeeded(env.DB, env);

      // Explicitly block disabled ZIP download routes
      if (
        pathname === '/download' ||
        pathname === '/zip' ||
        pathname === '/downloads' ||
        pathname.startsWith('/download/') ||
        pathname.startsWith('/downloads/')
      ) {
        return jsonResponse(req, env, { error: 'ZIP download endpoints have been disabled and removed.' }, 404);
      }

      // Disable Lottery 1/99 routes
      if (
        pathname === '/api/lottery-1-99' ||
        pathname.startsWith('/api/lottery-1-99/') ||
        pathname === '/api/1-99' ||
        pathname.startsWith('/api/1-99/') ||
        pathname === '/api/lottery199' ||
        pathname.startsWith('/api/lottery199/')
      ) {
        return jsonResponse(
          req,
          env,
          {
            error: 'ប្រភេទឆ្នោត 1/99 ត្រូវបានបិទដំណើរការ! សូមប្រើប្រាស់ ឆ្នោត 12។ / Lottery 1/99 has been disabled.',
            code: 'LOTTERY_1_99_DISABLED',
          },
          410
        );
      }

      // 1. Health Check
      if (pathname === '/api/health' && req.method === 'GET') {
        const roomState = await getRoomState(env);
        return jsonResponse(req, env, {
          ok: true,
          status: 'ok',
          service: 'lottery12kh-api',
          runtime: 'cloudflare-workers-d1',
          timezone: CAMBODIA_TZ,
          timestamp: Date.now(),
          clientsConnected: roomState.connectedClients,
          currentRoundIndex: roomState.currentRoundIndex,
          countdown: roomState.countdown,
          cfRay: req.headers.get('cf-ray') || null,
          cfConnectingIp: req.headers.get('cf-connecting-ip') || null,
        });
      }

      // 2. State Endpoint
      if (pathname === '/api/state' && req.method === 'GET') {
        const [roomState, history] = await Promise.all([getRoomState(env), getCachedHistory(env)]);
        const wantsAdmin = (url.searchParams.get('portal') || '').toLowerCase() === 'admin';

        const basePublic = {
          currentRoundIndex: roomState.currentRoundIndex,
          currentRoundTime: roomState.currentRoundTime,
          countdown: roomState.countdown,
          roundEndTimestamp: roomState.roundEndTimestamp,
          serverNow: Date.now(),
          isRevealing: roomState.isRevealing,
          revealStep: roomState.revealStep,
          drawMix: roomState.drawMix,
          pendingWinningResult: roomState.pendingWinningResult,
          history,
          isBettingClosed:
            roomState.countdown <= roomState.bettingLockoutSeconds ||
            roomState.isRevealing ||
            roomState.isRoundPaused,
          isRoundPaused: roomState.isRoundPaused,
        };

        if (wantsAdmin) {
          const adminAuth = await extractAdminSession(req, env.DB);
          if (adminAuth) {
            const [recentBets, transactions, playerBalances] = await Promise.all([
              getAllBets(env.DB),
              getAllTransactions(env.DB),
              getPlayerBalancesMap(env.DB),
            ]);
            return jsonResponse(req, env, {
              ...basePublic,
              forcedWinningNumber: roomState.forcedWinningNumber,
              balance: playerBalances['P0001001'] ?? 0,
              authenticatedPlayer: null,
              playerBalances,
              recentBets,
              transactions,
            });
          }
          return jsonResponse(req, env, {
            ...basePublic,
            forcedWinningNumber: null,
            balance: 0,
            authenticatedPlayer: null,
            recentBets: [],
            transactions: [],
          });
        }

        const playerAuth = await extractPlayerSession(req, env.DB);
        if (playerAuth) {
          const [recentBets, transactions, sanitized] = await Promise.all([
            getPlayerBets(env.DB, playerAuth.player),
            getPlayerTransactions(env.DB, playerAuth.player),
            sanitizePlayer(env.DB, playerAuth.player),
          ]);
          return jsonResponse(req, env, {
            ...basePublic,
            forcedWinningNumber: null,
            balance: playerAuth.player.balance,
            authenticatedPlayer: sanitized,
            recentBets,
            transactions,
          });
        }

        return jsonResponse(req, env, {
          ...basePublic,
          forcedWinningNumber: null,
          balance: 0,
          authenticatedPlayer: null,
          recentBets: [],
          transactions: [],
        });
      }

      // ========================================================
      // PLAYER & ADMIN AUTHENTICATION
      // ========================================================

      if (pathname === '/api/auth/player/login' && req.method === 'POST') {
        const body = await readJsonBody<{ username?: string; password?: string }>(req);
        const cleanUsername = String(body.username || '').trim();
        const rawPassword = String(body.password || '');

        if (!cleanUsername || !rawPassword) {
          return jsonResponse(
            req,
            env,
            {
              error: 'សូមបញ្ចូលឈ្មោះអ្នកប្រើ និងពាក្យសម្ងាត់! / Please enter username and password.',
              code: 'MISSING_FIELDS',
            },
            400
          );
        }

        const ip = getClientIp(req);
        const rateKey = `player:${ip}:${cleanUsername.toLowerCase()}`;
        if (!(await checkRateLimit(env.DB, rateKey))) {
          return jsonResponse(
            req,
            env,
            {
              error: 'ការព្យាយាមចូលច្រើនដងពេក សូមរង់ចាំបន្តិច! / Too many login attempts. Please wait.',
              code: 'RATE_LIMITED',
            },
            429
          );
        }

        const playerRow = await env.DB.prepare('SELECT * FROM players WHERE username = ?')
          .bind(cleanUsername)
          .first<Record<string, unknown>>();

        if (!playerRow || !verifyPassword(rawPassword, String(playerRow.password_hash))) {
          return jsonResponse(
            req,
            env,
            {
              error: 'ឈ្មោះឬពាក្យសម្ងាត់មិនត្រឹមត្រូវ!',
              errorEn: 'Invalid username or password!',
              code: 'INVALID_CREDENTIALS',
            },
            401
          );
        }

        if (String(playerRow.status) === 'disabled') {
          return jsonResponse(
            req,
            env,
            {
              error: 'គណនីរបស់អ្នកត្រូវបានបិទជាបណ្ដោះអាសន្ន! សូមទាក់ទងអ្នកគ្រប់គ្រង។',
              errorEn: 'Your account has been disabled. Please contact administrator.',
              code: 'ACCOUNT_DISABLED',
            },
            403
          );
        }

        await clearRateLimit(env.DB, rateKey);

        const settings = await getPlatformSettings(env.DB);
        const token = generateSecureToken(32);
        const csrfToken = generateSecureToken(16);
        const timeoutMs = (settings.sessionTimeoutMinutes || 480) * 60 * 1000;
        const now = Date.now();
        const lastLogin = formatNowTimestamp(now);

        await env.DB.batch([
          env.DB.prepare('UPDATE players SET last_login = ? WHERE id = ?').bind(lastLogin, String(playerRow.id)),
          env.DB.prepare(
            `INSERT INTO sessions (token, csrf_token, account_id, username, role, session_version, created_at, expires_at, ip, user_agent)
             VALUES (?, ?, ?, ?, 'player', ?, ?, ?, ?, ?)`
          ).bind(
            token,
            csrfToken,
            String(playerRow.id),
            String(playerRow.username),
            Number(playerRow.session_version || 1),
            now,
            now + timeoutMs,
            ip,
            String(req.headers.get('user-agent') || 'Browser')
          ),
        ]);

        const audit = await addAuditLog(env.DB, {
          actorId: String(playerRow.id),
          actorUsername: String(playerRow.username),
          actorRole: 'player',
          action: 'PLAYER_LOGIN',
          targetId: String(playerRow.id),
          targetName: String(playerRow.username),
          details: `អ្នកលេងចូលប្រព័ន្ធ: ${String(playerRow.username)} / Player logged in`,
          ip,
        });
        await broadcastToRoom(env, { scope: 'admin', adminMsg: { type: 'AUDIT_LOG_ADDED', auditLog: audit } });

        const player: StoredPlayerAccount = {
          id: String(playerRow.id),
          username: String(playerRow.username),
          displayName: String(playerRow.display_name),
          phone: String(playerRow.phone || '—'),
          passwordHash: String(playerRow.password_hash),
          status: 'active',
          balance: Math.round(Number(playerRow.balance || 0)),
          betsCount7d: Number(playerRow.bets_count_7d || 0),
          createdAt: String(playerRow.created_at),
          lastLogin,
          sessionVersion: Number(playerRow.session_version || 1),
        };

        return jsonResponse(
          req,
          env,
          {
            success: true,
            token,
            csrfToken,
            player: await sanitizePlayer(env.DB, player),
          },
          200,
          { 'Set-Cookie': buildSessionCookie(req, 'l12kh_player_sid', token, Math.floor(timeoutMs / 1000)) }
        );
      }

      if (pathname === '/api/auth/player/session' && req.method === 'GET') {
        const authData = await extractPlayerSession(req, env.DB);
        if (!authData) {
          return jsonResponse(
            req,
            env,
            { authenticated: false, error: 'Session expired or not authenticated' },
            401
          );
        }
        return jsonResponse(req, env, {
          authenticated: true,
          csrfToken: authData.session.csrfToken,
          player: await sanitizePlayer(env.DB, authData.player),
        });
      }

      if (pathname === '/api/auth/player/logout' && req.method === 'POST') {
        const authData = await extractPlayerSession(req, env.DB);
        if (authData) {
          await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(authData.session.token).run();
          const audit = await addAuditLog(env.DB, {
            actorId: authData.player.id,
            actorUsername: authData.player.username,
            actorRole: 'player',
            action: 'PLAYER_LOGOUT',
            targetId: authData.player.id,
            targetName: authData.player.username,
            details: `អ្នកលេងចាកចេញ: ${authData.player.username} / Player logged out`,
            ip: getClientIp(req),
          });
          await broadcastToRoom(env, { scope: 'admin', adminMsg: { type: 'AUDIT_LOG_ADDED', auditLog: audit } });
        }
        return jsonResponse(
          req,
          env,
          { success: true },
          200,
          { 'Set-Cookie': buildSessionCookie(req, 'l12kh_player_sid', '', 0) }
        );
      }

      if (pathname === '/api/auth/admin/login' && req.method === 'POST') {
        const body = await readJsonBody<{ username?: string; password?: string }>(req);
        const cleanUsername = String(body.username || '').trim();
        const rawPassword = String(body.password || '');

        if (!cleanUsername || !rawPassword) {
          return jsonResponse(
            req,
            env,
            {
              error: 'សូមបញ្ចូលឈ្មោះអ្នកប្រើប្រាស់ និងពាក្យសម្ងាត់!',
              errorEn: 'Please enter username and password!',
              code: 'MISSING_FIELDS',
            },
            400
          );
        }

        const ip = getClientIp(req);
        const rateKey = `admin:${ip}:${cleanUsername.toLowerCase()}`;
        if (!(await checkRateLimit(env.DB, rateKey, 15, 5 * 60 * 1000))) {
          return jsonResponse(
            req,
            env,
            {
              error: 'ការព្យាយាមចូលច្រើនដងពេក សូមរង់ចាំបន្តិច!',
              errorEn: 'Too many failed login attempts. Please wait.',
              code: 'RATE_LIMITED',
            },
            429
          );
        }

        const adminRow = await env.DB.prepare('SELECT * FROM admins WHERE username = ?')
          .bind(cleanUsername)
          .first<Record<string, unknown>>();

        if (!adminRow) {
          const playerExists = await env.DB.prepare('SELECT id FROM players WHERE username = ?')
            .bind(cleanUsername)
            .first();
          if (playerExists) {
            return jsonResponse(
              req,
              env,
              {
                error: 'គណនីអ្នកលេងមិនមានសិទ្ធិចូលប្រព័ន្ធគ្រប់គ្រងទេ!',
                errorEn: 'Player accounts cannot access the Admin Panel!',
                code: 'PLAYER_ACCESS_DENIED',
              },
              403
            );
          }
          return jsonResponse(
            req,
            env,
            {
              error: 'ឈ្មោះអ្នកប្រើប្រាស់ ឬពាក្យសម្ងាត់មិនត្រឹមត្រូវ!',
              errorEn: 'Invalid username or password!',
              code: 'INVALID_CREDENTIALS',
            },
            401
          );
        }

        if (!verifyPassword(rawPassword, String(adminRow.password_hash))) {
          return jsonResponse(
            req,
            env,
            {
              error: 'ឈ្មោះអ្នកប្រើប្រាស់ ឬពាក្យសម្ងាត់មិនត្រឹមត្រូវ!',
              errorEn: 'Invalid username or password!',
              code: 'INVALID_CREDENTIALS',
            },
            401
          );
        }

        if (String(adminRow.status) === 'disabled') {
          return jsonResponse(
            req,
            env,
            {
              error: 'គណនីអ្នកគ្រប់គ្រងនេះត្រូវបានផ្អាក!',
              errorEn: 'This administrator account is disabled!',
              code: 'ADMIN_DISABLED',
            },
            403
          );
        }

        await clearRateLimit(env.DB, rateKey);

        const settings = await getPlatformSettings(env.DB);
        const token = generateSecureToken(32);
        const csrfToken = generateSecureToken(16);
        const timeoutMs = (settings.sessionTimeoutMinutes || 480) * 60 * 1000;
        const now = Date.now();
        const lastLogin = formatNowTimestamp(now);

        await env.DB.batch([
          env.DB.prepare('UPDATE admins SET last_login = ? WHERE id = ?').bind(lastLogin, String(adminRow.id)),
          env.DB.prepare(
            `INSERT INTO sessions (token, csrf_token, account_id, username, role, session_version, created_at, expires_at, ip, user_agent)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            token,
            csrfToken,
            String(adminRow.id),
            String(adminRow.username),
            String(adminRow.role),
            Number(adminRow.session_version || 1),
            now,
            now + timeoutMs,
            ip,
            String(req.headers.get('user-agent') || 'Browser')
          ),
        ]);

        let permissions: string[] = [];
        try {
          permissions = JSON.parse(String(adminRow.permissions_json || '[]'));
        } catch {
          permissions = [];
        }

        const admin: StoredAdminAccount = {
          id: String(adminRow.id),
          username: String(adminRow.username),
          displayName: String(adminRow.display_name),
          role: adminRow.role as StoredAdminAccount['role'],
          permissions,
          passwordHash: String(adminRow.password_hash),
          status: 'active',
          createdAt: String(adminRow.created_at),
          lastLogin,
          sessionVersion: Number(adminRow.session_version || 1),
        };

        const audit = await addAuditLog(env.DB, {
          actorId: admin.id,
          actorUsername: admin.username,
          actorRole: admin.role,
          action: 'ADMIN_LOGIN',
          details: `ចូលប្រព័ន្ធ: ${admin.displayName} / Admin logged in`,
          ip,
        });
        await broadcastToRoom(env, { scope: 'admin', adminMsg: { type: 'AUDIT_LOG_ADDED', auditLog: audit } });

        return jsonResponse(
          req,
          env,
          {
            success: true,
            token,
            csrfToken,
            admin: sanitizeAdmin(admin),
          },
          200,
          { 'Set-Cookie': buildSessionCookie(req, 'l12kh_admin_sid', token, Math.floor(timeoutMs / 1000)) }
        );
      }

      if (pathname === '/api/auth/admin/session' && req.method === 'GET') {
        const authData = await extractAdminSession(req, env.DB);
        if (!authData) {
          return jsonResponse(
            req,
            env,
            {
              authenticated: false,
              error: 'សូមចូលគណនីអ្នកគ្រប់គ្រងជាមុនសិន! / Unauthorized: Valid administrator session required.',
              code: 'ADMIN_AUTH_REQUIRED',
            },
            401
          );
        }
        return jsonResponse(req, env, {
          authenticated: true,
          csrfToken: authData.session.csrfToken,
          admin: sanitizeAdmin(authData.admin),
        });
      }

      if (pathname === '/api/auth/admin/logout' && req.method === 'POST') {
        const authData = await extractAdminSession(req, env.DB);
        if (authData) {
          await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(authData.session.token).run();
          const audit = await addAuditLog(env.DB, {
            actorId: authData.admin.id,
            actorUsername: authData.admin.username,
            actorRole: authData.admin.role,
            action: 'ADMIN_LOGOUT',
            details: `ចាកចេញពីប្រព័ន្ធ: ${authData.admin.displayName} / Admin logged out`,
            ip: getClientIp(req),
          });
          await broadcastToRoom(env, { scope: 'admin', adminMsg: { type: 'AUDIT_LOG_ADDED', auditLog: audit } });
        }
        return jsonResponse(
          req,
          env,
          { success: true },
          200,
          { 'Set-Cookie': buildSessionCookie(req, 'l12kh_admin_sid', '', 0) }
        );
      }

      // ========================================================
      // MASTER AUTHENTICATION & SCOPED API (MASTER_1 & MASTER_2)
      // ========================================================

      if (pathname === '/api/auth/master/login' && req.method === 'POST') {
        const body = await readJsonBody<{ username?: string; password?: string }>(req);
        const cleanUsername = String(body.username || '').trim();
        const rawPassword = String(body.password || '');

        if (!cleanUsername || !rawPassword) {
          return jsonResponse(
            req,
            env,
            {
              error: 'សូមបញ្ចូលឈ្មោះអ្នកប្រើប្រាស់ និងពាក្យសម្ងាត់!',
              errorEn: 'Please enter username and password!',
              code: 'MISSING_FIELDS',
            },
            400
          );
        }

        const ip = getClientIp(req);
        const rateKey = `master:${ip}:${cleanUsername.toLowerCase()}`;
        if (!(await checkRateLimit(env.DB, rateKey, 15, 5 * 60 * 1000))) {
          return jsonResponse(
            req,
            env,
            {
              error: 'ការព្យាយាមចូលច្រើនដងពេក សូមរង់ចាំបន្តិច!',
              errorEn: 'Too many failed login attempts. Please wait.',
              code: 'RATE_LIMITED',
            },
            429
          );
        }

        const masterRow = await env.DB.prepare('SELECT * FROM masters WHERE LOWER(username) = LOWER(?)')
          .bind(cleanUsername)
          .first<Record<string, unknown>>();

        if (!masterRow) {
          const playerExists = await env.DB.prepare('SELECT id FROM players WHERE LOWER(username) = LOWER(?)')
            .bind(cleanUsername)
            .first();
          if (playerExists) {
            return jsonResponse(
              req,
              env,
              {
                error: 'គណនីអ្នកលេងមិនមានសិទ្ធិចូលប្រើ Master Portal ទេ!',
                errorEn: 'Player accounts cannot access the Master Portal!',
                code: 'PLAYER_ACCESS_DENIED',
              },
              403
            );
          }
          return jsonResponse(
            req,
            env,
            {
              error: 'ឈ្មោះអ្នកប្រើប្រាស់ ឬពាក្យសម្ងាត់មិនត្រឹមត្រូវ!',
              errorEn: 'Invalid username or password!',
              code: 'INVALID_CREDENTIALS',
            },
            401
          );
        }

        const master = mapMasterRow(masterRow);
        if (!verifyPassword(rawPassword, master.passwordHash)) {
          return jsonResponse(
            req,
            env,
            {
              error: 'ឈ្មោះអ្នកប្រើប្រាស់ ឬពាក្យសម្ងាត់មិនត្រឹមត្រូវ!',
              errorEn: 'Invalid username or password!',
              code: 'INVALID_CREDENTIALS',
            },
            401
          );
        }

        if (master.status !== 'active') {
          return jsonResponse(
            req,
            env,
            {
              error: 'គណនី Master នេះត្រូវបានផ្អាក! សូមទាក់ទងអ្នកគ្រប់គ្រងប្រព័ន្ធ។',
              errorEn: 'This Master account is disabled. Please contact the Owner Administrator.',
              code: 'ACCOUNT_DISABLED',
            },
            403
          );
        }

        await clearRateLimit(env.DB, rateKey);
        const settings = await getPlatformSettings(env.DB);
        const timeoutMs = (settings.sessionTimeoutMinutes || 480) * 60 * 1000;
        const now = Date.now();
        const token = generateSecureToken(32);
        const csrfToken = generateSecureToken(24);
        const lastLogin = formatNowTimestamp(now);

        await env.DB.batch([
          env.DB.prepare('UPDATE masters SET last_login = ? WHERE id = ?').bind(lastLogin, master.id),
          env.DB.prepare(
            `INSERT INTO sessions (token, csrf_token, account_id, username, role, session_version, created_at, expires_at, ip, user_agent)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            token,
            csrfToken,
            master.id,
            master.username,
            master.role,
            master.sessionVersion,
            now,
            now + timeoutMs,
            ip,
            req.headers.get('user-agent') || 'Browser'
          ),
        ]);

        master.lastLogin = lastLogin;
        const audit = await addAuditLog(env.DB, {
          actorId: master.id,
          actorUsername: master.username,
          actorRole: master.role,
          action: 'MASTER_LOGIN',
          details: `ចូលប្រព័ន្ធ Master (${master.role}): ${master.username}`,
          ip,
        });
        await broadcastToRoom(env, { scope: 'admin', adminMsg: { type: 'AUDIT_LOG_ADDED', auditLog: audit } });

        return jsonResponse(
          req,
          env,
          {
            success: true,
            token,
            csrfToken,
            master: sanitizeMaster(master),
          },
          200,
          { 'Set-Cookie': buildSessionCookie(req, 'l12kh_master_sid', token, Math.floor(timeoutMs / 1000)) }
        );
      }

      if (pathname === '/api/auth/master/session' && req.method === 'GET') {
        const authData = await extractMasterSession(req, env.DB);
        if (!authData) {
          return jsonResponse(
            req,
            env,
            {
              authenticated: false,
              error: 'សូមចូលគណនី Master ជាមុនសិន! / Unauthorized: Valid Master session required.',
              code: 'MASTER_AUTH_REQUIRED',
            },
            401
          );
        }
        return jsonResponse(req, env, {
          authenticated: true,
          csrfToken: authData.session.csrfToken,
          master: sanitizeMaster(authData.master),
        });
      }

      if (pathname === '/api/auth/master/logout' && req.method === 'POST') {
        const authData = await extractMasterSession(req, env.DB);
        if (authData) {
          await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(authData.session.token).run();
          const audit = await addAuditLog(env.DB, {
            actorId: authData.master.id,
            actorUsername: authData.master.username,
            actorRole: authData.master.role,
            action: 'MASTER_LOGOUT',
            details: `ចាកចេញពីប្រព័ន្ធ Master: ${authData.master.username}`,
            ip: getClientIp(req),
          });
          await broadcastToRoom(env, { scope: 'admin', adminMsg: { type: 'AUDIT_LOG_ADDED', auditLog: audit } });
        }
        return jsonResponse(
          req,
          env,
          { success: true },
          200,
          { 'Set-Cookie': buildSessionCookie(req, 'l12kh_master_sid', '', 0) }
        );
      }

      if (pathname === '/api/master/overview' && req.method === 'GET') {
        const auth = await requireMasterAuth(req, env);
        if (auth instanceof Response) return auth;
        const m = auth.master;

        const period = url.searchParams.get('period') || 'all';
        const { startDate, endDate } = resolveCambodiaPeriodBounds(
          period,
          url.searchParams.get('startDate'),
          url.searchParams.get('endDate'),
          url.searchParams.get('year'),
          url.searchParams.get('month'),
          url.searchParams.get('day')
        );

        const [allPlayers, allMasters, allBets, allTransactions, auditRows, reqRows, walletLedger, history] =
          await Promise.all([
            getAllPlayers(env.DB),
            getAllMasters(env.DB),
            getAllBets(env.DB),
            getAllTransactions(env.DB),
            env.DB
              .prepare('SELECT * FROM audit_logs WHERE actor_id = ? OR target_id = ? ORDER BY timestamp DESC LIMIT 40')
              .bind(m.id, m.id)
              .all<Record<string, unknown>>(),
            m.role === 'MASTER_1'
              ? env.DB
                  .prepare('SELECT * FROM master_requests WHERE requested_by_master_id = ? ORDER BY created_at DESC')
                  .bind(m.id)
                  .all<Record<string, unknown>>()
              : Promise.resolve({ results: [] }),
            getWalletLedger(env.DB, m.id, 300),
            getLotteryHistory(env.DB, 500),
          ]);

        const historyByRound = new Map<string, DrawResult>();
        for (const h of history) {
          if (!historyByRound.has(h.roundId)) historyByRound.set(h.roundId, h);
        }

        const directPlayers = allPlayers.filter((p) => p.parentMasterId === m.id);
        const directPlayerIds = new Set(directPlayers.map((p) => p.id));
        const sanitizedDirectPlayers = await Promise.all(directPlayers.map((p) => sanitizePlayer(env.DB, p)));

        const subMaster2Raw =
          m.role === 'MASTER_1'
            ? allMasters.filter((sub) => sub.role === 'MASTER_2' && sub.parentMasterId === m.id)
            : [];

        const subMaster2List = subMaster2Raw.map((sub) => {
          const subPlayers = allPlayers.filter((p) => p.parentMasterId === sub.id);
          return {
            ...sanitizeMaster(sub),
            assignedPlayersCount: subPlayers.length,
            totalPlayerBalances: subPlayers.reduce((sum, p) => sum + p.balance, 0),
          };
        });

        const allScopedBets = allBets.filter((b) => b.playerId && directPlayerIds.has(b.playerId));
        const allScopedTransactions = allTransactions.filter((tx) => tx.playerId && directPlayerIds.has(tx.playerId));

        const yearsSet = new Set<number>([Number(formatPhnomPenhDate(Date.now()).slice(0, 4))]);
        for (const b of allScopedBets) {
          const draw = historyByRound.get(b.roundId);
          const ts = b.settledTimestamp || draw?.timestamp || b.placedTimestamp;
          if (ts) yearsSet.add(Number(formatPhnomPenhDate(ts).slice(0, 4)));
        }
        for (const w of walletLedger) {
          if (w.timestamp) yearsSet.add(Number(formatPhnomPenhDate(w.timestamp).slice(0, 4)));
        }
        const availableYears = Array.from(yearsSet)
          .filter((y) => Number.isFinite(y) && y >= 2020)
          .sort((a, b) => b - a);

        const inDateRange = (ts?: number | null): boolean => {
          if (!startDate && !endDate) return true;
          if (!ts || !Number.isFinite(ts)) return false;
          const d = formatPhnomPenhDate(ts);
          if (startDate && d < startDate) return false;
          if (endDate && d > endDate) return false;
          return true;
        };

        const scopedBets = allScopedBets.filter((b) => {
          const draw = historyByRound.get(b.roundId);
          return inDateRange(b.settledTimestamp || draw?.timestamp || b.placedTimestamp);
        });
        const scopedTransactions = allScopedTransactions.filter((tx) => inDateRange(tx.timestamp));
        const filteredLedger = walletLedger.filter((w) => inDateRange(w.timestamp));

        const settledBets = scopedBets.filter((b) => b.status === 'won' || b.status === 'lost');
        const pendingBetsCount = scopedBets.filter((b) => b.status === 'pending').length;
        const bettingTurnover = settledBets.reduce((s, b) => s + (b.totalStake || 0), 0);
        const totalPayouts = settledBets.reduce((s, b) => s + (b.totalPayout || 0), 0);
        const ownerNetWinLoss = bettingTurnover - totalPayouts;
        const playerNetWinLoss = totalPayouts - bettingTurnover;

        const summary = {
          totalPlayers: directPlayers.length,
          activePlayers: directPlayers.filter((p) => p.status === 'active').length,
          subordinateMaster2Count: subMaster2List.length,
          totalPlayerBalances: directPlayers.reduce((s, p) => s + p.balance, 0),
          authorizedDeposits: scopedTransactions
            .filter((t) => t.type === 'deposit' && t.status === 'approved')
            .reduce((s, t) => s + t.amount, 0),
          authorizedWithdrawals: scopedTransactions
            .filter((t) => t.type === 'withdrawal' && t.status === 'approved')
            .reduce((s, t) => s + t.amount, 0),
          bettingTurnover,
          totalPayouts,
          playerNetWinLoss,
          ownerNetWinLoss,
          netWinLoss: ownerNetWinLoss,
          settledBetsCount: settledBets.length,
          pendingBetsCount,
        };

        const activities = (auditRows.results || []).map((r) => ({
          id: String(r.id),
          actorId: String(r.actor_id),
          actorUsername: String(r.actor_username),
          action: String(r.action),
          target: String(r.target_name || r.details || ''),
          timestamp: String(r.time_string),
        }));

        const masterRequests = (reqRows.results || []).map((r) => ({
          id: String(r.id),
          targetUsername: String(r.target_username),
          displayName: String(r.display_name),
          note: String(r.note || ''),
          status: String(r.status),
          createdAt: String(r.created_at),
        }));

        const fundsReceivedFromAdmin = filteredLedger
          .filter((w) => w.targetId === m.id && w.transferKind === 'admin_fund_master')
          .reduce((s, w) => s + w.amount, 0);
        const fundsReceived = filteredLedger
          .filter((w) => w.targetId === m.id)
          .reduce((s, w) => s + w.amount, 0);
        const fundsTransferredToMaster2 = filteredLedger
          .filter((w) => w.sourceId === m.id && w.transferKind === 'master1_fund_master2')
          .reduce((s, w) => s + w.amount, 0);
        const fundsTransferredToPlayers = filteredLedger
          .filter((w) => w.sourceId === m.id && w.transferKind === 'master_fund_player')
          .reduce((s, w) => s + w.amount, 0);
        const fundsTransferredOut = fundsTransferredToMaster2 + fundsTransferredToPlayers;
        const fundsReturned = filteredLedger
          .filter(
            (w) =>
              (w.sourceId === m.id && w.transferKind === 'admin_withdraw_master') ||
              (w.targetId === m.id &&
                (w.transferKind === 'master_withdraw_player' ||
                  w.transferKind === 'master1_withdraw_master2'))
          )
          .reduce((s, w) => s + w.amount, 0);
        const creditsToMaster = filteredLedger
          .filter((w) => w.targetId === m.id)
          .reduce((s, w) => s + w.amount, 0);
        const debitsFromMaster = filteredLedger
          .filter((w) => w.sourceId === m.id)
          .reduce((s, w) => s + w.amount, 0);
        const pendingTx = scopedTransactions.filter((t) => t.status === 'pending');

        const walletSummary = {
          balance: m.balance,
          fundsReceivedFromAdmin,
          fundsReceived,
          fundsTransferredToMaster2,
          fundsTransferredToPlayers,
          fundsTransferredOut,
          fundsReturned,
          pendingTransactionsCount: pendingTx.length,
          pendingTransactionsAmount: pendingTx.reduce((s, t) => s + t.amount, 0),
          netWalletMovement: creditsToMaster - debitsFromMaster,
        };

        return jsonResponse(req, env, {
          master: sanitizeMaster(m),
          period,
          startDate,
          endDate,
          availableYears,
          summary,
          walletSummary,
          walletLedger: filteredLedger,
          players: sanitizedDirectPlayers,
          subMaster2List,
          masterRequests,
          transactions: scopedTransactions,
          bets: scopedBets,
          activities,
        });
      }

      if (pathname === '/api/master/reports' && req.method === 'GET') {
        const auth = await requireMasterAuth(req, env);
        if (auth instanceof Response) return auth;
        const m = auth.master;

        const rawScope = url.searchParams.get('scope') || 'direct';
        const effectiveScope: 'direct' | 'master2' | 'hierarchy' =
          m.role === 'MASTER_1'
            ? rawScope === 'hierarchy'
              ? 'hierarchy'
              : rawScope === 'master2'
                ? 'master2'
                : 'direct'
            : 'direct';
        const period = url.searchParams.get('period') || 'today';
        const search = (url.searchParams.get('search') || '').trim().toLowerCase();
        const { startDate, endDate } = resolveCambodiaPeriodBounds(
          period,
          url.searchParams.get('startDate'),
          url.searchParams.get('endDate'),
          url.searchParams.get('year'),
          url.searchParams.get('month'),
          url.searchParams.get('day')
        );

        const [allPlayers, allMasters, allBets, history] = await Promise.all([
          getAllPlayers(env.DB),
          getAllMasters(env.DB),
          getAllBets(env.DB),
          getLotteryHistory(env.DB, 500),
        ]);

        const masterNameById = new Map<string, string>();
        for (const ms of allMasters) masterNameById.set(ms.id, ms.username);

        const subM2Ids = new Set<string>();
        if (m.role === 'MASTER_1' && (effectiveScope === 'hierarchy' || effectiveScope === 'master2')) {
          for (const sub of allMasters) {
            if (sub.role === 'MASTER_2' && sub.parentMasterId === m.id) subM2Ids.add(sub.id);
          }
        }

        const scopedPlayersMap = new Map<string, StoredPlayerAccount>();
        for (const p of allPlayers) {
          const isDirect = p.parentMasterId === m.id;
          const isSubM2 = Boolean(p.parentMasterId && subM2Ids.has(p.parentMasterId));
          if (
            (effectiveScope === 'direct' && isDirect) ||
            (effectiveScope === 'master2' && isSubM2) ||
            (effectiveScope === 'hierarchy' && (isDirect || isSubM2))
          ) {
            scopedPlayersMap.set(p.id, p);
          }
        }
        const scopedPlayers = Array.from(scopedPlayersMap.values()).filter((p) => {
          if (!search) return true;
          return (
            p.username.toLowerCase().includes(search) ||
            p.id.toLowerCase().includes(search) ||
            (p.nickname || '').toLowerCase().includes(search)
          );
        });

        const historyByRound = new Map<string, DrawResult>();
        for (const h of history) {
          if (!historyByRound.has(h.roundId)) historyByRound.set(h.roundId, h);
        }

        const statsByPlayer = new Map<
          string,
          {
            totalWagered: number;
            totalWinnings: number;
            ownerProfit: number;
            ownerLoss: number;
            betsCount: number;
            pendingCount: number;
            pendingStake: number;
            voidedCount: number;
          }
        >();
        for (const p of scopedPlayers) {
          statsByPlayer.set(p.id, {
            totalWagered: 0,
            totalWinnings: 0,
            ownerProfit: 0,
            ownerLoss: 0,
            betsCount: 0,
            pendingCount: 0,
            pendingStake: 0,
            voidedCount: 0,
          });
        }

        const seenBetIds = new Set<string>();
        for (const b of allBets) {
          if (!b.playerId || !statsByPlayer.has(b.playerId)) continue;
          if (seenBetIds.has(b.id)) continue;
          seenBetIds.add(b.id);

          const draw = historyByRound.get(b.roundId);
          const ts = b.settledTimestamp || draw?.timestamp || b.placedTimestamp;
          if (!ts || !Number.isFinite(ts)) continue;
          const betDay = formatPhnomPenhDate(ts);
          if (startDate && betDay < startDate) continue;
          if (endDate && betDay > endDate) continue;

          const st = statsByPlayer.get(b.playerId)!;
          const stake = Math.round(Number(b.totalStake) || 0);
          const payout = Math.round(Number(b.totalPayout) || 0);

          if (b.status === 'won' || b.status === 'lost') {
            st.totalWagered += stake;
            st.totalWinnings += payout;
            const betOwnerNet = stake - payout;
            if (betOwnerNet >= 0) st.ownerProfit += betOwnerNet;
            else st.ownerLoss += Math.abs(betOwnerNet);
            st.betsCount += 1;
          } else if (b.status === 'pending') {
            st.pendingCount += 1;
            st.pendingStake += stake;
          } else if (b.status === 'voided' || b.status === 'refunded') {
            st.voidedCount += 1;
          }
        }

        let totalAcceptedWagers = 0;
        let totalPlayerWinnings = 0;
        let totalOwnerProfit = 0;
        let totalOwnerLoss = 0;
        let totalSettledBets = 0;
        let pendingBets = 0;
        let voidedBets = 0;

        const byPlayer = scopedPlayers.map((p) => {
          const st = statsByPlayer.get(p.id)!;
          const playerNet = st.totalWinnings - st.totalWagered;
          const ownerNet = st.totalWagered - st.totalWinnings;
          totalAcceptedWagers += st.totalWagered;
          totalPlayerWinnings += st.totalWinnings;
          totalOwnerProfit += st.ownerProfit;
          totalOwnerLoss += st.ownerLoss;
          totalSettledBets += st.betsCount;
          pendingBets += st.pendingCount;
          voidedBets += st.voidedCount;
          return {
            playerId: p.id,
            username: p.username,
            nickname: p.nickname || p.username,
            parentMasterId: p.parentMasterId || m.id,
            parentMasterUsername: p.parentMasterId ? masterNameById.get(p.parentMasterId) || p.parentMasterId : m.username,
            totalWagered: st.totalWagered,
            totalWinnings: st.totalWinnings,
            playerNetWinLoss: playerNet,
            ownerProfit: st.ownerProfit,
            ownerLoss: st.ownerLoss,
            ownerNetWinLoss: ownerNet,
            betsCount: st.betsCount,
            pendingCount: st.pendingCount,
            voidedCount: st.voidedCount,
            status: p.status,
          };
        });

        return jsonResponse(req, env, {
          scope: effectiveScope,
          period,
          startDate,
          endDate,
          timezone: CAMBODIA_TZ,
          summary: {
            totalPlayers: byPlayer.length,
            totalAcceptedWagers,
            totalPlayerWinnings,
            totalPlayerNetWinLoss: totalPlayerWinnings - totalAcceptedWagers,
            totalSettledWagers: totalAcceptedWagers,
            totalActualPayouts: totalPlayerWinnings,
            ownerProfit: totalOwnerProfit,
            ownerLoss: totalOwnerLoss,
            ownerNetWinLoss: totalAcceptedWagers - totalPlayerWinnings,
            totalSettledBets,
            pendingBets,
            voidedBets,
          },
          byPlayer,
        });
      }

      const masterPlayerReportMatch = pathname.match(/^\/api\/master\/reports\/player\/([^/]+)$/);
      if (masterPlayerReportMatch && req.method === 'GET') {
        const auth = await requireMasterAuth(req, env);
        if (auth instanceof Response) return auth;
        const m = auth.master;
        const targetPlayerId = decodeURIComponent(masterPlayerReportMatch[1]);

        const [allPlayers, allMasters, playerBets, history] = await Promise.all([
          getAllPlayers(env.DB),
          getAllMasters(env.DB),
          env.DB
            .prepare('SELECT * FROM bet_records WHERE player_id = ? ORDER BY COALESCE(settled_timestamp, placed_timestamp, 0) DESC')
            .bind(targetPlayerId)
            .all<Record<string, unknown>>(),
          getLotteryHistory(env.DB, 500),
        ]);

        const targetPlayer = allPlayers.find((p) => p.id === targetPlayerId);
        if (!targetPlayer) {
          return jsonResponse(req, env, { error: 'Player not found.' }, 404);
        }

        const subM2Ids = new Set(
          m.role === 'MASTER_1'
            ? allMasters.filter((sub) => sub.role === 'MASTER_2' && sub.parentMasterId === m.id).map((s) => s.id)
            : []
        );
        const authorized =
          targetPlayer.parentMasterId === m.id ||
          (m.role === 'MASTER_1' && Boolean(targetPlayer.parentMasterId && subM2Ids.has(targetPlayer.parentMasterId)));
        if (!authorized) {
          return jsonResponse(
            req,
            env,
            { error: 'គ្មានសិទ្ធិមើលរបាយការណ៍អ្នកលេងនេះទេ! / Forbidden: Player outside your authorized scope.' },
            403
          );
        }

        const period = url.searchParams.get('period') || 'today';
        const { startDate, endDate } = resolveCambodiaPeriodBounds(
          period,
          url.searchParams.get('startDate'),
          url.searchParams.get('endDate'),
          url.searchParams.get('year'),
          url.searchParams.get('month'),
          url.searchParams.get('day')
        );

        const historyByRound = new Map<string, DrawResult>();
        for (const h of history) {
          if (!historyByRound.has(h.roundId)) historyByRound.set(h.roundId, h);
        }

        let totalWagered = 0;
        let totalWinnings = 0;
        let ownerProfit = 0;
        let ownerLoss = 0;
        let settledCount = 0;
        let pendingCount = 0;
        let voidedCount = 0;

        const details: Array<{
          id: string;
          roundId: string;
          dateTime: string;
          stake: number;
          betDetails: string;
          status: string;
          resultNumber: number | null;
          resultAnimal: string;
          payout: number;
          playerNetWinLoss: number;
          ownerNetWinLoss: number;
        }> = [];

        for (const r of playerBets.results || []) {
          const roundId = String(r.round_id);
          const draw = historyByRound.get(roundId);
          const ts = Number(r.settled_timestamp || draw?.timestamp || r.placed_timestamp || 0);
          if (!ts) continue;
          const betDay = formatPhnomPenhDate(ts);
          if (startDate && betDay < startDate) continue;
          if (endDate && betDay > endDate) continue;

          const status = String(r.status);
          const stake = Math.round(Number(r.total_stake || 0));
          const payout = Math.round(Number(r.total_payout || 0));
          let itemsSummary = '';
          try {
            const parsed = JSON.parse(String(r.bets_json || '[]')) as Array<{ label?: string; amount?: number }>;
            itemsSummary = parsed.map((it) => `${it.label || ''} (${Number(it.amount || 0).toLocaleString()}៛)`).join(', ');
          } catch {
            itemsSummary = '';
          }

          if (status === 'won' || status === 'lost') {
            totalWagered += stake;
            totalWinnings += payout;
            const betOwnerNet = stake - payout;
            if (betOwnerNet >= 0) ownerProfit += betOwnerNet;
            else ownerLoss += Math.abs(betOwnerNet);
            settledCount += 1;
          } else if (status === 'pending') {
            pendingCount += 1;
          } else if (status === 'voided' || status === 'refunded') {
            voidedCount += 1;
          }

          details.push({
            id: String(r.id),
            roundId,
            dateTime: formatPhnomPenhDateTime(ts),
            stake,
            betDetails: itemsSummary,
            status,
            resultNumber: r.result_number != null ? Number(r.result_number) : draw?.number ?? null,
            resultAnimal: draw?.animal || '',
            payout,
            playerNetWinLoss: status === 'won' || status === 'lost' ? payout - stake : 0,
            ownerNetWinLoss: status === 'won' || status === 'lost' ? stake - payout : 0,
          });
        }

        return jsonResponse(req, env, {
          player: {
            id: targetPlayer.id,
            username: targetPlayer.username,
            nickname: targetPlayer.nickname || '',
            status: targetPlayer.status,
            balance: targetPlayer.balance,
            parentMasterId: targetPlayer.parentMasterId,
          },
          period,
          startDate,
          endDate,
          totals: {
            totalWagered,
            totalWinnings,
            playerNetWinLoss: totalWinnings - totalWagered,
            ownerProfit,
            ownerLoss,
            ownerNetWinLoss: totalWagered - totalWinnings,
            settledCount,
            pendingCount,
            voidedCount,
          },
          bets: details,
        });
      }

      if (pathname === '/api/admin/reports/master-owner' && req.method === 'GET') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'reports.view');
        if (permErr) return permErr;

        const period = url.searchParams.get('period') || 'today';
        const playerIdFilter = (url.searchParams.get('playerId') || '').trim();
        const { startDate, endDate } = resolveCambodiaPeriodBounds(
          period,
          url.searchParams.get('startDate'),
          url.searchParams.get('endDate'),
          url.searchParams.get('year'),
          url.searchParams.get('month'),
          url.searchParams.get('day')
        );

        const [allPlayers, allMasters, allBets, history] = await Promise.all([
          getAllPlayers(env.DB),
          getAllMasters(env.DB),
          getAllBets(env.DB),
          getLotteryHistory(env.DB, 500),
        ]);

        const masterById = new Map<string, StoredMasterAccount>();
        for (const ms of allMasters) masterById.set(ms.id, ms);

        const historyByRound = new Map<string, DrawResult>();
        for (const h of history) {
          if (!historyByRound.has(h.roundId)) historyByRound.set(h.roundId, h);
        }

        type OwnerBucket = {
          playersCount: number;
          settledBets: number;
          settledWagers: number;
          actualPayouts: number;
          ownerProfit: number;
          ownerLoss: number;
          ownerNetWinLoss: number;
        };
        const emptyBucket = (): OwnerBucket => ({
          playersCount: 0,
          settledBets: 0,
          settledWagers: 0,
          actualPayouts: 0,
          ownerProfit: 0,
          ownerLoss: 0,
          ownerNetWinLoss: 0,
        });

        const playerStats = new Map<
          string,
          {
            settledBets: number;
            settledWagers: number;
            actualPayouts: number;
            ownerProfit: number;
            ownerLoss: number;
            pendingBets: number;
            voidedBets: number;
          }
        >();
        for (const p of allPlayers) {
          playerStats.set(p.id, {
            settledBets: 0,
            settledWagers: 0,
            actualPayouts: 0,
            ownerProfit: 0,
            ownerLoss: 0,
            pendingBets: 0,
            voidedBets: 0,
          });
        }

        const seenBetIds = new Set<string>();
        for (const b of allBets) {
          if (!b.playerId || !playerStats.has(b.playerId)) continue;
          if (playerIdFilter && playerIdFilter !== 'all' && b.playerId !== playerIdFilter) continue;
          if (seenBetIds.has(b.id)) continue;
          seenBetIds.add(b.id);

          const draw = historyByRound.get(b.roundId);
          const ts = b.settledTimestamp || draw?.timestamp || b.placedTimestamp;
          if (!ts || !Number.isFinite(ts)) continue;
          const betDay = formatPhnomPenhDate(ts);
          if (startDate && betDay < startDate) continue;
          if (endDate && betDay > endDate) continue;

          const st = playerStats.get(b.playerId)!;
          const stake = Math.round(Number(b.totalStake) || 0);
          const payout = Math.round(Number(b.totalPayout) || 0);
          if (b.status === 'won' || b.status === 'lost') {
            st.settledBets += 1;
            st.settledWagers += stake;
            st.actualPayouts += payout;
            const net = stake - payout;
            if (net >= 0) st.ownerProfit += net;
            else st.ownerLoss += Math.abs(net);
          } else if (b.status === 'pending') {
            st.pendingBets += 1;
          } else if (b.status === 'voided' || b.status === 'refunded') {
            st.voidedBets += 1;
          }
        }

        const filteredPlayers =
          playerIdFilter && playerIdFilter !== 'all'
            ? allPlayers.filter((p) => p.id === playerIdFilter)
            : allPlayers;

        const platformSummary = {
          ...emptyBucket(),
          pendingBets: 0,
          voidedBets: 0,
        };

        const m1Buckets = new Map<
          string,
          {
            masterId: string;
            username: string;
            nickname: string;
            direct: OwnerBucket;
            subordinateMaster2: OwnerBucket;
            hierarchyTotal: OwnerBucket;
          }
        >();
        const m2Buckets = new Map<
          string,
          {
            masterId: string;
            username: string;
            nickname: string;
            parentMasterId: string | null;
            parentMasterUsername: string;
            totals: OwnerBucket;
          }
        >();

        for (const ms of allMasters) {
          if (ms.role === 'MASTER_1') {
            m1Buckets.set(ms.id, {
              masterId: ms.id,
              username: ms.username,
              nickname: ms.nickname || ms.username,
              direct: emptyBucket(),
              subordinateMaster2: emptyBucket(),
              hierarchyTotal: emptyBucket(),
            });
          } else if (ms.role === 'MASTER_2') {
            m2Buckets.set(ms.id, {
              masterId: ms.id,
              username: ms.username,
              nickname: ms.nickname || ms.username,
              parentMasterId: ms.parentMasterId,
              parentMasterUsername: ms.parentMasterId
                ? masterById.get(ms.parentMasterId)?.username || ms.parentMasterId
                : 'OWNER ADMIN',
              totals: emptyBucket(),
            });
          }
        }

        const addToBucket = (
          bucket: OwnerBucket,
          st: {
            settledBets: number;
            settledWagers: number;
            actualPayouts: number;
            ownerProfit: number;
            ownerLoss: number;
          }
        ) => {
          bucket.playersCount += 1;
          bucket.settledBets += st.settledBets;
          bucket.settledWagers += st.settledWagers;
          bucket.actualPayouts += st.actualPayouts;
          bucket.ownerProfit += st.ownerProfit;
          bucket.ownerLoss += st.ownerLoss;
          bucket.ownerNetWinLoss = bucket.settledWagers - bucket.actualPayouts;
        };

        const byPlayer = filteredPlayers.map((p) => {
          const st = playerStats.get(p.id)!;
          addToBucket(platformSummary, st);
          platformSummary.pendingBets += st.pendingBets;
          platformSummary.voidedBets += st.voidedBets;

          const parent = p.parentMasterId ? masterById.get(p.parentMasterId) : undefined;
          if (parent?.role === 'MASTER_1') {
            const b1 = m1Buckets.get(parent.id);
            if (b1) {
              addToBucket(b1.direct, st);
              addToBucket(b1.hierarchyTotal, st);
            }
          } else if (parent?.role === 'MASTER_2') {
            const b2 = m2Buckets.get(parent.id);
            if (b2) addToBucket(b2.totals, st);
            if (parent.parentMasterId) {
              const b1 = m1Buckets.get(parent.parentMasterId);
              if (b1) {
                addToBucket(b1.subordinateMaster2, st);
                addToBucket(b1.hierarchyTotal, st);
              }
            }
          }

          return {
            playerId: p.id,
            username: p.username,
            nickname: p.nickname || p.username,
            parentMasterId: p.parentMasterId || null,
            parentMasterUsername: parent ? parent.username : 'Owner Admin',
            parentMasterRole: parent ? parent.role : 'OWNER_ADMIN',
            settledBets: st.settledBets,
            settledWagers: st.settledWagers,
            actualPayouts: st.actualPayouts,
            ownerProfit: st.ownerProfit,
            ownerLoss: st.ownerLoss,
            ownerNetWinLoss: st.settledWagers - st.actualPayouts,
            playerNetWinLoss: st.actualPayouts - st.settledWagers,
          };
        });

        return jsonResponse(req, env, {
          readOnly: true,
          timezone: CAMBODIA_TZ,
          period,
          startDate,
          endDate,
          platformSummary,
          byMaster1: Array.from(m1Buckets.values()),
          byMaster2: Array.from(m2Buckets.values()),
          byPlayer,
        });
      }

      if (pathname === '/api/master/results' && req.method === 'GET') {
        const auth = await requireMasterAuth(req, env);
        if (auth instanceof Response) return auth;

        const period = url.searchParams.get('period') || 'today';
        const roundSearch = (url.searchParams.get('roundId') || '').trim().toLowerCase();
        const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const limit = Math.min(100, Math.max(5, parseInt(url.searchParams.get('limit') || '20', 10) || 20));
        const { startDate, endDate } = resolveCambodiaPeriodBounds(
          period,
          url.searchParams.get('startDate'),
          url.searchParams.get('endDate'),
          url.searchParams.get('year'),
          url.searchParams.get('month'),
          url.searchParams.get('day')
        );

        const allHistory = await getLotteryHistory(env.DB, 500);
        const filtered = allHistory
          .filter((h) => {
            const dKey = formatPhnomPenhDate(h.timestamp);
            if (startDate && dKey < startDate) return false;
            if (endDate && dKey > endDate) return false;
            if (roundSearch && !h.roundId.toLowerCase().includes(roundSearch)) return false;
            return true;
          })
          .map((h) => ({
            roundId: h.roundId,
            roundIndex: h.roundIndex,
            date: formatPhnomPenhDate(h.timestamp),
            time: h.time,
            lotteryType: 'Lottery #12 (12 Animals)',
            number: h.number,
            animal: h.animal,
            color: h.color,
            size: h.size,
            parity: h.parity,
            status: 'settled',
          }));

        const total = filtered.length;
        const startIdx = (page - 1) * limit;
        return jsonResponse(req, env, {
          readOnly: true,
          timezone: CAMBODIA_TZ,
          period,
          startDate,
          endDate,
          total,
          page,
          limit,
          results: filtered.slice(startIdx, startIdx + limit),
        });
      }

      if (pathname === '/api/master/players' && req.method === 'POST') {
        const auth = await requireMasterAuth(req, env);
        if (auth instanceof Response) return auth;
        const m = auth.master;

        const body = await readJsonBody<{
          suffix?: string;
          username?: string;
          nickname?: string;
          password?: string;
          status?: string;
          displayName?: string;
          phone?: string;
        }>(req);

        const resolvedName = resolveSubordinateUsername(m.usernamePrefix, body.suffix, body.username);
        if (!resolvedName.ok) {
          return jsonResponse(req, env, { error: resolvedName.error, code: 'INVALID_USERNAME_PREFIX' }, 400);
        }
        const cleanUsername = resolvedName.username;
        const rawPassword = String(body.password || '');
        if (!rawPassword || rawPassword.length < 6) {
          return jsonResponse(
            req,
            env,
            { error: 'ពាក្យសម្ងាត់ត្រូវមានយ៉ាងតិច ៦ តួអក្សរ! / Password must be at least 6 characters.' },
            400
          );
        }

        const [pExists, aExists, mExists] = await Promise.all([
          env.DB.prepare('SELECT id FROM players WHERE LOWER(username) = LOWER(?)').bind(cleanUsername).first(),
          env.DB.prepare('SELECT id FROM admins WHERE LOWER(username) = LOWER(?)').bind(cleanUsername).first(),
          env.DB.prepare('SELECT id FROM masters WHERE LOWER(username) = LOWER(?)').bind(cleanUsername).first(),
        ]);
        if (pExists || aExists || mExists) {
          return jsonResponse(
            req,
            env,
            { error: 'ឈ្មោះអ្នកប្រើប្រាស់នេះមានរួចហើយ! / Username is already taken.' },
            409
          );
        }

        const newId = await getNextPlayerId(env.DB);
        const playerStatus = body.status === 'disabled' ? 'disabled' : 'active';
        const nickname = String(body.nickname || '').trim();
        const displayName = nickname || String(body.displayName || cleanUsername).trim();
        const phone = String(body.phone || '').trim() || '—';
        const createdAt = formatNowTimestamp();

        // Hierarchy is strictly derived from the authenticated Master session
        await env.DB.prepare(
          `INSERT INTO players (
             id, username, nickname, display_name, phone, password_hash, status, balance, bets_count_7d,
             created_at, last_login, session_version,
             parent_master_id, parent_master_role, created_by_id, created_by_role, created_by_username
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, NULL, 1, ?, ?, ?, ?, ?)`
        )
          .bind(
            newId,
            cleanUsername,
            nickname || null,
            displayName,
            phone,
            hashPassword(rawPassword),
            playerStatus,
            createdAt,
            m.id,
            m.role,
            m.id,
            m.role,
            m.username
          )
          .run();

        const newPlayer: StoredPlayerAccount = {
          id: newId,
          username: cleanUsername,
          nickname,
          displayName,
          phone,
          passwordHash: '',
          status: playerStatus,
          balance: 0,
          betsCount7d: 0,
          createdAt,
          lastLogin: null,
          sessionVersion: 1,
          parentMasterId: m.id,
          parentMasterRole: m.role,
          createdById: m.id,
          createdByRole: m.role,
          createdByUsername: m.username,
        };

        const audit = await addAuditLog(env.DB, {
          actorId: m.id,
          actorUsername: m.username,
          actorRole: m.role,
          action: 'MASTER_CREATE_PLAYER',
          targetId: newId,
          targetName: cleanUsername,
          details: `Master (${m.role}) ${m.username} created player ${cleanUsername} (${newId}) [Status: ${playerStatus}]`,
          ip: getClientIp(req),
        });

        const sanitized = await sanitizePlayer(env.DB, newPlayer);
        const balances = await getPlayerBalancesMap(env.DB);
        await broadcastToRoom(env, {
          scope: 'admin',
          adminMsg: { type: 'PLAYER_UPDATED', playerId: newId, player: sanitized, playerBalances: balances },
        });
        await broadcastToRoom(env, { scope: 'admin', adminMsg: { type: 'AUDIT_LOG_ADDED', auditLog: audit } });

        return jsonResponse(
          req,
          env,
          {
            success: true,
            player: sanitized,
            message: `បង្កើតគណនីអ្នកលេង ${cleanUsername} (${newId}) ដោយជោគជ័យ!`,
          },
          201
        );
      }

      const masterPlayerMatch = pathname.match(/^\/api\/master\/players\/([^/]+)\/(status|password|nickname)$/);
      if (masterPlayerMatch && req.method === 'POST') {
        const auth = await requireMasterAuth(req, env);
        if (auth instanceof Response) return auth;
        const m = auth.master;
        const targetId = decodeURIComponent(masterPlayerMatch[1]);
        const action = masterPlayerMatch[2];

        const pRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?')
          .bind(targetId)
          .first<Record<string, unknown>>();
        if (!pRow) {
          return jsonResponse(req, env, { error: 'Player not found.' }, 404);
        }
        if (String(pRow.parent_master_id || '') !== m.id) {
          return jsonResponse(
            req,
            env,
            { error: 'គ្មានសិទ្ធិគ្រប់គ្រងអ្នកលេងរបស់ Master ផ្សេងទេ! / Forbidden: Player belongs to another scope.' },
            403
          );
        }

        const body = await readJsonBody<{ status?: string; password?: string; nickname?: string }>(req);
        if (action === 'nickname') {
          const nextNickname = String(body.nickname || '').trim().slice(0, 40);
          await env.DB.prepare('UPDATE players SET nickname = ?, display_name = ? WHERE id = ?')
            .bind(nextNickname || null, nextNickname || String(pRow.username), targetId)
            .run();
          await addAuditLog(env.DB, {
            actorId: m.id,
            actorUsername: m.username,
            actorRole: m.role,
            action: 'MASTER_UPDATE_PLAYER_NICKNAME',
            targetId,
            targetName: String(pRow.username),
            details: `Master ${m.username} updated nickname for ${String(pRow.username)}`,
            ip: getClientIp(req),
          });
          return jsonResponse(req, env, { success: true, nickname: nextNickname });
        }
        if (action === 'status') {
          const nextStatus = body.status === 'disabled' ? 'disabled' : 'active';
          const nextSessionVer = Number(pRow.session_version || 1) + (nextStatus === 'disabled' ? 1 : 0);
          await env.DB.batch([
            env.DB.prepare('UPDATE players SET status = ?, session_version = ? WHERE id = ?').bind(
              nextStatus,
              nextSessionVer,
              targetId
            ),
            ...(nextStatus === 'disabled'
              ? [env.DB.prepare('DELETE FROM sessions WHERE account_id = ?').bind(targetId)]
              : []),
          ]);
          await addAuditLog(env.DB, {
            actorId: m.id,
            actorUsername: m.username,
            actorRole: m.role,
            action: 'MASTER_UPDATE_PLAYER_STATUS',
            targetId,
            targetName: String(pRow.username),
            details: `Master ${m.username} set status of ${String(pRow.username)} to ${nextStatus}`,
            ip: getClientIp(req),
          });
          return jsonResponse(req, env, { success: true, status: nextStatus });
        }

        const newPass = String(body.password || '');
        if (newPass.length < 6) {
          return jsonResponse(req, env, { error: 'Password must be at least 6 characters.' }, 400);
        }
        const nextVer = Number(pRow.session_version || 1) + 1;
        await env.DB.batch([
          env.DB.prepare('UPDATE players SET password_hash = ?, session_version = ? WHERE id = ?').bind(
            hashPassword(newPass),
            nextVer,
            targetId
          ),
          env.DB.prepare('DELETE FROM sessions WHERE account_id = ?').bind(targetId),
        ]);
        await addAuditLog(env.DB, {
          actorId: m.id,
          actorUsername: m.username,
          actorRole: m.role,
          action: 'MASTER_RESET_PLAYER_PASSWORD',
          targetId,
          targetName: String(pRow.username),
          details: `Master ${m.username} reset password for ${String(pRow.username)}`,
          ip: getClientIp(req),
        });
        return jsonResponse(req, env, { success: true });
      }

      if (pathname === '/api/master/master2-requests' && req.method === 'POST') {
        const auth = await requireMasterAuth(req, env);
        if (auth instanceof Response) return auth;
        const m = auth.master;
        if (m.role !== 'MASTER_1') {
          return jsonResponse(
            req,
            env,
            { error: 'មានតែ Master 1 ប៉ុណ្ណោះដែលអាចស្នើសុំបង្កើត Master 2 បាន! / Forbidden: Master 1 role required.' },
            403
          );
        }

        const body = await readJsonBody<{
          suffix?: string;
          targetUsername?: string;
          displayName?: string;
          initialPassword?: string;
          note?: string;
        }>(req);
        const resolvedTarget = resolveSubordinateUsername(
          m.usernamePrefix,
          body.suffix,
          body.targetUsername
        );
        if (!resolvedTarget.ok) {
          return jsonResponse(req, env, { error: resolvedTarget.error, code: 'INVALID_USERNAME_PREFIX' }, 400);
        }
        const cleanTarget = resolvedTarget.username;
        const displayName = String(body.displayName || cleanTarget).trim();
        const note = String(body.note || '').trim();
        const rawInitialPass = String(body.initialPassword || '');
        if (rawInitialPass && rawInitialPass.length < 6) {
          return jsonResponse(req, env, { error: 'Initial password must be at least 6 characters.' }, 400);
        }
        const initialPasswordHash = rawInitialPass ? hashPassword(rawInitialPass) : null;

        const [pExists, aExists, mExists] = await Promise.all([
          env.DB.prepare('SELECT id FROM players WHERE LOWER(username) = LOWER(?)').bind(cleanTarget).first(),
          env.DB.prepare('SELECT id FROM admins WHERE LOWER(username) = LOWER(?)').bind(cleanTarget).first(),
          env.DB.prepare('SELECT id FROM masters WHERE LOWER(username) = LOWER(?)').bind(cleanTarget).first(),
        ]);
        if (pExists || aExists || mExists) {
          return jsonResponse(req, env, { error: 'Username already exists.' }, 409);
        }

        const reqId = `MREQ-${Date.now()}-${generateSecureToken(2).toUpperCase()}`;
        const createdAt = formatNowTimestamp();
        await env.DB.prepare(
          `INSERT INTO master_requests (id, requested_by_master_id, requested_by_username, target_username, display_name, note, status, created_at, initial_password_hash)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
        )
          .bind(reqId, m.id, m.username, cleanTarget, displayName, note, createdAt, initialPasswordHash)
          .run();

        await addAuditLog(env.DB, {
          actorId: m.id,
          actorUsername: m.username,
          actorRole: m.role,
          action: 'REQUEST_MASTER_2',
          targetId: reqId,
          targetName: cleanTarget,
          details: `Master 1 ${m.username} requested Master 2 account ${cleanTarget}`,
          ip: getClientIp(req),
        });

        return jsonResponse(req, env, { success: true, requestId: reqId, targetUsername: cleanTarget }, 201);
      }

      if (pathname === '/api/master/master2' && req.method === 'POST') {
        const auth = await requireMasterAuth(req, env);
        if (auth instanceof Response) return auth;
        const m = auth.master;
        if (m.role !== 'MASTER_1') {
          return jsonResponse(
            req,
            env,
            { error: 'មានតែ Master 1 ប៉ុណ្ណោះដែលអាចបង្កើត Master 2 បាន! / Forbidden: Master 1 role required.' },
            403
          );
        }

        const body = await readJsonBody<{
          suffix?: string;
          username?: string;
          nickname?: string;
          displayName?: string;
          password?: string;
          note?: string;
        }>(req);

        const resolvedTarget = resolveSubordinateUsername(
          m.usernamePrefix,
          body.suffix,
          body.username
        );
        if (!resolvedTarget.ok) {
          return jsonResponse(req, env, { error: resolvedTarget.error, code: 'INVALID_USERNAME_PREFIX' }, 400);
        }
        const cleanTarget = resolvedTarget.username;
        const rawPassword = String(body.password || '');
        if (rawPassword.length < 6) {
          return jsonResponse(
            req,
            env,
            { error: 'ពាក្យសម្ងាត់ត្រូវមានយ៉ាងតិច ៦ តួអក្សរ! / Password must be at least 6 characters.' },
            400
          );
        }

        const [pExists, aExists, mExists, rExists] = await Promise.all([
          env.DB.prepare('SELECT id FROM players WHERE LOWER(username) = LOWER(?)').bind(cleanTarget).first(),
          env.DB.prepare('SELECT id FROM admins WHERE LOWER(username) = LOWER(?)').bind(cleanTarget).first(),
          env.DB.prepare('SELECT id FROM masters WHERE LOWER(username) = LOWER(?)').bind(cleanTarget).first(),
          env.DB
            .prepare("SELECT id FROM master_requests WHERE LOWER(target_username) = LOWER(?) AND status = 'pending'")
            .bind(cleanTarget)
            .first(),
        ]);
        if (pExists || aExists || mExists || rExists) {
          return jsonResponse(
            req,
            env,
            { error: 'ឈ្មោះអ្នកប្រើប្រាស់នេះមានរួចហើយ! / Username already exists.' },
            409
          );
        }

        const nickname = String(body.nickname || '').trim().slice(0, 40);
        const displayName = nickname || String(body.displayName || cleanTarget).trim();
        const createdAt = formatNowTimestamp();

        if (!m.canCreateMaster2) {
          const reqId = `MREQ-${Date.now()}-${generateSecureToken(2).toUpperCase()}`;
          await env.DB.prepare(
            `INSERT INTO master_requests (id, requested_by_master_id, requested_by_username, target_username, display_name, note, status, created_at, initial_password_hash)
             VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
          )
            .bind(
              reqId,
              m.id,
              m.username,
              cleanTarget,
              displayName,
              String(body.note || '').trim(),
              createdAt,
              hashPassword(rawPassword)
            )
            .run();
          await addAuditLog(env.DB, {
            actorId: m.id,
            actorUsername: m.username,
            actorRole: m.role,
            action: 'REQUEST_MASTER_2',
            targetId: reqId,
            targetName: cleanTarget,
            details: `Master 1 ${m.username} requested Master 2 ${cleanTarget} (pending Admin approval)`,
            ip: getClientIp(req),
          });
          return jsonResponse(
            req,
            env,
            {
              success: true,
              mode: 'pending_approval',
              requestId: reqId,
              targetUsername: cleanTarget,
              message:
                'ការបង្កើតផ្ទាល់ត្រូវបានកំណត់ដោយ Admin — សំណើត្រូវបានផ្ញើទៅ Owner Admin ដើម្បីអនុម័ត! / Direct creation requires Admin approval; request submitted.',
            },
            202
          );
        }

        const newId = await getNextMasterId(env.DB, 'MASTER_2');
        await env.DB.prepare(
          `INSERT INTO masters (id, username, nickname, username_prefix, display_name, role, parent_master_id, created_by_id, created_by_username, password_hash, status, balance, must_change_password, can_create_master2, created_at, last_login, session_version)
           VALUES (?, ?, ?, ?, ?, 'MASTER_2', ?, ?, ?, ?, 'active', 0, 0, 0, ?, NULL, 1)`
        )
          .bind(
            newId,
            cleanTarget,
            nickname || null,
            cleanTarget,
            displayName,
            m.id,
            m.id,
            m.username,
            hashPassword(rawPassword),
            createdAt
          )
          .run();

        const createdMaster: StoredMasterAccount = {
          id: newId,
          username: cleanTarget,
          nickname,
          usernamePrefix: cleanTarget,
          displayName,
          role: 'MASTER_2',
          parentMasterId: m.id,
          createdById: m.id,
          createdByUsername: m.username,
          passwordHash: '',
          status: 'active',
          balance: 0,
          mustChangePassword: false,
          canCreateMaster2: false,
          createdAt,
          lastLogin: null,
          sessionVersion: 1,
        };

        await addAuditLog(env.DB, {
          actorId: m.id,
          actorUsername: m.username,
          actorRole: m.role,
          action: 'MASTER1_CREATE_MASTER2',
          targetId: newId,
          targetName: cleanTarget,
          details: `Master 1 ${m.username} created active Master 2 ${cleanTarget} (${newId})`,
          ip: getClientIp(req),
        });

        return jsonResponse(
          req,
          env,
          {
            success: true,
            mode: 'created_active',
            master: sanitizeMaster(createdMaster),
            message: `បង្កើតគណនី Master 2 ${cleanTarget} (${newId}) ដោយជោគជ័យ!`,
          },
          201
        );
      }

      if (
        (pathname === '/api/auth/master/change-password' || pathname === '/api/master/profile/password') &&
        req.method === 'POST'
      ) {
        const auth = await requireMasterAuth(req, env);
        if (auth instanceof Response) return auth;
        const m = auth.master;

        const rateKey = `master-pw-change:${m.id}:${getClientIp(req)}`;
        if (!(await checkRateLimit(env.DB, rateKey, 10, 5 * 60 * 1000))) {
          return jsonResponse(
            req,
            env,
            {
              error:
                'ព្យាយាមប្តូរពាក្យសម្ងាត់ខុសច្រើនដងពេក! / Too many failed password attempts. Please wait 5 minutes.',
            },
            429
          );
        }

        const body = await readJsonBody<{
          currentPassword?: string;
          newPassword?: string;
          confirmPassword?: string;
        }>(req);
        const currentPass = String(body.currentPassword || '');
        const newPass = String(body.newPassword || '');
        const confirmPass = body.confirmPassword !== undefined ? String(body.confirmPassword) : undefined;

        if (!currentPass) {
          return jsonResponse(
            req,
            env,
            { error: 'សូមបញ្ចូលពាក្យសម្ងាត់បច្ចុប្បន្ន! / Current password is required.' },
            400
          );
        }
        if (!verifyPassword(currentPass, m.passwordHash)) {
          return jsonResponse(
            req,
            env,
            { error: 'ពាក្យសម្ងាត់បច្ចុប្បន្នមិនត្រឹមត្រូវទេ! / Current password is incorrect.' },
            400
          );
        }
        if (newPass.length < 6) {
          return jsonResponse(
            req,
            env,
            { error: 'ពាក្យសម្ងាត់ថ្មីត្រូវមានយ៉ាងតិច ៦ តួអក្សរ! / New password must be at least 6 characters.' },
            400
          );
        }
        if (confirmPass !== undefined && confirmPass !== newPass) {
          return jsonResponse(
            req,
            env,
            { error: 'ពាក្យសម្ងាត់បញ្ជាក់មិនត្រូវគ្នាទេ! / Confirm password does not match.' },
            400
          );
        }

        await clearRateLimit(env.DB, rateKey);
        const nextVersion = m.sessionVersion + 1;
        await env.DB.batch([
          env.DB.prepare(
            'UPDATE masters SET password_hash = ?, must_change_password = 0, session_version = ? WHERE id = ?'
          ).bind(hashPassword(newPass), nextVersion, m.id),
          env.DB.prepare('DELETE FROM sessions WHERE account_id = ? AND token != ?').bind(
            m.id,
            auth.sessionToken
          ),
          env.DB.prepare('UPDATE sessions SET session_version = ? WHERE token = ?').bind(
            nextVersion,
            auth.sessionToken
          ),
        ]);

        await addAuditLog(env.DB, {
          actorId: m.id,
          actorUsername: m.username,
          actorRole: m.role,
          action: 'MASTER_CHANGE_PASSWORD',
          targetId: m.id,
          targetName: m.username,
          details: `Master ${m.username} changed own password (other sessions invalidated)`,
          ip: getClientIp(req),
        });
        return jsonResponse(req, env, {
          success: true,
          message: 'ផ្លាស់ប្តូរពាក្យសម្ងាត់បានជោគជ័យ! / Password changed successfully.',
        });
      }

      if (
        (pathname === '/api/master/profile/username' ||
          pathname === '/api/auth/master/username' ||
          pathname === '/api/master/username') &&
        (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH')
      ) {
        const auth = await requireMasterAuth(req, env);
        if (auth instanceof Response) return auth;
        return jsonResponse(
          req,
          env,
          {
            error:
              'ឈ្មោះគណនី Master ត្រូវបានចាក់សោ (Locked) និងគ្រប់គ្រងដោយ Owner Admin តែប៉ុណ្ណោះ! / Master usernames are locked and controlled by Owner Admin.',
            code: 'USERNAME_LOCKED',
          },
          403
        );
      }

      if (pathname === '/api/master/wallet/transfer' && req.method === 'POST') {
        const auth = await requireMasterAuth(req, env);
        if (auth instanceof Response) return auth;
        const m = auth.master;

        const body = await readJsonBody<{
          targetType?: 'player' | 'master2';
          targetId?: string;
          direction?: 'deposit' | 'withdraw';
          amount?: number;
          referenceId?: string;
          note?: string;
        }>(req);

        const targetType = body.targetType === 'master2' ? 'master2' : 'player';
        const direction = body.direction === 'withdraw' ? 'withdraw' : 'deposit';
        const targetId = String(body.targetId || '').trim();
        const numericAmount = Math.round(Number(body.amount || 0));

        if (!targetId || !Number.isFinite(numericAmount) || numericAmount <= 0) {
          return jsonResponse(req, env, { error: 'Invalid targetId or positive amount.' }, 400);
        }

        if (targetType === 'master2' && m.role !== 'MASTER_1') {
          return jsonResponse(
            req,
            env,
            { error: 'មានតែ Master 1 ប៉ុណ្ណោះដែលអាចផ្ទេរប្រាក់ទៅ Master 2 បាន! / Forbidden: Master 1 required.' },
            403
          );
        }

        const nowMs = Date.now();
        const cleanRefId =
          typeof body.referenceId === 'string' && body.referenceId.trim().length > 0
            ? body.referenceId.trim()
            : `WREF-${formatPhnomPenhDate(nowMs).replace(/-/g, '')}-${generateSecureToken(3).toUpperCase()}`;

        const dupRef = await env.DB.prepare('SELECT id FROM wallet_ledger WHERE reference_id = ?')
          .bind(cleanRefId)
          .first();
        if (dupRef) {
          return jsonResponse(
            req,
            env,
            { error: 'Duplicate transaction reference rejected.', code: 'DUPLICATE_TRANSACTION' },
            409
          );
        }

        const ledgerId = `wl-${nowMs}-${generateSecureToken(3)}`;
        const dateStr = formatPhnomPenhDateTime(nowMs);
        const note = String(body.note || '').trim();

        if (targetType === 'master2') {
          const subRow = await env.DB.prepare('SELECT * FROM masters WHERE id = ?')
            .bind(targetId)
            .first<Record<string, unknown>>();
          if (!subRow) {
            return jsonResponse(req, env, { error: 'Target Master 2 not found.' }, 404);
          }
          const subMaster = mapMasterRow(subRow);
          if (subMaster.role !== 'MASTER_2' || subMaster.parentMasterId !== m.id) {
            return jsonResponse(
              req,
              env,
              { error: 'Forbidden: Target Master 2 does not belong to your hierarchy.' },
              403
            );
          }
          if (subMaster.status !== 'active') {
            return jsonResponse(
              req,
              env,
              { error: 'គណនី Master 2 នេះមិនសកម្មទេ (Disabled/Pending) មិនអាចផ្ទេរប្រាក់បានទេ! / Target Master 2 is not active.' },
              400
            );
          }

          if (direction === 'deposit') {
            if (m.balance < numericAmount) {
              return jsonResponse(
                req,
                env,
                { error: 'សមតុល្យកាបូប Master 1 មិនគ្រប់គ្រាន់ទេ! / Insufficient Master 1 wallet balance.' },
                400
              );
            }
            const debitRes = await env.DB.prepare(
              'UPDATE masters SET balance = balance - ? WHERE id = ? AND balance >= ?'
            )
              .bind(numericAmount, m.id, numericAmount)
              .run();
            if (!debitRes.meta?.changes) {
              return jsonResponse(req, env, { error: 'Insufficient Master 1 wallet balance.' }, 400);
            }
            await env.DB.batch([
              env.DB.prepare('UPDATE masters SET balance = balance + ? WHERE id = ?').bind(
                numericAmount,
                subMaster.id
              ),
              env.DB.prepare(
                `INSERT INTO wallet_ledger (id, reference_id, transfer_kind, operator_id, operator_username, operator_role, source_type, source_id, source_username, target_type, target_id, target_username, amount, source_balance_before, source_balance_after, target_balance_before, target_balance_after, note, status, timestamp, date_string)
                 VALUES (?, ?, 'master1_fund_master2', ?, ?, ?, 'MASTER', ?, ?, 'MASTER', ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`
              ).bind(
                ledgerId,
                cleanRefId,
                m.id,
                m.username,
                m.role,
                m.id,
                m.username,
                subMaster.id,
                subMaster.username,
                numericAmount,
                m.balance,
                m.balance - numericAmount,
                subMaster.balance,
                subMaster.balance + numericAmount,
                note,
                nowMs,
                dateStr
              ),
            ]);
          } else {
            if (subMaster.balance < numericAmount) {
              return jsonResponse(
                req,
                env,
                { error: 'សមតុល្យ Master 2 មិនគ្រប់គ្រាន់ទេ! / Insufficient Master 2 wallet balance.' },
                400
              );
            }
            const debitRes = await env.DB.prepare(
              'UPDATE masters SET balance = balance - ? WHERE id = ? AND balance >= ?'
            )
              .bind(numericAmount, subMaster.id, numericAmount)
              .run();
            if (!debitRes.meta?.changes) {
              return jsonResponse(req, env, { error: 'Insufficient Master 2 wallet balance.' }, 400);
            }
            await env.DB.batch([
              env.DB.prepare('UPDATE masters SET balance = balance + ? WHERE id = ?').bind(
                numericAmount,
                m.id
              ),
              env.DB.prepare(
                `INSERT INTO wallet_ledger (id, reference_id, transfer_kind, operator_id, operator_username, operator_role, source_type, source_id, source_username, target_type, target_id, target_username, amount, source_balance_before, source_balance_after, target_balance_before, target_balance_after, note, status, timestamp, date_string)
                 VALUES (?, ?, 'master1_withdraw_master2', ?, ?, ?, 'MASTER', ?, ?, 'MASTER', ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`
              ).bind(
                ledgerId,
                cleanRefId,
                m.id,
                m.username,
                m.role,
                subMaster.id,
                subMaster.username,
                m.id,
                m.username,
                numericAmount,
                subMaster.balance,
                subMaster.balance - numericAmount,
                m.balance,
                m.balance + numericAmount,
                note,
                nowMs,
                dateStr
              ),
            ]);
          }

          await addAuditLog(env.DB, {
            actorId: m.id,
            actorUsername: m.username,
            actorRole: m.role,
            action: direction === 'deposit' ? 'MASTER1_FUND_MASTER2' : 'MASTER1_WITHDRAW_MASTER2',
            targetId: subMaster.id,
            targetName: subMaster.username,
            details: `Master 1 ${m.username} ${direction} ${numericAmount.toLocaleString()}៛ (${subMaster.username}) [${cleanRefId}]`,
            ip: getClientIp(req),
          });

          const [updatedM1, updatedM2] = await Promise.all([
            env.DB.prepare('SELECT balance FROM masters WHERE id = ?').bind(m.id).first<{ balance: number }>(),
            env.DB.prepare('SELECT balance FROM masters WHERE id = ?').bind(subMaster.id).first<{ balance: number }>(),
          ]);

          return jsonResponse(
            req,
            env,
            {
              success: true,
              referenceId: cleanRefId,
              masterBalance: Math.round(Number(updatedM1?.balance || 0)),
              targetBalance: Math.round(Number(updatedM2?.balance || 0)),
            },
            201
          );
        }

        // targetType === 'player'
        const pRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?')
          .bind(targetId)
          .first<Record<string, unknown>>();
        if (!pRow) {
          return jsonResponse(req, env, { error: 'Player not found.' }, 404);
        }
        if (String(pRow.parent_master_id || '') !== m.id) {
          return jsonResponse(
            req,
            env,
            { error: 'គ្មានសិទ្ធិផ្ទេរប្រាក់សម្រាប់អ្នកលេងរបស់ Master ផ្សេងទេ! / Forbidden: Player belongs to another scope.' },
            403
          );
        }

        const pBalance = Math.round(Number(pRow.balance || 0));
        const pUsername = String(pRow.username);

        if (direction === 'deposit') {
          if (m.balance < numericAmount) {
            return jsonResponse(
              req,
              env,
              { error: 'សមតុល្យកាបូប Master មិនគ្រប់គ្រាន់ទេ! / Insufficient Master wallet balance.' },
              400
            );
          }
          const debitRes = await env.DB.prepare(
            'UPDATE masters SET balance = balance - ? WHERE id = ? AND balance >= ?'
          )
            .bind(numericAmount, m.id, numericAmount)
            .run();
          if (!debitRes.meta?.changes) {
            return jsonResponse(req, env, { error: 'Insufficient Master wallet balance.' }, 400);
          }
          await env.DB.batch([
            env.DB.prepare('UPDATE players SET balance = balance + ? WHERE id = ?').bind(
              numericAmount,
              targetId
            ),
            env.DB.prepare(
              `INSERT INTO wallet_ledger (id, reference_id, transfer_kind, operator_id, operator_username, operator_role, source_type, source_id, source_username, target_type, target_id, target_username, amount, source_balance_before, source_balance_after, target_balance_before, target_balance_after, note, status, timestamp, date_string)
               VALUES (?, ?, 'master_fund_player', ?, ?, ?, 'MASTER', ?, ?, 'PLAYER', ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`
            ).bind(
              ledgerId,
              cleanRefId,
              m.id,
              m.username,
              m.role,
              m.id,
              m.username,
              targetId,
              pUsername,
              numericAmount,
              m.balance,
              m.balance - numericAmount,
              pBalance,
              pBalance + numericAmount,
              note,
              nowMs,
              dateStr
            ),
          ]);
        } else {
          if (pBalance < numericAmount) {
            return jsonResponse(
              req,
              env,
              { error: 'សមតុល្យអ្នកលេងមិនគ្រប់គ្រាន់ទេ! / Insufficient player balance.' },
              400
            );
          }
          const debitRes = await env.DB.prepare(
            'UPDATE players SET balance = balance - ? WHERE id = ? AND balance >= ?'
          )
            .bind(numericAmount, targetId, numericAmount)
            .run();
          if (!debitRes.meta?.changes) {
            return jsonResponse(req, env, { error: 'Insufficient player balance.' }, 400);
          }
          await env.DB.batch([
            env.DB.prepare('UPDATE masters SET balance = balance + ? WHERE id = ?').bind(
              numericAmount,
              m.id
            ),
            env.DB.prepare(
              `INSERT INTO wallet_ledger (id, reference_id, transfer_kind, operator_id, operator_username, operator_role, source_type, source_id, source_username, target_type, target_id, target_username, amount, source_balance_before, source_balance_after, target_balance_before, target_balance_after, note, status, timestamp, date_string)
               VALUES (?, ?, 'master_withdraw_player', ?, ?, ?, 'PLAYER', ?, ?, 'MASTER', ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`
            ).bind(
              ledgerId,
              cleanRefId,
              m.id,
              m.username,
              m.role,
              targetId,
              pUsername,
              m.id,
              m.username,
              numericAmount,
              pBalance,
              pBalance - numericAmount,
              m.balance,
              m.balance + numericAmount,
              note,
              nowMs,
              dateStr
            ),
          ]);
        }

        const [updatedMaster, updatedPlayer, balances] = await Promise.all([
          env.DB.prepare('SELECT balance FROM masters WHERE id = ?').bind(m.id).first<{ balance: number }>(),
          env.DB.prepare('SELECT balance FROM players WHERE id = ?').bind(targetId).first<{ balance: number }>(),
          getPlayerBalancesMap(env.DB),
        ]);

        const audit = await addAuditLog(env.DB, {
          actorId: m.id,
          actorUsername: m.username,
          actorRole: m.role,
          action: direction === 'deposit' ? 'MASTER_FUND_PLAYER' : 'MASTER_WITHDRAW_PLAYER',
          targetId,
          targetName: pUsername,
          details: `${m.role} ${m.username} ${direction} ${numericAmount.toLocaleString()}៛ (${pUsername}) [${cleanRefId}]`,
          ip: getClientIp(req),
        });

        await broadcastToRoom(env, {
          scope: 'player_and_admins',
          targetPlayerId: targetId,
          playerMsg: { type: 'BALANCE_UPDATED', balance: Math.round(Number(updatedPlayer?.balance || 0)) },
          adminMsg: { type: 'AUDIT_LOG_ADDED', auditLog: audit, playerBalances: balances },
        });

        return jsonResponse(
          req,
          env,
          {
            success: true,
            referenceId: cleanRefId,
            masterBalance: Math.round(Number(updatedMaster?.balance || 0)),
            targetBalance: Math.round(Number(updatedPlayer?.balance || 0)),
          },
          201
        );
      }

      if (pathname === '/api/master/transactions' && req.method === 'POST') {
        const auth = await requireMasterAuth(req, env);
        if (auth instanceof Response) return auth;
        const m = auth.master;

        const body = await readJsonBody<{
          playerId?: string;
          type?: 'deposit' | 'withdrawal';
          amount?: number;
          method?: string;
          referenceId?: string;
          note?: string;
        }>(req);

        const targetPlayerId = String(body.playerId || '').trim();
        const txType = body.type === 'withdrawal' ? 'withdrawal' : body.type === 'deposit' ? 'deposit' : null;
        const numericAmount = Math.round(Number(body.amount || 0));

        if (!targetPlayerId || !txType || !Number.isFinite(numericAmount) || numericAmount <= 0) {
          return jsonResponse(req, env, { error: 'Invalid playerId, transaction type, or positive amount.' }, 400);
        }

        const pRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?')
          .bind(targetPlayerId)
          .first<Record<string, unknown>>();
        if (!pRow) {
          return jsonResponse(req, env, { error: 'Player not found.' }, 404);
        }
        if (String(pRow.parent_master_id || '') !== m.id) {
          return jsonResponse(
            req,
            env,
            { error: 'គ្មានសិទ្ធិធ្វើប្រតិបត្តិការសម្រាប់អ្នកលេងរបស់ Master ផ្សេងទេ! / Forbidden: Player belongs to another Master.' },
            403
          );
        }

        const currentBalance = Math.round(Number(pRow.balance || 0));
        if (txType === 'deposit' && m.balance < numericAmount) {
          return jsonResponse(
            req,
            env,
            { error: 'សមតុល្យកាបូប Master មិនគ្រប់គ្រាន់ទេ! / Insufficient Master wallet balance.' },
            400
          );
        }
        if (txType === 'withdrawal' && currentBalance < numericAmount) {
          return jsonResponse(
            req,
            env,
            { error: 'សមតុល្យអ្នកលេងមិនគ្រប់គ្រាន់សម្រាប់ការដកប្រាក់ទេ! / Insufficient player balance for withdrawal.' },
            400
          );
        }

        const nowMs = Date.now();
        const cleanRefId =
          typeof body.referenceId === 'string' && body.referenceId.trim().length > 0
            ? body.referenceId.trim()
            : `MREF-${formatPhnomPenhDate(nowMs).replace(/-/g, '')}-${generateSecureToken(3).toUpperCase()}`;

        const [dupByRef, dupRapid] = await Promise.all([
          env.DB.prepare('SELECT id FROM transactions WHERE reference_id = ?').bind(cleanRefId).first(),
          env.DB.prepare(
            `SELECT id FROM transactions
             WHERE player_id = ? AND admin_username = ? AND type = ? AND amount = ? AND ABS(? - timestamp) < 5000`
          )
            .bind(targetPlayerId, m.username, txType, numericAmount, nowMs)
            .first(),
        ]);

        if (dupByRef || dupRapid) {
          return jsonResponse(
            req,
            env,
            {
              error: 'ប្រតិបត្តិការស្ទួនត្រូវបានរារាំង! / Duplicate transaction reference rejected.',
              code: 'DUPLICATE_TRANSACTION',
            },
            409
          );
        }

        const txId = `tx-${nowMs}-${generateSecureToken(2)}`;
        const method = String(body.method || 'ABA Bank');
        const note = String(body.note || `Master ${m.role} (${m.username})`).trim();
        const timeStr = formatShortTime(nowMs);
        const dateStr = formatPhnomPenhDateTime(nowMs);

        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO wallet_ledger (id, reference_id, transfer_kind, operator_id, operator_username, operator_role, source_type, source_id, source_username, target_type, target_id, target_username, amount, source_balance_before, source_balance_after, target_balance_before, target_balance_after, note, status, timestamp, date_string)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`
          ).bind(
            `wl-${txId}`,
            cleanRefId,
            txType === 'deposit' ? 'master_fund_player' : 'master_withdraw_player',
            m.id,
            m.username,
            m.role,
            txType === 'deposit' ? 'MASTER' : 'PLAYER',
            txType === 'deposit' ? m.id : targetPlayerId,
            txType === 'deposit' ? m.username : String(pRow.username),
            txType === 'deposit' ? 'PLAYER' : 'MASTER',
            txType === 'deposit' ? targetPlayerId : m.id,
            txType === 'deposit' ? String(pRow.username) : m.username,
            numericAmount,
            txType === 'deposit' ? m.balance : currentBalance,
            txType === 'deposit' ? m.balance - numericAmount : currentBalance - numericAmount,
            txType === 'deposit' ? currentBalance : m.balance,
            txType === 'deposit' ? currentBalance + numericAmount : m.balance + numericAmount,
            note,
            nowMs,
            dateStr
          ),
          txType === 'deposit'
            ? env.DB.prepare('UPDATE masters SET balance = balance - ? WHERE id = ? AND balance >= ?').bind(
                numericAmount,
                m.id,
                numericAmount
              )
            : env.DB.prepare('UPDATE masters SET balance = balance + ? WHERE id = ?').bind(numericAmount, m.id),
          txType === 'deposit'
            ? env.DB.prepare('UPDATE players SET balance = balance + ? WHERE id = ?').bind(numericAmount, targetPlayerId)
            : env.DB.prepare('UPDATE players SET balance = balance - ? WHERE id = ? AND balance >= ?').bind(
                numericAmount,
                targetPlayerId,
                numericAmount
              ),
        ]);

        const updatedPlayer = await env.DB.prepare('SELECT balance FROM players WHERE id = ?')
          .bind(targetPlayerId)
          .first<{ balance: number }>();

        const audit = await addAuditLog(env.DB, {
          actorId: m.id,
          actorUsername: m.username,
          actorRole: m.role,
          action: 'MASTER_TRANSACTION',
          targetId: targetPlayerId,
          targetName: String(pRow.username),
          details: `${m.role} ${m.username} ${txType} ${numericAmount.toLocaleString()}៛ for ${String(pRow.username)} (${cleanRefId})`,
          ip: getClientIp(req),
        });

        const balances = await getPlayerBalancesMap(env.DB);
        await broadcastToRoom(env, {
          scope: 'player_and_admins',
          targetPlayerId,
          playerMsg: { type: 'BALANCE_UPDATED', balance: Math.round(Number(updatedPlayer?.balance || 0)) },
          adminMsg: { type: 'AUDIT_LOG_ADDED', auditLog: audit, playerBalances: balances },
        });

        return jsonResponse(
          req,
          env,
          {
            success: true,
            transactionId: txId,
            referenceId: cleanRefId,
            newBalance: Math.round(Number(updatedPlayer?.balance || 0)),
          },
          201
        );
      }

      // ========================================================
      // ADMIN PANEL REST API
      // ========================================================

      if (pathname === '/api/admin/overview' && req.method === 'GET') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;

        const [players, allMasters, allBets, transactions, history, settings, roomState, auditRows, masterReqRows, walletLedger] = await Promise.all([
          getAllPlayers(env.DB),
          getAllMasters(env.DB),
          getAllBets(env.DB),
          getAllTransactions(env.DB),
          getLotteryHistory(env.DB),
          getPlatformSettings(env.DB),
          getRoomState(env),
          env.DB.prepare('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 20').all<Record<string, unknown>>(),
          env.DB
            .prepare('SELECT * FROM master_requests ORDER BY created_at DESC LIMIT 50')
            .all<Record<string, unknown>>()
            .catch(() => ({ results: [] as Record<string, unknown>[] })),
          getWalletLedger(env.DB, undefined, 150),
        ]);

        const totalPlayers = players.length;
        const activePlayers = players.filter((p) => p.status === 'active').length;
        const disabledPlayers = players.filter((p) => p.status === 'disabled').length;
        const totalBetTurnover = allBets.reduce((s, b) => s + b.totalStake, 0);
        const totalBetPayout = allBets.reduce((s, b) => s + b.totalPayout, 0);
        const approvedTxTotal = transactions.filter((t) => t.status === 'approved').reduce((s, t) => s + t.amount, 0);

        const dayLabels = ['Nov 12', 'Nov 13', 'Nov 14', 'Nov 15', 'Nov 16', 'Nov 17', 'Nov 18'];
        const bettingActivity7d = dayLabels.map((day, idx) => {
          const isToday = idx === dayLabels.length - 1;
          const dayBets = isToday ? allBets : [];
          const dayRiel = dayBets.reduce((s, b) => s + (b.totalStake || 0), 0);
          return {
            day,
            totalRiel: dayRiel,
            totalUsd: Math.round((dayRiel / 4000) * 100) / 100,
            betsCount: dayBets.length,
          };
        });

        const ownerLottery12Report = computeOwnerLottery12Report({
          history,
          allBets,
          players,
          currentRoundIndex: roomState.currentRoundIndex,
          period: 'all',
          roundId: 'all',
        });

        const sanitizedPlayers = await Promise.all(players.map((p) => sanitizePlayer(env.DB, p)));
        const recentActivities = (auditRows.results || []).map((r) => ({
          id: String(r.id),
          timestamp: Number(r.timestamp),
          timeString: String(r.time_string),
          actorId: String(r.actor_id),
          actorUsername: String(r.actor_username),
          actorRole: String(r.actor_role),
          action: String(r.action),
          targetId: r.target_id ? String(r.target_id) : undefined,
          targetName: r.target_name ? String(r.target_name) : undefined,
          details: String(r.details),
          ip: r.ip ? String(r.ip) : undefined,
        }));

        return jsonResponse(req, env, {
          metrics: {
            totalPlayers,
            activePlayers,
            disabledPlayers,
            currentRoundId: `2004#${roomState.currentRoundIndex}`,
            currentRoundIndex: roomState.currentRoundIndex,
            currentRoundTime: roomState.currentRoundTime,
            countdown: roomState.countdown,
            isRevealing: roomState.isRevealing,
            isRoundPaused: roomState.isRoundPaused,
            forcedWinningNumber: roomState.forcedWinningNumber,
            totalBetsCount: allBets.length,
            totalBetTurnoverRiel: totalBetTurnover,
            totalBetPayoutRiel: totalBetPayout,
            approvedTransactionsRiel: approvedTxTotal,
            connectedClients: roomState.connectedClients,
            serverDateTime: ownerLottery12Report.serverDateTime,
            timezone: CAMBODIA_TZ,
          },
          ownerLottery12Report,
          bettingActivity7d,
          systemHealth: {
            server: 'Online',
            database: 'D1 Online',
            gameService: roomState.isRoundPaused ? 'Paused' : 'Online',
            wsConnections: roomState.connectedClients,
            uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
          },
          recentActivities,
          players: sanitizedPlayers,
          masters: allMasters.map(sanitizeMaster),
          walletLedger,
          masterRequests: (masterReqRows.results || []).map((r) => ({
            id: String(r.id),
            requestedByMasterId: String(r.requested_by_master_id),
            requestedByUsername: String(r.requested_by_username),
            targetUsername: String(r.target_username),
            displayName: String(r.display_name),
            note: String(r.note || ''),
            status: String(r.status),
            createdAt: String(r.created_at),
            resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
            resolvedBy: r.resolved_by ? String(r.resolved_by) : null,
          })),
          recentBets: allBets,
          transactions,
          history,
          platformSettings: settings,
        });
      }

      if (pathname === '/api/admin/masters' && req.method === 'GET') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const [allMasters, reqRows] = await Promise.all([
          getAllMasters(env.DB),
          env.DB
            .prepare('SELECT * FROM master_requests ORDER BY created_at DESC LIMIT 50')
            .all<Record<string, unknown>>()
            .catch(() => ({ results: [] as Record<string, unknown>[] })),
        ]);
        return jsonResponse(req, env, {
          masters: allMasters.map(sanitizeMaster),
          masterRequests: (reqRows.results || []).map((r) => ({
            id: String(r.id),
            requestedByMasterId: String(r.requested_by_master_id),
            requestedByUsername: String(r.requested_by_username),
            targetUsername: String(r.target_username),
            displayName: String(r.display_name),
            note: String(r.note || ''),
            status: String(r.status),
            createdAt: String(r.created_at),
            resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
            resolvedBy: r.resolved_by ? String(r.resolved_by) : null,
          })),
        });
      }

      if (pathname === '/api/admin/masters' && req.method === 'POST') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'users.manage');
        if (permErr) return permErr;

        const body = await readJsonBody<{
          username?: string;
          suffix?: string;
          password?: string;
          displayName?: string;
          nickname?: string;
          role?: MasterRole;
          parentMasterId?: string | null;
          status?: string;
          mustChangePassword?: boolean;
          requestId?: string;
        }>(req);

        const role: MasterRole = body.role === 'MASTER_1' ? 'MASTER_1' : 'MASTER_2';
        let rawPassword = String(body.password || '');
        let requestRow: Record<string, unknown> | null = null;
        if (body.requestId) {
          requestRow = await env.DB.prepare('SELECT * FROM master_requests WHERE id = ?')
            .bind(String(body.requestId))
            .first<Record<string, unknown>>();
        }

        let parentMasterId: string | null = null;
        let parentPrefix = '';
        if (role === 'MASTER_2' && body.parentMasterId) {
          const parentRow = await env.DB.prepare(
            "SELECT * FROM masters WHERE id = ? AND role = 'MASTER_1'"
          )
            .bind(String(body.parentMasterId))
            .first<Record<string, unknown>>();
          if (!parentRow) {
            return jsonResponse(req, env, { error: 'Parent Master 1 not found.' }, 400);
          }
          parentMasterId = String(parentRow.id);
          parentPrefix = parentRow.username_prefix
            ? String(parentRow.username_prefix)
            : String(parentRow.username).toLowerCase();
        }

        let cleanUsername = String(body.username || '').trim();
        if (role === 'MASTER_2' && parentMasterId && (body.suffix || cleanUsername)) {
          const resolved = resolveSubordinateUsername(parentPrefix, body.suffix, cleanUsername || undefined);
          if (!resolved.ok) {
            return jsonResponse(req, env, { error: resolved.error, code: 'INVALID_USERNAME_PREFIX' }, 400);
          }
          cleanUsername = resolved.username;
        } else if (!cleanUsername || cleanUsername.length < 3 || !/^[a-zA-Z0-9_.-]+$/.test(cleanUsername)) {
          return jsonResponse(
            req,
            env,
            { error: 'Username must be at least 3 alphanumeric characters.' },
            400
          );
        }

        const storedRequestHash = requestRow?.initial_password_hash
          ? String(requestRow.initial_password_hash)
          : '';
        if (!rawPassword && !storedRequestHash) {
          return jsonResponse(req, env, { error: 'Password must be at least 6 characters.' }, 400);
        }
        if (rawPassword && rawPassword.length < 6) {
          return jsonResponse(req, env, { error: 'Password must be at least 6 characters.' }, 400);
        }
        const finalPasswordHash = rawPassword ? hashPassword(rawPassword) : storedRequestHash;
        const usernamePrefix = role === 'MASTER_1' ? cleanUsername.toLowerCase() : cleanUsername;
        const mustChangePassword = body.mustChangePassword ? 1 : 0;

        const [pExists, aExists, mExists] = await Promise.all([
          env.DB.prepare('SELECT id FROM players WHERE LOWER(username) = LOWER(?)').bind(cleanUsername).first(),
          env.DB.prepare('SELECT id FROM admins WHERE LOWER(username) = LOWER(?)').bind(cleanUsername).first(),
          env.DB.prepare('SELECT id FROM masters WHERE LOWER(username) = LOWER(?)').bind(cleanUsername).first(),
        ]);
        if (pExists || aExists || mExists) {
          return jsonResponse(req, env, { error: 'Username is already taken.' }, 409);
        }

        const newId = await getNextMasterId(env.DB, role);
        const masterStatus = body.status === 'disabled' ? 'disabled' : 'active';
        const cleanNickname = String(body.nickname ?? '').trim().slice(0, 64);
        const displayName = String(body.displayName || cleanNickname || cleanUsername).trim();
        const createdAt = formatNowTimestamp();

        const stmts: D1PreparedStatement[] = [
          env.DB.prepare(
            `INSERT INTO masters (id, username, username_prefix, display_name, nickname, role, parent_master_id, created_by_id, created_by_username, password_hash, status, balance, must_change_password, can_create_master2, created_at, last_login, session_version)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, 1)`
          ).bind(
            newId,
            cleanUsername,
            usernamePrefix,
            displayName,
            cleanNickname || null,
            role,
            parentMasterId,
            auth.admin.id,
            auth.admin.username,
            finalPasswordHash,
            masterStatus,
            mustChangePassword,
            role === 'MASTER_1' ? 1 : 0,
            createdAt
          ),
        ];

        if (body.requestId) {
          stmts.push(
            env.DB.prepare(
              "UPDATE master_requests SET status = 'approved', resolved_at = ?, resolved_by = ? WHERE id = ?"
            ).bind(createdAt, auth.admin.username, String(body.requestId))
          );
        }

        await env.DB.batch(stmts);

        const createdMaster: StoredMasterAccount = {
          id: newId,
          username: cleanUsername,
          usernamePrefix,
          displayName,
          nickname: cleanNickname || undefined,
          role,
          parentMasterId,
          createdById: auth.admin.id,
          createdByUsername: auth.admin.username,
          passwordHash: '',
          status: masterStatus,
          balance: 0,
          mustChangePassword: Boolean(mustChangePassword),
          canCreateMaster2: role === 'MASTER_1',
          createdAt,
          lastLogin: null,
          sessionVersion: 1,
        };

        await addAuditLog(env.DB, {
          actorId: auth.admin.id,
          actorUsername: auth.admin.username,
          actorRole: auth.admin.role,
          action: 'CREATE_MASTER',
          targetId: newId,
          targetName: cleanUsername,
          details: `Admin ${auth.admin.username} created ${role} ${cleanUsername} (${newId})${
            parentMasterId ? ` under ${parentMasterId}` : ''
          }`,
          ip: getClientIp(req),
        });

        return jsonResponse(req, env, { success: true, master: sanitizeMaster(createdMaster) }, 201);
      }

      const adminMasterActionMatch = pathname.match(
        /^\/api\/admin\/masters\/([^/]+)\/(status|password|assign|wallet|permission|nickname)$/
      );
      if (adminMasterActionMatch && req.method === 'POST') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'users.manage');
        if (permErr) return permErr;

        const targetId = decodeURIComponent(adminMasterActionMatch[1]);
        const action = adminMasterActionMatch[2];
        const mRow = await env.DB.prepare('SELECT * FROM masters WHERE id = ?')
          .bind(targetId)
          .first<Record<string, unknown>>();
        if (!mRow) {
          return jsonResponse(req, env, { error: 'Master account not found.' }, 404);
        }

        const body = await readJsonBody<{
          status?: string;
          password?: string;
          mustChangePassword?: boolean;
          canCreateMaster2?: boolean;
          parentMasterId?: string | null;
          type?: 'deposit' | 'withdraw';
          amount?: number;
          referenceId?: string;
          note?: string;
          nickname?: string;
        }>(req);

        if (action === 'nickname') {
          const cleanNickname = String(body.nickname ?? '').trim().slice(0, 64);
          const nextDisplay = cleanNickname || String(mRow.username);
          await env.DB.prepare('UPDATE masters SET nickname = ?, display_name = ? WHERE id = ?')
            .bind(cleanNickname || null, nextDisplay, targetId)
            .run();
          await addAuditLog(env.DB, {
            actorId: auth.admin.id,
            actorUsername: auth.admin.username,
            actorRole: auth.admin.role,
            action: 'ADMIN_UPDATE_MASTER_NICKNAME',
            targetId,
            targetName: String(mRow.username),
            details: `Admin ${auth.admin.username} updated nickname for ${String(mRow.username)} to "${cleanNickname || '(cleared)'}"`,
            ip: getClientIp(req),
          });
          return jsonResponse(req, env, {
            success: true,
            nickname: cleanNickname || String(mRow.username),
          });
        }

        if (action === 'permission') {
          if (String(mRow.role) !== 'MASTER_1') {
            return jsonResponse(req, env, { error: 'Only Master 1 has direct Master 2 creation permission.' }, 400);
          }
          const allow = body.canCreateMaster2 ? 1 : 0;
          await env.DB.prepare('UPDATE masters SET can_create_master2 = ? WHERE id = ?')
            .bind(allow, targetId)
            .run();
          await addAuditLog(env.DB, {
            actorId: auth.admin.id,
            actorUsername: auth.admin.username,
            actorRole: auth.admin.role,
            action: 'ADMIN_UPDATE_MASTER_PERMISSION',
            targetId,
            targetName: String(mRow.username),
            details: `Admin ${auth.admin.username} set canCreateMaster2=${Boolean(allow)} on ${String(mRow.username)}`,
            ip: getClientIp(req),
          });
          return jsonResponse(req, env, { success: true, canCreateMaster2: Boolean(allow) });
        }

        if (action === 'wallet') {
          const txType = body.type === 'withdraw' ? 'withdraw' : body.type === 'deposit' ? 'deposit' : null;
          const numericAmount = Math.round(Number(body.amount || 0));
          if (!txType || !Number.isFinite(numericAmount) || numericAmount <= 0) {
            return jsonResponse(req, env, { error: 'Invalid wallet action or positive amount.' }, 400);
          }

          const masterObj = mapMasterRow(mRow);
          const nowMs = Date.now();
          const cleanRefId =
            typeof body.referenceId === 'string' && body.referenceId.trim().length > 0
              ? body.referenceId.trim()
              : `AREF-${formatPhnomPenhDate(nowMs).replace(/-/g, '')}-${generateSecureToken(3).toUpperCase()}`;

          const dupRef = await env.DB.prepare('SELECT id FROM wallet_ledger WHERE reference_id = ?')
            .bind(cleanRefId)
            .first();
          if (dupRef) {
            return jsonResponse(
              req,
              env,
              { error: 'Duplicate transaction reference rejected.', code: 'DUPLICATE_TRANSACTION' },
              409
            );
          }

          if (txType === 'withdraw' && masterObj.balance < numericAmount) {
            return jsonResponse(
              req,
              env,
              { error: 'សមតុល្យ Master មិនគ្រប់គ្រាន់ទេ! / Insufficient Master wallet balance.' },
              400
            );
          }

          const ledgerId = `wl-${nowMs}-${generateSecureToken(3)}`;
          const dateStr = formatPhnomPenhDateTime(nowMs);
          const note = String(body.note || `Admin ${txType}`).trim();

          if (txType === 'withdraw') {
            const debitRes = await env.DB.prepare(
              'UPDATE masters SET balance = balance - ? WHERE id = ? AND balance >= ?'
            )
              .bind(numericAmount, targetId, numericAmount)
              .run();
            if (!debitRes.meta?.changes) {
              return jsonResponse(req, env, { error: 'Insufficient Master wallet balance.' }, 400);
            }
            await env.DB.prepare(
              `INSERT INTO wallet_ledger (id, reference_id, transfer_kind, operator_id, operator_username, operator_role, source_type, source_id, source_username, target_type, target_id, target_username, amount, source_balance_before, source_balance_after, target_balance_before, target_balance_after, note, status, timestamp, date_string)
               VALUES (?, ?, 'admin_withdraw_master', ?, ?, ?, 'MASTER', ?, ?, 'ADMIN_TREASURY', ?, ?, ?, ?, ?, NULL, NULL, ?, 'completed', ?, ?)`
            )
              .bind(
                ledgerId,
                cleanRefId,
                auth.admin.id,
                auth.admin.username,
                auth.admin.role,
                masterObj.id,
                masterObj.username,
                auth.admin.id,
                auth.admin.username,
                numericAmount,
                masterObj.balance,
                masterObj.balance - numericAmount,
                note,
                nowMs,
                dateStr
              )
              .run();
          } else {
            await env.DB.batch([
              env.DB.prepare('UPDATE masters SET balance = balance + ? WHERE id = ?').bind(
                numericAmount,
                targetId
              ),
              env.DB.prepare(
                `INSERT INTO wallet_ledger (id, reference_id, transfer_kind, operator_id, operator_username, operator_role, source_type, source_id, source_username, target_type, target_id, target_username, amount, source_balance_before, source_balance_after, target_balance_before, target_balance_after, note, status, timestamp, date_string)
                 VALUES (?, ?, 'admin_fund_master', ?, ?, ?, 'ADMIN_TREASURY', ?, ?, 'MASTER', ?, ?, ?, NULL, NULL, ?, ?, ?, 'completed', ?, ?)`
              ).bind(
                ledgerId,
                cleanRefId,
                auth.admin.id,
                auth.admin.username,
                auth.admin.role,
                auth.admin.id,
                auth.admin.username,
                masterObj.id,
                masterObj.username,
                numericAmount,
                masterObj.balance,
                masterObj.balance + numericAmount,
                note,
                nowMs,
                dateStr
              ),
            ]);
          }

          const updated = await env.DB.prepare('SELECT balance FROM masters WHERE id = ?')
            .bind(targetId)
            .first<{ balance: number }>();

          await addAuditLog(env.DB, {
            actorId: auth.admin.id,
            actorUsername: auth.admin.username,
            actorRole: auth.admin.role,
            action: txType === 'deposit' ? 'ADMIN_FUND_MASTER' : 'ADMIN_WITHDRAW_MASTER',
            targetId,
            targetName: masterObj.username,
            details: `Admin ${auth.admin.username} ${txType} ${numericAmount.toLocaleString()}៛ for ${masterObj.role} ${masterObj.username} [${cleanRefId}]`,
            ip: getClientIp(req),
          });

          return jsonResponse(
            req,
            env,
            {
              success: true,
              referenceId: cleanRefId,
              newBalance: Math.round(Number(updated?.balance || 0)),
            },
            201
          );
        }

        if (action === 'status') {
          const nextStatus = body.status === 'disabled' ? 'disabled' : 'active';
          const nextVer = Number(mRow.session_version || 1) + (nextStatus === 'disabled' ? 1 : 0);
          await env.DB.batch([
            env.DB.prepare('UPDATE masters SET status = ?, session_version = ? WHERE id = ?').bind(
              nextStatus,
              nextVer,
              targetId
            ),
            ...(nextStatus === 'disabled'
              ? [env.DB.prepare('DELETE FROM sessions WHERE account_id = ?').bind(targetId)]
              : []),
          ]);
          await addAuditLog(env.DB, {
            actorId: auth.admin.id,
            actorUsername: auth.admin.username,
            actorRole: auth.admin.role,
            action: 'ADMIN_UPDATE_MASTER_STATUS',
            targetId,
            targetName: String(mRow.username),
            details: `Admin ${auth.admin.username} set ${String(mRow.username)} status to ${nextStatus}`,
            ip: getClientIp(req),
          });
          return jsonResponse(req, env, { success: true, status: nextStatus });
        }

        if (action === 'password') {
          const newPass = String(body.password || '');
          if (newPass.length < 6) {
            return jsonResponse(req, env, { error: 'Password must be at least 6 characters.' }, 400);
          }
          const nextVer = Number(mRow.session_version || 1) + 1;
          const mustChange = body.mustChangePassword ? 1 : 0;
          await env.DB.batch([
            env.DB.prepare('UPDATE masters SET password_hash = ?, must_change_password = ?, session_version = ? WHERE id = ?').bind(
              hashPassword(newPass),
              mustChange,
              nextVer,
              targetId
            ),
            env.DB.prepare('DELETE FROM sessions WHERE account_id = ?').bind(targetId),
          ]);
          await addAuditLog(env.DB, {
            actorId: auth.admin.id,
            actorUsername: auth.admin.username,
            actorRole: auth.admin.role,
            action: 'ADMIN_RESET_MASTER_PASSWORD',
            targetId,
            targetName: String(mRow.username),
            details: `Admin ${auth.admin.username} reset password for Master ${String(mRow.username)}`,
            ip: getClientIp(req),
          });
          return jsonResponse(req, env, { success: true });
        }

        // assign Master 2 to Master 1
        if (String(mRow.role) !== 'MASTER_2') {
          return jsonResponse(req, env, { error: 'Only Master 2 accounts can be assigned to a Master 1.' }, 400);
        }
        const nextParent = body.parentMasterId ? String(body.parentMasterId) : null;
        if (nextParent) {
          const p = await env.DB.prepare("SELECT id FROM masters WHERE id = ? AND role = 'MASTER_1'")
            .bind(nextParent)
            .first();
          if (!p) {
            return jsonResponse(req, env, { error: 'Target Master 1 not found.' }, 400);
          }
        }
        await env.DB.prepare('UPDATE masters SET parent_master_id = ? WHERE id = ?')
          .bind(nextParent, targetId)
          .run();
        return jsonResponse(req, env, { success: true, parentMasterId: nextParent });
      }

      if (pathname === '/api/admin/players' && req.method === 'GET') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;

        const search = (url.searchParams.get('search') || '').trim().toLowerCase();
        const statusFilter = (url.searchParams.get('status') || 'all').toLowerCase();
        const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit') || '10', 10) || 10));

        const players = await getAllPlayers(env.DB);
        const filtered = players.filter((p) => {
          const matchSearch =
            !search ||
            p.username.toLowerCase().includes(search) ||
            p.id.toLowerCase().includes(search) ||
            p.displayName.toLowerCase().includes(search) ||
            p.phone.toLowerCase().includes(search);
          const matchStatus = statusFilter === 'all' || p.status.toLowerCase() === statusFilter;
          return matchSearch && matchStatus;
        });

        const total = filtered.length;
        const totalPages = Math.max(1, Math.ceil(total / limit));
        const startIndex = (page - 1) * limit;
        const paginated = await Promise.all(
          filtered.slice(startIndex, startIndex + limit).map((p) => sanitizePlayer(env.DB, p))
        );

        return jsonResponse(req, env, {
          players: paginated,
          total,
          page,
          limit,
          totalPages,
          summary: {
            total: players.length,
            active: players.filter((p) => p.status === 'active').length,
            disabled: players.filter((p) => p.status === 'disabled').length,
          },
        });
      }

      if (pathname === '/api/admin/players/check-username' && req.method === 'GET') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;

        const username = (url.searchParams.get('username') || '').trim();
        const excludeId = (url.searchParams.get('excludeId') || '').trim();
        if (!username || username.length < 3) {
          return jsonResponse(req, env, { available: false, reason: 'Username must be at least 3 characters' });
        }

        const [pRow, aRow] = await Promise.all([
          env.DB.prepare('SELECT id FROM players WHERE LOWER(username) = LOWER(?) AND id != ?')
            .bind(username, excludeId)
            .first(),
          env.DB.prepare('SELECT id FROM admins WHERE LOWER(username) = LOWER(?)').bind(username).first(),
        ]);

        return jsonResponse(req, env, { available: !pRow && !aRow, username });
      }

      if (pathname === '/api/admin/players' && req.method === 'POST') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'users.manage');
        if (permErr) return permErr;

        const body = await readJsonBody<{
          username?: string;
          password?: string;
          status?: string;
          displayName?: string;
          nickname?: string;
          phone?: string;
        }>(req);

        const cleanUsername = String(body.username || '').trim();
        const rawPassword = String(body.password || '');

        if (!cleanUsername || cleanUsername.length < 3 || !/^[a-zA-Z0-9_.-]+$/.test(cleanUsername)) {
          return jsonResponse(
            req,
            env,
            {
              error:
                'ឈ្មោះអ្នកប្រើប្រាស់ត្រូវមានយ៉ាងតិច ៣ តួអក្សរ (អក្សរ និងលេខ)! / Username must be at least 3 alphanumeric characters.',
            },
            400
          );
        }
        if (!rawPassword || rawPassword.length < 6) {
          return jsonResponse(
            req,
            env,
            { error: 'ពាក្យសម្ងាត់ត្រូវមានយ៉ាងតិច ៦ តួអក្សរ! / Password must be at least 6 characters.' },
            400
          );
        }

        const [pExists, aExists, mExists] = await Promise.all([
          env.DB.prepare('SELECT id FROM players WHERE LOWER(username) = LOWER(?)').bind(cleanUsername).first(),
          env.DB.prepare('SELECT id FROM admins WHERE LOWER(username) = LOWER(?)').bind(cleanUsername).first(),
          env.DB.prepare('SELECT id FROM masters WHERE LOWER(username) = LOWER(?)').bind(cleanUsername).first(),
        ]);
        if (pExists || aExists || mExists) {
          return jsonResponse(
            req,
            env,
            { error: 'ឈ្មោះអ្នកប្រើប្រាស់នេះមានរួចហើយ! / Username is already taken.' },
            409
          );
        }

        const newId = await getNextPlayerId(env.DB);
        const playerStatus = body.status === 'disabled' ? 'disabled' : 'active';
        const cleanNickname = String(body.nickname ?? '').trim().slice(0, 64);
        const displayName = String(body.displayName || cleanNickname || cleanUsername).trim();
        const phone = String(body.phone || '').trim() || '—';
        const createdAt = formatNowTimestamp();

        await env.DB.prepare(
          `INSERT INTO players (
             id, username, display_name, nickname, phone, password_hash, status, balance, bets_count_7d,
             created_at, last_login, session_version,
             parent_master_id, parent_master_role, created_by_id, created_by_role, created_by_username
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, NULL, 1, NULL, NULL, ?, ?, ?)`
        )
          .bind(
            newId,
            cleanUsername,
            displayName,
            cleanNickname || null,
            phone,
            hashPassword(rawPassword),
            playerStatus,
            createdAt,
            auth.admin.id,
            auth.admin.role,
            auth.admin.username
          )
          .run();

        const newPlayer: StoredPlayerAccount = {
          id: newId,
          username: cleanUsername,
          displayName,
          nickname: cleanNickname || undefined,
          phone,
          passwordHash: '',
          status: playerStatus,
          balance: 0,
          betsCount7d: 0,
          createdAt,
          lastLogin: null,
          sessionVersion: 1,
          parentMasterId: null,
          parentMasterRole: null,
          createdById: auth.admin.id,
          createdByRole: auth.admin.role,
          createdByUsername: auth.admin.username,
        };

        const audit = await addAuditLog(env.DB, {
          actorId: auth.admin.id,
          actorUsername: auth.admin.username,
          actorRole: auth.admin.role,
          action: 'CREATE_PLAYER',
          targetId: newId,
          targetName: cleanUsername,
          details: `បង្កើតគណនីអ្នកលេងថ្មី: ${cleanUsername} (${newId}) [Status: ${playerStatus}]`,
          ip: getClientIp(req),
        });

        const sanitized = await sanitizePlayer(env.DB, newPlayer);
        const balances = await getPlayerBalancesMap(env.DB);
        await broadcastToRoom(env, {
          scope: 'player_and_admins',
          targetPlayerId: newId,
          playerMsg: { type: 'PLAYER_UPDATED', playerId: newId, player: sanitized },
          adminMsg: { type: 'PLAYER_UPDATED', playerId: newId, player: sanitized, playerBalances: balances },
        });
        await broadcastToRoom(env, { scope: 'admin', adminMsg: { type: 'AUDIT_LOG_ADDED', auditLog: audit } });

        return jsonResponse(
          req,
          env,
          {
            success: true,
            player: sanitized,
            message: `បង្កើតគណនីអ្នកលេង ${cleanUsername} (${newId}) ដោយជោគជ័យ!`,
          },
          201
        );
      }

      // Single player routes: /api/admin/players/:id[/action]
      const playerRouteMatch = pathname.match(/^\/api\/admin\/players\/([^/]+)(?:\/(username|password|status|revoke-sessions|nickname))?$/);
      if (playerRouteMatch) {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;

        const targetId = decodeURIComponent(playerRouteMatch[1]);
        const subAction = playerRouteMatch[2];

        if (!subAction && req.method === 'GET') {
          const pRow = await env.DB.prepare('SELECT * FROM players WHERE id = ? OR LOWER(username) = LOWER(?)')
            .bind(targetId, targetId)
            .first<Record<string, unknown>>();
          if (!pRow) {
            return jsonResponse(req, env, { error: 'រកមិនឃើញគណនីអ្នកលេង! / Player not found' }, 404);
          }
          const player: StoredPlayerAccount = {
            id: String(pRow.id),
            username: String(pRow.username),
            displayName: String(pRow.display_name),
            phone: String(pRow.phone || '—'),
            passwordHash: String(pRow.password_hash),
            status: String(pRow.status) === 'disabled' ? 'disabled' : 'active',
            balance: Math.round(Number(pRow.balance || 0)),
            betsCount7d: Number(pRow.bets_count_7d || 0),
            createdAt: String(pRow.created_at),
            lastLogin: pRow.last_login ? String(pRow.last_login) : null,
            sessionVersion: Number(pRow.session_version || 1),
          };
          const [bets, transactions, sanitized] = await Promise.all([
            getPlayerBets(env.DB, player),
            getPlayerTransactions(env.DB, player),
            sanitizePlayer(env.DB, player),
          ]);
          return jsonResponse(req, env, { player: sanitized, bets, transactions });
        }

        if (!subAction && req.method === 'DELETE') {
          const permErr = requirePermission(req, env, auth.admin, 'users.manage');
          if (permErr) return permErr;

          const pRow = await env.DB.prepare('SELECT id, username FROM players WHERE id = ?')
            .bind(targetId)
            .first<{ id: string; username: string }>();
          if (!pRow) {
            return jsonResponse(req, env, { error: 'Player not found' }, 404);
          }
          await revokeSessionsForAccount(env, pRow.id);
          await env.DB.batch([
            env.DB.prepare('DELETE FROM players WHERE id = ?').bind(pRow.id),
            env.DB.prepare('DELETE FROM transactions WHERE player_id = ? OR user_name = ?').bind(pRow.id, pRow.username),
            env.DB.prepare('DELETE FROM audit_logs WHERE target_id = ? OR actor_id = ?').bind(pRow.id, pRow.id),
          ]);
          return jsonResponse(req, env, { success: true, deletedId: pRow.id });
        }

        if (subAction === 'nickname' && (req.method === 'PUT' || req.method === 'POST')) {
          const permErr = requirePermission(req, env, auth.admin, 'users.manage');
          if (permErr) return permErr;

          const body = await readJsonBody<{ nickname?: string }>(req);
          const pRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?').bind(targetId).first<Record<string, unknown>>();
          if (!pRow) return jsonResponse(req, env, { error: 'រកមិនឃើញគណនីអ្នកលេង! / Player not found' }, 404);

          const cleanNickname = String(body.nickname ?? '').trim().slice(0, 64);
          const nextDisplay = cleanNickname || String(pRow.username);

          await env.DB.prepare('UPDATE players SET nickname = ?, display_name = ? WHERE id = ?')
            .bind(cleanNickname || null, nextDisplay, targetId)
            .run();

          await addAuditLog(env.DB, {
            actorId: auth.admin.id,
            actorUsername: auth.admin.username,
            actorRole: auth.admin.role,
            action: 'ADMIN_UPDATE_PLAYER_NICKNAME',
            targetId,
            targetName: String(pRow.username),
            details: `Admin ${auth.admin.username} updated nickname for ${String(pRow.username)} to "${cleanNickname || '(cleared)'}"`,
            ip: getClientIp(req),
          });

          const updatedRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?').bind(targetId).first<Record<string, unknown>>();
          const sanitized = await sanitizePlayer(env.DB, mapPlayerRow(updatedRow!));
          const balances = await getPlayerBalancesMap(env.DB);
          await broadcastToRoom(env, {
            scope: 'player_and_admins',
            targetPlayerId: targetId,
            playerMsg: { type: 'PLAYER_UPDATED', playerId: targetId, player: sanitized },
            adminMsg: { type: 'PLAYER_UPDATED', playerId: targetId, player: sanitized, playerBalances: balances },
          });

          return jsonResponse(req, env, {
            success: true,
            player: sanitized,
            nickname: cleanNickname || String(pRow.username),
          });
        }

        if (subAction === 'username' && req.method === 'PUT') {
          const permErr = requirePermission(req, env, auth.admin, 'users.manage');
          if (permErr) return permErr;

          const body = await readJsonBody<{ username?: string; displayName?: string; phone?: string }>(req);
          const pRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?').bind(targetId).first<Record<string, unknown>>();
          if (!pRow) return jsonResponse(req, env, { error: 'រកមិនឃើញគណនីអ្នកលេង! / Player not found' }, 404);

          const cleanUsername = String(body.username || '').trim();
          if (!cleanUsername || cleanUsername.length < 3 || !/^[a-zA-Z0-9_.-]+$/.test(cleanUsername)) {
            return jsonResponse(req, env, { error: 'ឈ្មោះអ្នកប្រើប្រាស់មិនត្រឹមត្រូវ! / Invalid username format.' }, 400);
          }

          const [pConflict, aConflict] = await Promise.all([
            env.DB.prepare('SELECT id FROM players WHERE LOWER(username) = LOWER(?) AND id != ?')
              .bind(cleanUsername, targetId)
              .first(),
            env.DB.prepare('SELECT id FROM admins WHERE LOWER(username) = LOWER(?)').bind(cleanUsername).first(),
          ]);
          if (pConflict || aConflict) {
            return jsonResponse(req, env, { error: 'ឈ្មោះអ្នកប្រើប្រាស់នេះមានអ្នកប្រើរួចហើយ! / Username already taken.' }, 409);
          }

          const prevUsername = String(pRow.username);
          const nextDisplay = body.displayName !== undefined ? String(body.displayName).trim() : String(pRow.display_name);
          const nextPhone = body.phone !== undefined ? String(body.phone).trim() || '—' : String(pRow.phone || '—');

          await env.DB.batch([
            env.DB.prepare('UPDATE players SET username = ?, display_name = ?, phone = ? WHERE id = ?')
              .bind(cleanUsername, nextDisplay, nextPhone, targetId),
            env.DB.prepare('UPDATE bet_records SET username = ? WHERE player_id = ?').bind(cleanUsername, targetId),
            env.DB.prepare('UPDATE transactions SET user_name = ? WHERE player_id = ?').bind(cleanUsername, targetId),
          ]);

          await addAuditLog(env.DB, {
            actorId: auth.admin.id,
            actorUsername: auth.admin.username,
            actorRole: auth.admin.role,
            action: 'UPDATE_PLAYER_USERNAME',
            targetId,
            targetName: cleanUsername,
            details: `ផ្លាស់ប្តូរឈ្មោះគណនី (${targetId}): ${prevUsername} -> ${cleanUsername}`,
            ip: getClientIp(req),
          });

          const updatedRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?').bind(targetId).first<Record<string, unknown>>();
          const updatedPlayer: StoredPlayerAccount = {
            id: String(updatedRow!.id),
            username: String(updatedRow!.username),
            displayName: String(updatedRow!.display_name),
            phone: String(updatedRow!.phone || '—'),
            passwordHash: '',
            status: String(updatedRow!.status) === 'disabled' ? 'disabled' : 'active',
            balance: Math.round(Number(updatedRow!.balance || 0)),
            betsCount7d: Number(updatedRow!.bets_count_7d || 0),
            createdAt: String(updatedRow!.created_at),
            lastLogin: updatedRow!.last_login ? String(updatedRow!.last_login) : null,
            sessionVersion: Number(updatedRow!.session_version || 1),
          };
          const sanitized = await sanitizePlayer(env.DB, updatedPlayer);
          const balances = await getPlayerBalancesMap(env.DB);
          await broadcastToRoom(env, {
            scope: 'player_and_admins',
            targetPlayerId: targetId,
            playerMsg: { type: 'PLAYER_UPDATED', playerId: targetId, player: sanitized },
            adminMsg: { type: 'PLAYER_UPDATED', playerId: targetId, player: sanitized, playerBalances: balances },
          });

          return jsonResponse(req, env, {
            success: true,
            player: sanitized,
            message: `បានផ្លាស់ប្តូរឈ្មោះគណនីទៅជា ${cleanUsername} ដោយជោគជ័យ!`,
          });
        }

        if (subAction === 'password' && req.method === 'PUT') {
          const permErr = requirePermission(req, env, auth.admin, 'users.manage');
          if (permErr) return permErr;

          const body = await readJsonBody<{ newPassword?: string; revokeSessions?: boolean }>(req);
          const pRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?').bind(targetId).first<Record<string, unknown>>();
          if (!pRow) return jsonResponse(req, env, { error: 'រកមិនឃើញគណនីអ្នកលេង! / Player not found' }, 404);

          const rawPassword = String(body.newPassword || '');
          if (!rawPassword || rawPassword.length < 6) {
            return jsonResponse(req, env, { error: 'ពាក្យសម្ងាត់ថ្មីត្រូវមានយ៉ាងតិច ៦ តួអក្សរ! / Password must be at least 6 characters.' }, 400);
          }

          const shouldRevoke = body.revokeSessions !== false;
          const nextVersion = Number(pRow.session_version || 1) + (shouldRevoke ? 1 : 0);

          await env.DB.prepare('UPDATE players SET password_hash = ?, session_version = ? WHERE id = ?')
            .bind(hashPassword(rawPassword), nextVersion, targetId)
            .run();

          let revokedCount = 0;
          if (shouldRevoke) {
            revokedCount = await revokeSessionsForAccount(env, targetId);
          }

          await addAuditLog(env.DB, {
            actorId: auth.admin.id,
            actorUsername: auth.admin.username,
            actorRole: auth.admin.role,
            action: 'RESET_PASSWORD',
            targetId,
            targetName: String(pRow.username),
            details: `ផ្លាស់ប្តូរពាក្យសម្ងាត់គណនី ${String(pRow.username)} (${targetId})${shouldRevoke ? ' & Revoked active sessions' : ''}`,
            ip: getClientIp(req),
          });

          const updatedPlayer: StoredPlayerAccount = {
            id: String(pRow.id),
            username: String(pRow.username),
            displayName: String(pRow.display_name),
            phone: String(pRow.phone || '—'),
            passwordHash: '',
            status: String(pRow.status) === 'disabled' ? 'disabled' : 'active',
            balance: Math.round(Number(pRow.balance || 0)),
            betsCount7d: Number(pRow.bets_count_7d || 0),
            createdAt: String(pRow.created_at),
            lastLogin: pRow.last_login ? String(pRow.last_login) : null,
            sessionVersion: nextVersion,
          };

          return jsonResponse(req, env, {
            success: true,
            player: await sanitizePlayer(env.DB, updatedPlayer),
            revokedSessions: revokedCount,
            message: `បានផ្លាស់ប្តូរពាក្យសម្ងាត់ថ្មីសម្រាប់ ${String(pRow.username)} ដោយជោគជ័យ!`,
          });
        }

        if (subAction === 'status' && req.method === 'PUT') {
          const permErr = requirePermission(req, env, auth.admin, 'users.manage');
          if (permErr) return permErr;

          const body = await readJsonBody<{ status?: string }>(req);
          const pRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?').bind(targetId).first<Record<string, unknown>>();
          if (!pRow) return jsonResponse(req, env, { error: 'រកមិនឃើញគណនីអ្នកលេង! / Player not found' }, 404);
          if (body.status !== 'active' && body.status !== 'disabled') {
            return jsonResponse(req, env, { error: 'Invalid status value' }, 400);
          }

          const nextVersion = Number(pRow.session_version || 1) + (body.status === 'disabled' ? 1 : 0);
          await env.DB.prepare('UPDATE players SET status = ?, session_version = ? WHERE id = ?')
            .bind(body.status, nextVersion, targetId)
            .run();

          let revokedCount = 0;
          if (body.status === 'disabled') {
            revokedCount = await revokeSessionsForAccount(env, targetId);
          }

          await addAuditLog(env.DB, {
            actorId: auth.admin.id,
            actorUsername: auth.admin.username,
            actorRole: auth.admin.role,
            action: body.status === 'active' ? 'ENABLE_PLAYER' : 'DISABLE_PLAYER',
            targetId,
            targetName: String(pRow.username),
            details: `${body.status === 'active' ? 'បើកដំណើរការគណនីឡើងវិញ' : 'បិទគណនី'}: ${String(pRow.username)} (${targetId})`,
            ip: getClientIp(req),
          });

          const updatedPlayer: StoredPlayerAccount = {
            id: String(pRow.id),
            username: String(pRow.username),
            displayName: String(pRow.display_name),
            phone: String(pRow.phone || '—'),
            passwordHash: '',
            status: body.status,
            balance: Math.round(Number(pRow.balance || 0)),
            betsCount7d: Number(pRow.bets_count_7d || 0),
            createdAt: String(pRow.created_at),
            lastLogin: pRow.last_login ? String(pRow.last_login) : null,
            sessionVersion: nextVersion,
          };
          const sanitized = await sanitizePlayer(env.DB, updatedPlayer);
          const balances = await getPlayerBalancesMap(env.DB);
          await broadcastToRoom(env, {
            scope: 'player_and_admins',
            targetPlayerId: targetId,
            playerMsg: { type: 'PLAYER_UPDATED', playerId: targetId, player: sanitized },
            adminMsg: { type: 'PLAYER_UPDATED', playerId: targetId, player: sanitized, playerBalances: balances },
          });

          return jsonResponse(req, env, {
            success: true,
            player: sanitized,
            revokedSessions: revokedCount,
            message:
              body.status === 'active'
                ? `គណនី ${String(pRow.username)} ត្រូវបានបើកឱ្យដំណើរការឡើងវិញ!`
                : `គណនី ${String(pRow.username)} ត្រូវបានបិទជាបណ្ដោះអាសន្ន!`,
          });
        }

        if (subAction === 'revoke-sessions' && req.method === 'POST') {
          const permErr = requirePermission(req, env, auth.admin, 'users.manage');
          if (permErr) return permErr;

          const pRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?').bind(targetId).first<Record<string, unknown>>();
          if (!pRow) return jsonResponse(req, env, { error: 'រកមិនឃើញគណនីអ្នកលេង! / Player not found' }, 404);

          const nextVersion = Number(pRow.session_version || 1) + 1;
          await env.DB.prepare('UPDATE players SET session_version = ? WHERE id = ?').bind(nextVersion, targetId).run();
          const revokedCount = await revokeSessionsForAccount(env, targetId);

          await addAuditLog(env.DB, {
            actorId: auth.admin.id,
            actorUsername: auth.admin.username,
            actorRole: auth.admin.role,
            action: 'REVOKE_SESSIONS',
            targetId,
            targetName: String(pRow.username),
            details: `បញ្ឈប់រាល់ការចូលប្រើប្រាស់ (Revoked Sessions) សម្រាប់: ${String(pRow.username)} (${targetId})`,
            ip: getClientIp(req),
          });

          const updatedPlayer: StoredPlayerAccount = {
            id: String(pRow.id),
            username: String(pRow.username),
            displayName: String(pRow.display_name),
            phone: String(pRow.phone || '—'),
            passwordHash: '',
            status: String(pRow.status) === 'disabled' ? 'disabled' : 'active',
            balance: Math.round(Number(pRow.balance || 0)),
            betsCount7d: Number(pRow.bets_count_7d || 0),
            createdAt: String(pRow.created_at),
            lastLogin: pRow.last_login ? String(pRow.last_login) : null,
            sessionVersion: nextVersion,
          };

          return jsonResponse(req, env, {
            success: true,
            revokedCount,
            player: await sanitizePlayer(env.DB, updatedPlayer),
            message: `បានបញ្ឈប់ការចូលប្រើប្រាស់ទាំងអស់របស់ ${String(pRow.username)} ដោយជោគជ័យ!`,
          });
        }
      }

      // Pause / Resume round
      if (pathname === '/api/admin/round/pause-resume' && req.method === 'POST') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'rounds.manage');
        if (permErr) return permErr;

        const body = await readJsonBody<{ paused?: boolean }>(req);
        const stub = getRoomStub(env);
        const res = await stub.fetch('https://lottery-room/internal/pause-resume', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paused: body.paused }),
        });
        const data = (await res.json()) as { isRoundPaused: boolean };
        const roomState = await getRoomState(env);

        await addAuditLog(env.DB, {
          actorId: auth.admin.id,
          actorUsername: auth.admin.username,
          actorRole: auth.admin.role,
          action: data.isRoundPaused ? 'ROUND_PAUSED' : 'ROUND_RESUMED',
          targetId: `2004#${roomState.currentRoundIndex}`,
          details: data.isRoundPaused
            ? `ផ្អាកការរាប់ថយក្រោយជុំ 2004#${roomState.currentRoundIndex}`
            : `បន្តការរាប់ថយក្រោយជុំ 2004#${roomState.currentRoundIndex}`,
          ip: getClientIp(req),
        });

        return jsonResponse(req, env, { success: true, isRoundPaused: data.isRoundPaused });
      }

      // Admin Staff
      if (pathname === '/api/admin/staff' && req.method === 'GET') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;

        const rows = await env.DB.prepare('SELECT * FROM admins ORDER BY id ASC').all<Record<string, unknown>>();
        const staff = (rows.results || []).map((r) => {
          let perms: string[] = [];
          try {
            perms = JSON.parse(String(r.permissions_json || '[]'));
          } catch {
            perms = [];
          }
          return sanitizeAdmin({
            id: String(r.id),
            username: String(r.username),
            displayName: String(r.display_name),
            role: r.role as StoredAdminAccount['role'],
            permissions: perms,
            passwordHash: '',
            status: String(r.status) === 'disabled' ? 'disabled' : 'active',
            createdAt: String(r.created_at),
            lastLogin: r.last_login ? String(r.last_login) : null,
            sessionVersion: Number(r.session_version || 1),
          });
        });

        return jsonResponse(req, env, { staff });
      }

      // System Settings Update
      if (pathname === '/api/admin/settings' && req.method === 'PUT') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'settings.manage');
        if (permErr) return permErr;

        const updates = await readJsonBody<Record<string, unknown>>(req);
        const current = await getPlatformSettings(env.DB);

        const next = {
          roundDurationSeconds:
            typeof updates.roundDurationSeconds === 'number' && updates.roundDurationSeconds >= 30
              ? updates.roundDurationSeconds
              : current.roundDurationSeconds,
          bettingLockoutSeconds:
            typeof updates.bettingLockoutSeconds === 'number' && updates.bettingLockoutSeconds >= 3
              ? updates.bettingLockoutSeconds
              : current.bettingLockoutSeconds,
          minBetRiel:
            typeof updates.minBetRiel === 'number' && updates.minBetRiel >= 100
              ? updates.minBetRiel
              : current.minBetRiel,
          maxBetRiel:
            typeof updates.maxBetRiel === 'number' && updates.maxBetRiel >= 10000
              ? updates.maxBetRiel
              : current.maxBetRiel,
          sessionTimeoutMinutes:
            typeof updates.sessionTimeoutMinutes === 'number' && updates.sessionTimeoutMinutes >= 5
              ? updates.sessionTimeoutMinutes
              : current.sessionTimeoutMinutes,
          maintenanceMode:
            typeof updates.maintenanceMode === 'boolean' ? updates.maintenanceMode : current.maintenanceMode,
          isRoundPaused: current.isRoundPaused,
          animalOdds: current.animalOdds,
          colorOdds: current.colorOdds,
          sizeParityOdds: current.sizeParityOdds,
        };

        await env.DB.prepare(
          `UPDATE platform_settings
           SET round_duration_seconds = ?, betting_lockout_seconds = ?, min_bet_riel = ?, max_bet_riel = ?, session_timeout_minutes = ?, maintenance_mode = ?
           WHERE id = 1`
        )
          .bind(
            next.roundDurationSeconds,
            next.bettingLockoutSeconds,
            next.minBetRiel,
            next.maxBetRiel,
            next.sessionTimeoutMinutes,
            next.maintenanceMode ? 1 : 0
          )
          .run();

        await getRoomStub(env).fetch('https://lottery-room/internal/settings-updated', { method: 'POST' });

        await addAuditLog(env.DB, {
          actorId: auth.admin.id,
          actorUsername: auth.admin.username,
          actorRole: auth.admin.role,
          action: 'UPDATE_SETTINGS',
          details: `បានធ្វើបច្ចុប្បន្នភាពការកំណត់ប្រព័ន្ធ (Duration: ${next.roundDurationSeconds}s, Lockout: ${next.bettingLockoutSeconds}s)`,
          ip: getClientIp(req),
        });

        return jsonResponse(req, env, { success: true, platformSettings: next });
      }

      // Audit Logs
      if (pathname === '/api/admin/audit-logs' && req.method === 'GET') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'audit.view');
        if (permErr) return permErr;

        const search = (url.searchParams.get('search') || '').trim().toLowerCase();
        const action = (url.searchParams.get('action') || 'all').toUpperCase();
        const rows = await env.DB.prepare('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 500').all<Record<string, unknown>>();

        const logs = (rows.results || [])
          .map((r) => ({
            id: String(r.id),
            timestamp: Number(r.timestamp),
            timeString: String(r.time_string),
            actorId: String(r.actor_id),
            actorUsername: String(r.actor_username),
            actorRole: String(r.actor_role),
            action: String(r.action),
            targetId: r.target_id ? String(r.target_id) : undefined,
            targetName: r.target_name ? String(r.target_name) : undefined,
            details: String(r.details),
            ip: r.ip ? String(r.ip) : undefined,
          }))
          .filter((l) => {
            const matchSearch =
              !search ||
              l.actorUsername.toLowerCase().includes(search) ||
              l.details.toLowerCase().includes(search) ||
              (l.targetName && l.targetName.toLowerCase().includes(search)) ||
              (l.targetId && l.targetId.toLowerCase().includes(search));
            const matchAction = action === 'ALL' || l.action.toUpperCase() === action;
            return matchSearch && matchAction;
          });

        return jsonResponse(req, env, { logs });
      }

      // Player Transactions
      if (pathname === '/api/player/transactions' && req.method === 'GET') {
        const playerAuth = await extractPlayerSession(req, env.DB);
        if (!playerAuth) {
          return jsonResponse(
            req,
            env,
            {
              error: 'សូមចូលគណនីអ្នកលេងជាមុនសិន! / Unauthorized: Player login required.',
              code: 'PLAYER_AUTH_REQUIRED',
            },
            401
          );
        }
        const txs = await getPlayerTransactions(env.DB, playerAuth.player);
        return jsonResponse(req, env, {
          player: {
            id: playerAuth.player.id,
            username: playerAuth.player.username,
            balance: playerAuth.player.balance,
          },
          transactions: txs,
        });
      }

      // Set Forced Result
      if (pathname === '/api/admin/set-result' && req.method === 'POST') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'results.manage');
        if (permErr) return permErr;

        const body = await readJsonBody<{ number?: number | null }>(req);
        const stub = getRoomStub(env);
        const res = await stub.fetch('https://lottery-room/internal/set-result', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ number: body.number }),
        });
        const data = (await res.json()) as { forcedWinningNumber: number | null };
        const roomState = await getRoomState(env);

        await addAuditLog(env.DB, {
          actorId: auth.admin.id,
          actorUsername: auth.admin.username,
          actorRole: auth.admin.role,
          action: 'SET_RESULT',
          targetId: `2004#${roomState.currentRoundIndex}`,
          targetName: `Round #${roomState.currentRoundIndex}`,
          details: data.forcedWinningNumber
            ? `កំណត់លទ្ធផលជុំ 2004#${roomState.currentRoundIndex} = លេខ ${data.forcedWinningNumber} (${ANIMALS_DATA[data.forcedWinningNumber]?.khmerName})`
            : `កំណត់លទ្ធផលជុំ 2004#${roomState.currentRoundIndex} ទៅជាចៃដន្យ (Random)`,
          ip: getClientIp(req),
        });

        return jsonResponse(req, env, {
          success: true,
          forcedWinningNumber: data.forcedWinningNumber,
          message: data.forcedWinningNumber
            ? `កំណត់លទ្ធផលឈ្នះជាមុន: លេខ ${data.forcedWinningNumber}`
            : 'កំណត់ឡើងវិញទៅជាចៃដន្យ',
        });
      }

      // Force Draw Now
      if (pathname === '/api/admin/force-draw' && req.method === 'POST') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'results.manage');
        if (permErr) return permErr;

        const body = await readJsonBody<{ targetNumber?: number }>(req);
        const roomState = await getRoomState(env);

        await addAuditLog(env.DB, {
          actorId: auth.admin.id,
          actorUsername: auth.admin.username,
          actorRole: auth.admin.role,
          action: 'FORCE_DRAW',
          targetId: `2004#${roomState.currentRoundIndex}`,
          details: `បញ្ជាចាប់ឆ្នោតភ្លាមៗសម្រាប់ជុំ 2004#${roomState.currentRoundIndex}${body.targetNumber ? ` (លេខ ${body.targetNumber})` : ''}`,
          ip: getClientIp(req),
        });

        await getRoomStub(env).fetch('https://lottery-room/internal/force-draw', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetNumber: body.targetNumber }),
        });

        return jsonResponse(req, env, { success: true, message: 'បានចាប់ផ្តើមការចាប់ឆ្នោតភ្លាមៗលើគ្រប់ឧបករណ៍' });
      }

      // Manual Result
      if (pathname === '/api/admin/manual-result' && req.method === 'POST') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'results.manage');
        if (permErr) return permErr;

        const body = await readJsonBody<{ result?: DrawResult }>(req);
        const result = body.result;
        if (!result || !result.number || !result.roundId) {
          return jsonResponse(req, env, { error: 'Invalid result object' }, 400);
        }

        const animalMeta = ANIMALS_DATA[result.number];
        await env.DB.prepare(
          `INSERT OR REPLACE INTO lottery_history (round_id, round_index, time, number, animal, color, size, parity, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            result.roundId,
            result.roundIndex || 0,
            result.time || formatShortTime(),
            result.number,
            result.animal || animalMeta?.khmerName || '',
            result.color || animalMeta?.color || 'red',
            result.size || animalMeta?.size || 'small',
            result.parity || animalMeta?.parity || 'odd',
            result.timestamp || Date.now()
          )
          .run();

        await addAuditLog(env.DB, {
          actorId: auth.admin.id,
          actorUsername: auth.admin.username,
          actorRole: auth.admin.role,
          action: 'MANUAL_RESULT',
          targetId: result.roundId,
          details: `បញ្ចូលលទ្ធផលដោយដៃ: ជុំ ${result.roundId} = លេខ ${result.number} (${result.animal})`,
          ip: getClientIp(req),
        });

        await getRoomStub(env).fetch('https://lottery-room/internal/history-refresh', { method: 'POST' });
        const history = await getCachedHistory(env);
        await broadcastToRoom(env, { scope: 'public', publicMsg: { type: 'HISTORY_UPDATED', history } });
        return jsonResponse(req, env, { success: true, history });
      }

      // Delete Result
      const deleteResultMatch = pathname.match(/^\/api\/admin\/result\/(.+)$/);
      if (deleteResultMatch && req.method === 'DELETE') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'results.manage');
        if (permErr) return permErr;

        const roundId = decodeURIComponent(deleteResultMatch[1]);
        await env.DB.prepare('DELETE FROM lottery_history WHERE round_id = ?').bind(roundId).run();

        await addAuditLog(env.DB, {
          actorId: auth.admin.id,
          actorUsername: auth.admin.username,
          actorRole: auth.admin.role,
          action: 'DELETE_RESULT',
          targetId: roundId,
          details: `លុបកំណត់ត្រាលទ្ធផលជុំ ${roundId}`,
          ip: getClientIp(req),
        });

        await getRoomStub(env).fetch('https://lottery-room/internal/history-refresh', { method: 'POST' });
        const history = await getCachedHistory(env);
        await broadcastToRoom(env, { scope: 'public', publicMsg: { type: 'HISTORY_UPDATED', history } });
        return jsonResponse(req, env, { success: true, history });
      }

      // ========================================================
      // BETTING ENDPOINT (ATOMIC BALANCE DEDUCTION)
      // ========================================================

      if (pathname === '/api/bet' && req.method === 'POST') {
        const body = await readJsonBody<{ betRecord?: BetHistoryRecord & { gameType?: string }; gameType?: string }>(req);
        const betRecord = body.betRecord;
        const gameType = body.gameType;

        if (
          gameType === 'lottery_1_99' ||
          gameType === '1/99' ||
          betRecord?.gameType === 'lottery_1_99' ||
          String(betRecord?.roundId || '').toLowerCase().includes('199')
        ) {
          return jsonResponse(
            req,
            env,
            {
              error: 'ប្រភេទឆ្នោត 1/99 ត្រូវបានបិទដំណើរការ! / Lottery 1/99 betting is disabled.',
              code: 'LOTTERY_1_99_DISABLED',
            },
            410
          );
        }

        const playerAuth = await extractPlayerSession(req, env.DB);
        if (!playerAuth) {
          return jsonResponse(
            req,
            env,
            {
              error: 'សូមចូលគណនីអ្នកលេងជាមុនសិន! / Unauthorized: Player login required to place bets.',
              code: 'PLAYER_AUTH_REQUIRED',
            },
            401
          );
        }

        const activePlayer = playerAuth.player;
        const roomState = await getRoomState(env);
        if (
          roomState.countdown <= roomState.bettingLockoutSeconds ||
          roomState.isRevealing ||
          roomState.isRoundPaused
        ) {
          return jsonResponse(
            req,
            env,
            { error: 'ការទទួលការភ្នាល់ត្រូវបានបិទសម្រាប់ជុំនេះ! / Betting is closed for this round.' },
            403
          );
        }

        const expectedRoundId = `2004#${roomState.currentRoundIndex}`;
        if (betRecord?.roundId && betRecord.roundId !== expectedRoundId) {
          return jsonResponse(
            req,
            env,
            { error: 'ជុំឆ្នោតត្រូវបានផ្លាស់ប្តូរ! / Round has changed. Please review your betting slip.' },
            409
          );
        }

        const rawLegs = Array.isArray(betRecord?.bets) ? betRecord!.bets : [];
        if (rawLegs.length === 0 || rawLegs.length > 50) {
          return jsonResponse(req, env, { error: 'សូមជ្រើសរើសការភ្នាល់យ៉ាងតិច ១! / Invalid betting slip items.' }, 400);
        }

        const settings = await getPlatformSettings(env.DB);
        const minBet = Math.max(100, Math.round(settings.minBetRiel || 100));
        const maxBet = Math.max(minBet, Math.round(settings.maxBetRiel || 1000000));

        const resolveTrustedOdds = (cat: string): number | null => {
          if (/^animal_([1-9]|1[0-2])$/.test(cat)) return settings.animalOdds || 11;
          if (cat === 'color_red' || cat === 'color_green' || cat === 'color_blue') return settings.colorOdds || 2.95;
          if (cat === 'small' || cat === 'big' || cat === 'odd' || cat === 'even') return settings.sizeParityOdds || 1.95;
          return null;
        };

        const trustedLegs: BetHistoryRecord['bets'] = [];
        let totalStake = 0;
        let totalPotentialPayout = 0;

        for (const leg of rawLegs) {
          const cat = String(leg?.type || '');
          const trustedOdds = resolveTrustedOdds(cat);
          const amt = Math.round(Number(leg?.amount || 0));
          if (!trustedOdds || !Number.isFinite(amt) || amt < minBet || amt > maxBet) {
            return jsonResponse(
              req,
              env,
              {
                error: `ចំនួនទឹកប្រាក់ភ្នាល់មិនត្រឹមត្រូវ (${minBet.toLocaleString()}៛ - ${maxBet.toLocaleString()}៛)! / Invalid bet item or amount.`,
              },
              400
            );
          }
          const pot = Math.round(amt * trustedOdds);
          totalStake += amt;
          totalPotentialPayout += pot;
          trustedLegs.push({
            type: cat as BetHistoryRecord['bets'][number]['type'],
            label: String(leg?.label || cat),
            amount: amt,
            odds: trustedOdds,
            potentialWin: pot,
            won: false,
            payout: 0,
          });
        }

        const placedTimestamp = Date.now();
        const acceptedOdds = trustedLegs[0]?.odds ?? 1.95;
        const betId =
          betRecord?.id && /^[a-zA-Z0-9_-]{6,80}$/.test(String(betRecord.id))
            ? String(betRecord.id)
            : `${Math.floor(100000000 + Math.random() * 900000000)}`;
        const roundId = expectedRoundId;

        // Idempotency guard: if this ticket ID was already recorded for this player, return without re-debiting
        const existingRow = await env.DB.prepare('SELECT * FROM bet_records WHERE id = ? AND player_id = ?')
          .bind(betId, activePlayer.id)
          .first<Record<string, unknown>>();
        if (existingRow) {
          return jsonResponse(req, env, {
            success: true,
            duplicate: true,
            betRecord: {
              id: String(existingRow.id),
              playerId: activePlayer.id,
              username: activePlayer.username,
              roundId: String(existingRow.round_id),
              time: String(existingRow.time),
              bets: JSON.parse(String(existingRow.bets_json || '[]')),
              totalStake: Math.round(Number(existingRow.total_stake || 0)),
              totalPotentialPayout: Math.round(Number(existingRow.total_potential_payout || 0)),
              totalPayout: Math.round(Number(existingRow.total_payout || 0)),
              netProfit: Math.round(Number(existingRow.net_profit || 0)),
              status: String(existingRow.status) as BetHistoryRecord['status'],
              placedTimestamp: Number(existingRow.placed_timestamp || placedTimestamp),
              acceptedOdds: Number(existingRow.accepted_odds || acceptedOdds),
            },
            newBalance: activePlayer.balance,
          });
        }

        // Atomic balance deduction: only succeeds if player is active and balance >= totalStake
        const debitRow = await env.DB.prepare(
          `UPDATE players
           SET balance = balance - ?, bets_count_7d = bets_count_7d + 1
           WHERE id = ? AND status = 'active' AND balance >= ?
           RETURNING balance`
        )
          .bind(totalStake, activePlayer.id, totalStake)
          .first<{ balance: number }>();

        if (!debitRow) {
          return jsonResponse(
            req,
            env,
            { error: 'ទឹកប្រាក់របស់អ្នកមិនគ្រប់គ្រាន់ទេ! / Insufficient balance.' },
            400
          );
        }

        const newBalance = Math.round(Number(debitRow.balance));
        const normalizedBet: BetHistoryRecord = {
          id: betId,
          playerId: activePlayer.id,
          username: activePlayer.username,
          roundId,
          time: formatShortTime(placedTimestamp),
          bets: trustedLegs,
          totalStake,
          totalPotentialPayout,
          totalPayout: 0,
          netProfit: -totalStake,
          placedTimestamp,
          acceptedOdds,
          status: 'pending',
        };

        try {
          const stmts: D1PreparedStatement[] = [
            env.DB.prepare(
              `INSERT INTO bet_records (id, player_id, username, round_id, time, bets_json, total_stake, total_potential_payout, total_payout, net_profit, status, placed_timestamp, accepted_odds)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'pending', ?, ?)`
            ).bind(
              normalizedBet.id,
              activePlayer.id,
              activePlayer.username,
              normalizedBet.roundId,
              normalizedBet.time,
              JSON.stringify(normalizedBet.bets || []),
              normalizedBet.totalStake,
              normalizedBet.totalPotentialPayout,
              placedTimestamp,
              acceptedOdds
            ),
          ];

          for (const leg of normalizedBet.bets || []) {
            stmts.push(
              env.DB.prepare(
                `INSERT INTO bet_items (bet_record_id, type, label, amount, odds, potential_win, won, payout)
                 VALUES (?, ?, ?, ?, ?, ?, 0, 0)`
              ).bind(
                normalizedBet.id,
                leg.type,
                leg.label || leg.type,
                Math.round(Number(leg.amount || 0)),
                Number(leg.odds || 0),
                Math.round(Number(leg.potentialWin || Math.round((leg.amount || 0) * (leg.odds || 0))))
              )
            );
          }

          await env.DB.batch(stmts);
        } catch (err) {
          // Compensating refund if bet insert fails
          await env.DB.prepare('UPDATE players SET balance = balance + ?, bets_count_7d = MAX(0, bets_count_7d - 1) WHERE id = ?')
            .bind(totalStake, activePlayer.id)
            .run();
          throw err;
        }

        const [playerBets, allBets, balances] = await Promise.all([
          getPlayerBets(env.DB, activePlayer),
          getAllBets(env.DB),
          getPlayerBalancesMap(env.DB),
        ]);

        await broadcastToRoom(env, {
          scope: 'player_and_admins',
          targetPlayerId: activePlayer.id,
          playerMsg: {
            type: 'BET_PLACED',
            betRecord: normalizedBet,
            recentBets: playerBets,
            newBalance,
          },
          adminMsg: {
            type: 'BET_PLACED',
            betRecord: normalizedBet,
            recentBets: allBets,
            newBalance,
            playerBalances: balances,
          },
        });

        return jsonResponse(req, env, { success: true, betRecord: normalizedBet, newBalance });
      }

      // ========================================================
      // TRANSACTIONS & WALLET
      // ========================================================

      if (pathname === '/api/transaction' && req.method === 'POST') {
        const body = await readJsonBody<{
          userName?: string;
          userPhone?: string;
          type?: string;
          amount?: number;
          method?: string;
          status?: string;
          note?: string;
          playerId?: string;
          referenceId?: string;
        }>(req);

        const numericAmount = Math.round(Number(body.amount));
        if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
          return jsonResponse(req, env, { error: 'Invalid transaction amount' }, 400);
        }

        const txType: 'deposit' | 'withdrawal' | 'adjustment' =
          body.type === 'withdrawal' || body.type === 'adjustment' ? body.type : 'deposit';

        const [playerAuth, adminAuth] = await Promise.all([
          extractPlayerSession(req, env.DB),
          extractAdminSession(req, env.DB),
        ]);

        if (txType === 'deposit' || txType === 'adjustment') {
          if (!adminAuth) {
            return jsonResponse(
              req,
              env,
              {
                error:
                  'អ្នកលេងមិនអាចដាក់ប្រាក់ដោយខ្លួនឯងបានទេ! មានតែអ្នកគ្រប់គ្រង (Admin) ប៉ុណ្ណោះដែលអាចបញ្ចូលប្រាក់បាន។ / Players cannot deposit independently. Admin authorization required.',
                code: 'FORBIDDEN_ADMIN_ONLY_DEPOSIT',
              },
              403
            );
          }
          const permErr = requirePermission(req, env, adminAuth.admin, 'finance.manage');
          if (permErr) return permErr;
        } else {
          if (!adminAuth && !playerAuth) {
            return jsonResponse(
              req,
              env,
              { error: 'សូមចូលគណនីជាមុនសិន! / Authentication required.', code: 'UNAUTHORIZED' },
              401
            );
          }
          if (adminAuth) {
            const permErr = requirePermission(req, env, adminAuth.admin, 'finance.manage');
            if (permErr) return permErr;
          }
        }

        const resolvedStatus = adminAuth && body.status === 'approved' ? 'approved' : 'pending';
        let targetRow: Record<string, unknown> | null = null;

        if (adminAuth && body.playerId) {
          targetRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?').bind(body.playerId).first();
        } else if (adminAuth && body.userName) {
          targetRow = await env.DB.prepare('SELECT * FROM players WHERE LOWER(username) = LOWER(?)')
            .bind(String(body.userName))
            .first();
        } else if (playerAuth) {
          targetRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?').bind(playerAuth.player.id).first();
        }

        if (!targetRow) {
          return jsonResponse(
            req,
            env,
            { error: 'រកមិនឃើញគណនីអ្នកលេង! / Target player account not found.' },
            404
          );
        }

        const targetPlayerId = String(targetRow.id);
        const targetUsername = String(targetRow.username);
        const targetPhone = String(targetRow.phone || body.userPhone || '—');
        const nowMs = Date.now();
        const cleanRefId =
          typeof body.referenceId === 'string' && body.referenceId.trim().length > 0
            ? body.referenceId.trim()
            : `REF-${formatPhnomPenhDate(nowMs).replace(/-/g, '')}-${generateSecureToken(3).toUpperCase()}`;

        const dupByRef = await env.DB.prepare('SELECT id FROM transactions WHERE reference_id = ?')
          .bind(cleanRefId)
          .first();
        const dupRapid =
          adminAuth && (txType === 'deposit' || txType === 'adjustment')
            ? await env.DB.prepare(
                `SELECT id FROM transactions
                 WHERE player_id = ? AND admin_id = ? AND type = ? AND amount = ? AND ABS(? - timestamp) < 5000`
              )
                .bind(targetPlayerId, adminAuth.admin.id, txType, numericAmount, nowMs)
                .first()
            : null;

        if (dupByRef || dupRapid) {
          return jsonResponse(
            req,
            env,
            {
              error: 'ប្រតិបត្តិការស្ទួនត្រូវបានរារាំង! / Duplicate credit or transaction reference rejected.',
              code: 'DUPLICATE_TRANSACTION',
            },
            409
          );
        }

        const timeStr = formatShortTime(nowMs);
        const dateStr = formatPhnomPenhDateTime(nowMs);
        const newTx: TransactionRecord = {
          id: `tx-${nowMs}-${generateSecureToken(2)}`,
          playerId: targetPlayerId,
          adminId: adminAuth?.admin.id,
          adminUsername: adminAuth?.admin.username,
          referenceId: cleanRefId,
          userName: targetUsername,
          userPhone: targetPhone,
          type: txType,
          amount: numericAmount,
          method: (body.method as TransactionRecord['method']) || 'ABA Bank',
          status: resolvedStatus,
          timestamp: nowMs,
          timeString: timeStr,
          dateString: dateStr,
          note: body.note || '',
        };

        const batch: D1PreparedStatement[] = [
          env.DB.prepare(
            `INSERT INTO transactions (id, player_id, admin_id, admin_username, reference_id, user_name, user_phone, type, amount, method, status, timestamp, time_string, date_string, note)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            newTx.id,
            targetPlayerId,
            newTx.adminId || null,
            newTx.adminUsername || null,
            cleanRefId,
            newTx.userName,
            newTx.userPhone,
            newTx.type,
            newTx.amount,
            newTx.method,
            newTx.status,
            newTx.timestamp,
            newTx.timeString,
            newTx.dateString || null,
            newTx.note || ''
          ),
        ];

        if (newTx.status === 'approved') {
          if (newTx.type === 'deposit' || newTx.type === 'adjustment') {
            batch.push(env.DB.prepare('UPDATE players SET balance = balance + ? WHERE id = ?').bind(newTx.amount, targetPlayerId));
          } else if (newTx.type === 'withdrawal') {
            batch.push(
              env.DB.prepare('UPDATE players SET balance = MAX(0, balance - ?) WHERE id = ?').bind(newTx.amount, targetPlayerId)
            );
          }
        }

        await env.DB.batch(batch);

        if (adminAuth) {
          await addAuditLog(env.DB, {
            actorId: adminAuth.admin.id,
            actorUsername: adminAuth.admin.username,
            actorRole: adminAuth.admin.role,
            action: 'CREATE_TRANSACTION',
            targetId: targetPlayerId,
            targetName: targetUsername,
            details: `បង្កើតប្រតិបត្តិការ ${newTx.type}: ${newTx.amount.toLocaleString()}៛ សម្រាប់ ${targetUsername} (${targetPlayerId}) [Ref: ${cleanRefId} | Date: ${dateStr}]`,
            ip: getClientIp(req),
          });
        }

        const updatedPlayerRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?')
          .bind(targetPlayerId)
          .first<Record<string, unknown>>();
        const updatedBalance = Math.round(Number(updatedPlayerRow?.balance || 0));

        const targetPlayerObj: StoredPlayerAccount = {
          id: targetPlayerId,
          username: targetUsername,
          displayName: String(updatedPlayerRow?.display_name || targetUsername),
          phone: targetPhone,
          passwordHash: '',
          status: 'active',
          balance: updatedBalance,
          betsCount7d: 0,
          createdAt: '',
          lastLogin: null,
          sessionVersion: 1,
        };

        const [playerTxs, allTxs, balances] = await Promise.all([
          getPlayerTransactions(env.DB, targetPlayerObj),
          getAllTransactions(env.DB),
          getPlayerBalancesMap(env.DB),
        ]);

        await broadcastToRoom(env, {
          scope: 'player_and_admins',
          targetPlayerId,
          playerMsg: { type: 'TRANSACTION_UPDATED', transactions: playerTxs, newBalance: updatedBalance },
          adminMsg: {
            type: 'TRANSACTION_UPDATED',
            transactions: allTxs,
            newBalance: updatedBalance,
            playerBalances: balances,
          },
        });

        return jsonResponse(req, env, { success: true, transaction: newTx, newBalance: updatedBalance });
      }

      const txStatusMatch = pathname.match(/^\/api\/transaction\/([^/]+)\/status$/);
      if (txStatusMatch && req.method === 'POST') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'finance.manage');
        if (permErr) return permErr;

        const id = decodeURIComponent(txStatusMatch[1]);
        const body = await readJsonBody<{ status?: 'approved' | 'rejected' }>(req);
        if (body.status !== 'approved' && body.status !== 'rejected') {
          return jsonResponse(req, env, { error: 'Invalid status' }, 400);
        }

        const existing = await env.DB.prepare('SELECT * FROM transactions WHERE id = ?')
          .bind(id)
          .first<Record<string, unknown>>();
        if (!existing) {
          return jsonResponse(req, env, { error: 'Transaction not found' }, 404);
        }
        if (String(existing.status) !== 'pending') {
          return jsonResponse(req, env, { error: 'Transaction already processed' }, 400);
        }

        const nowMs = Date.now();
        const dateStr = existing.date_string ? String(existing.date_string) : formatPhnomPenhDateTime(nowMs);
        const refId = existing.reference_id
          ? String(existing.reference_id)
          : `REF-${formatPhnomPenhDate(nowMs).replace(/-/g, '')}-${generateSecureToken(3).toUpperCase()}`;

        const updatedRow = await env.DB.prepare(
          `UPDATE transactions
           SET status = ?, admin_id = ?, admin_username = ?, date_string = ?, reference_id = ?
           WHERE id = ? AND status = 'pending'
           RETURNING *`
        )
          .bind(body.status, auth.admin.id, auth.admin.username, dateStr, refId, id)
          .first<Record<string, unknown>>();

        if (!updatedRow) {
          return jsonResponse(req, env, { error: 'Transaction already processed' }, 400);
        }

        const targetPlayerId = updatedRow.player_id ? String(updatedRow.player_id) : null;
        const txAmount = Math.round(Number(updatedRow.amount || 0));
        const txType = String(updatedRow.type);

        if (body.status === 'approved' && targetPlayerId) {
          if (txType === 'deposit' || txType === 'adjustment') {
            await env.DB.prepare('UPDATE players SET balance = balance + ? WHERE id = ?')
              .bind(txAmount, targetPlayerId)
              .run();
          } else if (txType === 'withdrawal') {
            await env.DB.prepare('UPDATE players SET balance = MAX(0, balance - ?) WHERE id = ?')
              .bind(txAmount, targetPlayerId)
              .run();
          }
        }

        await addAuditLog(env.DB, {
          actorId: auth.admin.id,
          actorUsername: auth.admin.username,
          actorRole: auth.admin.role,
          action: body.status === 'approved' ? 'APPROVE_TRANSACTION' : 'REJECT_TRANSACTION',
          targetId: targetPlayerId || id,
          targetName: String(updatedRow.user_name),
          details: `${body.status === 'approved' ? 'អនុម័ត' : 'បដិសេធ'}ប្រតិបត្តិការ ${id} (${txAmount.toLocaleString()}៛) របស់ ${String(updatedRow.user_name)} [Ref: ${refId}]`,
          ip: getClientIp(req),
        });

        let newBalance = 0;
        let playerTxs: TransactionRecord[] = [];
        if (targetPlayerId) {
          const pRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?')
            .bind(targetPlayerId)
            .first<Record<string, unknown>>();
          if (pRow) {
            newBalance = Math.round(Number(pRow.balance || 0));
            playerTxs = await getPlayerTransactions(env.DB, {
              id: targetPlayerId,
              username: String(pRow.username),
              displayName: String(pRow.display_name),
              phone: String(pRow.phone || '—'),
              passwordHash: '',
              status: 'active',
              balance: newBalance,
              betsCount7d: 0,
              createdAt: '',
              lastLogin: null,
              sessionVersion: 1,
            });
          }
        }

        const [allTxs, balances] = await Promise.all([getAllTransactions(env.DB), getPlayerBalancesMap(env.DB)]);
        await broadcastToRoom(env, {
          scope: 'player_and_admins',
          targetPlayerId: targetPlayerId || undefined,
          playerMsg: { type: 'TRANSACTION_UPDATED', transactions: playerTxs, newBalance },
          adminMsg: {
            type: 'TRANSACTION_UPDATED',
            transactions: allTxs,
            newBalance: targetPlayerId ? newBalance : balances['P0001001'] ?? 0,
            playerBalances: balances,
          },
        });

        return jsonResponse(req, env, {
          success: true,
          transactions: allTxs,
          newBalance: targetPlayerId ? newBalance : balances['P0001001'] ?? 0,
        });
      }

      // ========================================================
      // EXPOSURE & WIN/LOSS REPORTS
      // ========================================================

      if (pathname === '/api/admin/exposure' && req.method === 'GET') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'bets.view');
        if (permErr) return permErr;

        const playerId = url.searchParams.get('playerId')?.trim() || undefined;
        const username = url.searchParams.get('username')?.trim() || undefined;
        const roundId = url.searchParams.get('roundId')?.trim() || 'all';
        const period = url.searchParams.get('period')?.trim() || 'all';

        const [allBets, players, roomState] = await Promise.all([
          getAllBets(env.DB),
          getAllPlayers(env.DB),
          getRoomState(env),
        ]);

        const scopedBets = filterBetsByScope(allBets, roomState.currentRoundIndex, {
          playerId: playerId && playerId !== 'all' ? playerId : undefined,
          username: username && username !== 'all' ? username : undefined,
          roundId,
          period,
        });

        const stats = computeExposureForBets(scopedBets);
        const playerMap = new Map<string, BetHistoryRecord[]>();
        for (const b of scopedBets) {
          const key = b.playerId || b.username || 'unknown';
          const arr = playerMap.get(key) || [];
          arr.push(b);
          playerMap.set(key, arr);
        }
        const perPlayer = Array.from(playerMap.entries()).map(([key, pBets]) => {
          const pObj = players.find((p) => p.id === key || p.username === key);
          return {
            playerId: pObj?.id || key,
            username: pObj?.username || pBets[0]?.username || key,
            ...computeExposureForBets(pBets),
          };
        });

        return jsonResponse(req, env, {
          scope: {
            playerId: playerId || 'all',
            roundId,
            period,
            currentRoundId: `2004#${roomState.currentRoundIndex}`,
          },
          ...stats,
          perPlayer,
        });
      }

      if (pathname === '/api/player/win-loss' && req.method === 'GET') {
        const playerAuth = await extractPlayerSession(req, env.DB);
        if (!playerAuth) {
          return jsonResponse(
            req,
            env,
            {
              error: 'សូមចូលគណនីអ្នកលេងជាមុនសិន! / Unauthorized: Player login required.',
              code: 'PLAYER_AUTH_REQUIRED',
            },
            401
          );
        }

        const player = playerAuth.player;
        const requestedPlayerId = url.searchParams.get('playerId')?.trim() || '';
        const requestedUsername = url.searchParams.get('username')?.trim() || '';
        if (
          (requestedPlayerId && requestedPlayerId !== player.id) ||
          (requestedUsername && requestedUsername.toLowerCase() !== player.username.toLowerCase())
        ) {
          return jsonResponse(
            req,
            env,
            {
              error:
                'អ្នកមិនមានសិទ្ធិមើលរបាយការណ៍ហិរញ្ញវត្ថុរបស់គណនីអ្នកលេងផ្សេងទៀតទេ! / Forbidden: Cannot access another player financial report.',
              code: 'FORBIDDEN_CROSS_PLAYER_REPORT',
            },
            403
          );
        }

        const statusFilter = (url.searchParams.get('status') || 'all').toLowerCase();
        const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit') || '15', 10) || 15));

        const allPlayerBets = await getPlayerBets(env.DB, player);
        let totalWagered = 0;
        let totalWinningPayout = 0;
        let totalWinningNet = 0;
        let totalLosingAmount = 0;
        let pendingStake = 0;
        let refundedStake = 0;
        let wonCount = 0;
        let lostCount = 0;
        let pendingCount = 0;
        let refundedCount = 0;

        for (const rec of allPlayerBets) {
          const stake = rec.totalStake || 0;
          if (rec.status === 'won') {
            wonCount++;
            totalWagered += stake;
            const payout = rec.totalPayout || 0;
            totalWinningPayout += payout;
            totalWinningNet += payout - stake;
          } else if (rec.status === 'lost') {
            lostCount++;
            totalWagered += stake;
            totalLosingAmount += stake;
          } else if (rec.status === 'pending') {
            pendingCount++;
            totalWagered += stake;
            pendingStake += stake;
          } else if (rec.status === 'refunded' || rec.status === 'voided') {
            refundedCount++;
            refundedStake += stake;
          }
        }

        const netWinLoss = totalWinningNet - totalLosingAmount;
        const settledCount = wonCount + lostCount;
        const winRate = settledCount > 0 ? Math.round((wonCount / settledCount) * 1000) / 10 : 0;

        const filteredRecords = allPlayerBets.filter((rec) => {
          if (statusFilter === 'all') return true;
          if (statusFilter === 'refunded') return rec.status === 'refunded' || rec.status === 'voided';
          return rec.status === statusFilter;
        });

        const total = filteredRecords.length;
        const totalPages = Math.max(1, Math.ceil(total / limit));
        const safePage = Math.min(page, totalPages);
        const startIdx = (safePage - 1) * limit;

        const mappedRecords = filteredRecords.slice(startIdx, startIdx + limit).map((rec) => {
          const firstOdds = rec.acceptedOdds ?? rec.bets?.[0]?.odds ?? 1.95;
          const potentialPayout =
            rec.totalPotentialPayout ||
            (rec.bets?.[0]?.potentialWin ?? Math.round((rec.totalStake || 0) * firstOdds));
          const realizedNet =
            rec.status === 'won'
              ? (rec.totalPayout || 0) - (rec.totalStake || 0)
              : rec.status === 'lost'
              ? -(rec.totalStake || 0)
              : 0;
          return {
            ...rec,
            acceptedOdds: firstOdds,
            totalPotentialPayout: potentialPayout,
            realizedNetWinLoss: realizedNet,
            settledAt: rec.settledAt || (rec.status === 'pending' ? null : rec.time),
          };
        });

        return jsonResponse(req, env, {
          player: { id: player.id, username: player.username, balance: player.balance },
          summary: {
            totalRecords: allPlayerBets.length,
            totalWagered,
            totalWinningPayout,
            totalWinningNet,
            totalLosingAmount,
            netWinLoss,
            pendingStake,
            refundedStake,
            wonCount,
            lostCount,
            pendingCount,
            refundedCount,
            winRate,
          },
          pagination: { page: safePage, limit, total, totalPages },
          records: mappedRecords,
        });
      }

      if (pathname === '/api/lottery12/win-loss' && req.method === 'GET') {
        const [playerAuth, adminAuth] = await Promise.all([
          extractPlayerSession(req, env.DB),
          extractAdminSession(req, env.DB),
        ]);
        if (!playerAuth && !adminAuth) {
          return jsonResponse(
            req,
            env,
            { error: 'សូមចូលគណនីជាមុនសិន! / Unauthorized: Login required.', code: 'AUTH_REQUIRED' },
            401
          );
        }

        const period = url.searchParams.get('period')?.trim() || 'all';
        const roundFilter = url.searchParams.get('roundId')?.trim() || 'all';

        const [history, allBets, players, roomState] = await Promise.all([
          getLotteryHistory(env.DB),
          getAllBets(env.DB),
          getAllPlayers(env.DB),
          getRoomState(env),
        ]);

        if (playerAuth) {
          const requestedPlayerId = url.searchParams.get('playerId')?.trim() || '';
          const requestedUsername = url.searchParams.get('username')?.trim() || '';
          if (
            (requestedPlayerId && requestedPlayerId !== playerAuth.player.id) ||
            (requestedUsername && requestedUsername.toLowerCase() !== playerAuth.player.username.toLowerCase())
          ) {
            return jsonResponse(
              req,
              env,
              {
                error:
                  'អ្នកមិនមានសិទ្ធិមើលរបាយការណ៍ហិរញ្ញវត្ថុរបស់គណនីអ្នកលេងផ្សេងទៀតទេ! / Forbidden: Cannot access another player financial report.',
                code: 'FORBIDDEN_CROSS_PLAYER_REPORT',
              },
              403
            );
          }

          const report = computeOwnerLottery12Report({
            history,
            allBets,
            players,
            currentRoundIndex: roomState.currentRoundIndex,
            period,
            roundId: roundFilter,
            player: playerAuth.player,
          });

          return jsonResponse(req, env, {
            scope: 'player',
            playerId: playerAuth.player.id,
            username: playerAuth.player.username,
            timezone: report.timezone,
            serverDate: report.serverDate,
            serverDateTime: report.serverDateTime,
            summary: report.summary,
            todaySummary: report.todaySummary,
            latestRound: report.latestRound,
            byRound: report.byRound,
            dailySummaries: report.dailySummaries,
          });
        }

        if (
          !adminAuth ||
          (!hasAdminPermission(adminAuth.admin, 'bets.view') && !hasAdminPermission(adminAuth.admin, 'finance.manage'))
        ) {
          return jsonResponse(
            req,
            env,
            {
              error: 'គណនីអ្នកគ្រប់គ្រងនេះមិនមានសិទ្ធិមើលរបាយការណ៍ហិរញ្ញវត្ថុសរុបទេ! / Forbidden: Insufficient admin permissions.',
              code: 'INSUFFICIENT_ADMIN_PERMISSION',
            },
            403
          );
        }

        const report = computeOwnerLottery12Report({
          history,
          allBets,
          players,
          currentRoundIndex: roomState.currentRoundIndex,
          period,
          roundId: roundFilter,
        });

        return jsonResponse(req, env, {
          scope: 'system',
          timezone: report.timezone,
          serverDate: report.serverDate,
          serverDateTime: report.serverDateTime,
          summary: report.summary,
          todaySummary: report.todaySummary,
          latestRound: report.latestRound,
          byRound: report.byRound,
          dailySummaries: report.dailySummaries,
          byPlayer: report.byPlayer,
        });
      }

      if (pathname === '/api/admin/owner-win-loss' && req.method === 'GET') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        if (auth.admin.role !== 'super_admin' && !auth.admin.permissions.includes('all')) {
          return jsonResponse(
            req,
            env,
            {
              error:
                'មានតែគណនីម្ចាស់ប្រព័ន្ធ (Owner / Super Admin) ប៉ុណ្ណោះដែលអាចមើលរបាយការណ៍ប្រាក់ចំណេញ/ខាតម្ចាស់ផ្ទាល់បាន! / Forbidden: Owner-only access.',
              code: 'FORBIDDEN_OWNER_ONLY',
            },
            403
          );
        }

        const period = url.searchParams.get('period')?.trim() || 'all';
        const roundFilter = url.searchParams.get('roundId')?.trim() || 'all';

        const [history, allBets, players, roomState] = await Promise.all([
          getLotteryHistory(env.DB),
          getAllBets(env.DB),
          getAllPlayers(env.DB),
          getRoomState(env),
        ]);

        const report = computeOwnerLottery12Report({
          history,
          allBets,
          players,
          currentRoundIndex: roomState.currentRoundIndex,
          period,
          roundId: roundFilter,
        });

        return jsonResponse(req, env, {
          owner: { id: auth.admin.id, username: auth.admin.username, role: auth.admin.role },
          ...report,
        });
      }

      // Refund / Void Pending Bet
      const refundMatch = pathname.match(/^\/api\/admin\/bets\/([^/]+)\/refund$/);
      if (refundMatch && req.method === 'POST') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'finance.manage');
        if (permErr) return permErr;

        const betId = decodeURIComponent(refundMatch[1]);
        const body = await readJsonBody<{ reason?: string }>(req);
        const voidReason = String(body.reason || 'Admin Refund/Void');
        const settledTimestamp = Date.now();
        const settledAt = formatNowTimestamp(settledTimestamp);

        const existing = await env.DB.prepare('SELECT * FROM bet_records WHERE id = ?')
          .bind(betId)
          .first<Record<string, unknown>>();
        if (!existing) {
          return jsonResponse(req, env, { error: 'Bet record not found' }, 404);
        }
        if (String(existing.status) !== 'pending') {
          return jsonResponse(req, env, { error: 'Only pending bets can be refunded/voided' }, 400);
        }

        const updatedBet = await env.DB.prepare(
          `UPDATE bet_records
           SET status = 'refunded', total_payout = 0, net_profit = 0, settled_at = ?, settled_timestamp = ?, void_reason = ?
           WHERE id = ? AND status = 'pending'
           RETURNING *`
        )
          .bind(settledAt, settledTimestamp, voidReason, betId)
          .first<Record<string, unknown>>();

        if (!updatedBet) {
          return jsonResponse(req, env, { error: 'Only pending bets can be refunded/voided' }, 400);
        }

        const stake = Math.round(Number(updatedBet.total_stake || 0));
        const targetPlayerId = updatedBet.player_id ? String(updatedBet.player_id) : null;
        let updatedBalance = 0;

        if (targetPlayerId) {
          const pRow = await env.DB.prepare('UPDATE players SET balance = balance + ? WHERE id = ? RETURNING balance')
            .bind(stake, targetPlayerId)
            .first<{ balance: number }>();
          updatedBalance = Math.round(Number(pRow?.balance || 0));
        }

        await addAuditLog(env.DB, {
          actorId: auth.admin.id,
          actorUsername: auth.admin.username,
          actorRole: auth.admin.role,
          action: 'REFUND_BET',
          targetId: betId,
          targetName: updatedBet.username ? String(updatedBet.username) : 'player',
          details: `សងប្រាក់ភ្នាល់វិញ ${stake.toLocaleString()}៛ (${String(updatedBet.round_id)}) - ${voidReason}`,
          ip: getClientIp(req),
        });

        let betsList: unknown[] = [];
        try {
          betsList = JSON.parse(String(updatedBet.bets_json || '[]'));
        } catch {
          betsList = [];
        }

        const betRecordOut = {
          id: String(updatedBet.id),
          playerId: targetPlayerId || undefined,
          username: updatedBet.username ? String(updatedBet.username) : undefined,
          roundId: String(updatedBet.round_id),
          time: String(updatedBet.time),
          bets: betsList,
          totalStake: stake,
          totalPotentialPayout: Math.round(Number(updatedBet.total_potential_payout || 0)),
          totalPayout: 0,
          netProfit: 0,
          status: 'refunded' as const,
          settledAt,
          settledTimestamp,
          voidReason,
        };

        const [allBets, balances] = await Promise.all([getAllBets(env.DB), getPlayerBalancesMap(env.DB)]);
        let playerBets: BetHistoryRecord[] = [];
        if (targetPlayerId) {
          playerBets = allBets.filter((b) => b.playerId === targetPlayerId);
        }

        await broadcastToRoom(env, {
          scope: 'player_and_admins',
          targetPlayerId: targetPlayerId || undefined,
          playerMsg: { type: 'BET_PLACED', betRecord: betRecordOut, recentBets: playerBets, newBalance: updatedBalance },
          adminMsg: {
            type: 'BET_PLACED',
            betRecord: betRecordOut,
            recentBets: allBets,
            newBalance: updatedBalance,
            playerBalances: balances,
          },
        });

        return jsonResponse(req, env, { success: true, betRecord: betRecordOut, newBalance: updatedBalance });
      }

      // Direct Admin Balance Adjustment
      if (pathname === '/api/wallet/balance' && req.method === 'POST') {
        const auth = await requireAdminAuth(req, env);
        if (auth instanceof Response) return auth;
        const permErr = requirePermission(req, env, auth.admin, 'finance.manage');
        if (permErr) return permErr;

        const body = await readJsonBody<{ balance?: number; playerId?: string; note?: string }>(req);
        if (typeof body.balance !== 'number' || !Number.isFinite(body.balance) || body.balance < 0) {
          return jsonResponse(req, env, { error: 'Invalid balance value' }, 400);
        }
        if (!body.playerId) {
          return jsonResponse(req, env, { error: 'Valid target playerId is required for admin balance adjustment' }, 400);
        }

        const pRow = await env.DB.prepare('SELECT * FROM players WHERE id = ?')
          .bind(body.playerId)
          .first<Record<string, unknown>>();
        if (!pRow) {
          return jsonResponse(req, env, { error: 'Valid target playerId is required for admin balance adjustment' }, 400);
        }

        const nextBalance = Math.round(body.balance);
        const prevBalance = Math.round(Number(pRow.balance || 0));
        const delta = nextBalance - prevBalance;
        const nowMs = Date.now();
        const refId = `REF-ADJ-${formatPhnomPenhDate(nowMs).replace(/-/g, '')}-${generateSecureToken(3).toUpperCase()}`;

        const adjTx: TransactionRecord = {
          id: `tx-${nowMs}-${generateSecureToken(2)}`,
          playerId: String(pRow.id),
          adminId: auth.admin.id,
          adminUsername: auth.admin.username,
          referenceId: refId,
          userName: String(pRow.username),
          userPhone: String(pRow.phone || '—'),
          type: 'adjustment',
          amount: Math.abs(delta),
          method: 'Manual',
          status: 'approved',
          timestamp: nowMs,
          timeString: formatShortTime(nowMs),
          dateString: formatPhnomPenhDateTime(nowMs),
          note: body.note || `Admin Balance Adjustment (${prevBalance.toLocaleString()}៛ -> ${nextBalance.toLocaleString()}៛)`,
        };

        await env.DB.batch([
          env.DB.prepare('UPDATE players SET balance = ? WHERE id = ?').bind(nextBalance, String(pRow.id)),
          env.DB.prepare(
            `INSERT INTO transactions (id, player_id, admin_id, admin_username, reference_id, user_name, user_phone, type, amount, method, status, timestamp, time_string, date_string, note)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'adjustment', ?, 'Manual', 'approved', ?, ?, ?, ?)`
          ).bind(
            adjTx.id,
            adjTx.playerId!,
            adjTx.adminId!,
            adjTx.adminUsername!,
            adjTx.referenceId!,
            adjTx.userName,
            adjTx.userPhone,
            adjTx.amount,
            adjTx.timestamp,
            adjTx.timeString,
            adjTx.dateString!,
            adjTx.note!
          ),
        ]);

        await addAuditLog(env.DB, {
          actorId: auth.admin.id,
          actorUsername: auth.admin.username,
          actorRole: auth.admin.role,
          action: 'ADMIN_BALANCE_ADJUSTMENT',
          targetId: String(pRow.id),
          targetName: String(pRow.username),
          details: `កែសម្រួលសមតុល្យ ${String(pRow.username)} (${String(pRow.id)}): ${prevBalance.toLocaleString()}៛ -> ${nextBalance.toLocaleString()}៛ [Ref: ${refId}]`,
          ip: getClientIp(req),
        });

        const balances = await getPlayerBalancesMap(env.DB);
        await broadcastToRoom(env, {
          scope: 'player_and_admins',
          targetPlayerId: String(pRow.id),
          playerMsg: { type: 'BALANCE_UPDATED', newBalance: nextBalance },
          adminMsg: { type: 'BALANCE_UPDATED', newBalance: nextBalance, playerBalances: balances },
        });

        return jsonResponse(req, env, { success: true, balance: nextBalance, transaction: adjTx });
      }

      // Never return HTML for /api/* routes
      if (pathname.startsWith('/api/')) {
        return jsonResponse(req, env, { error: 'API endpoint not found', path: pathname }, 404);
      }

      return jsonResponse(req, env, { error: 'Not found', service: 'lottery12kh-api' }, 404);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Internal Server Error';
      console.error('[lottery12kh-api] Unhandled error:', message);
      return jsonResponse(req, env, { error: 'Internal Server Error', errorEn: 'Server error. Please try again later.', detail: message }, 500);
    }
  },
};
