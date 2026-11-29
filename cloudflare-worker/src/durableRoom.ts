import { DurableObject } from 'cloudflare:workers';
import type { DrawResult, Env, RoomRuntimeState, StoredPlayerAccount } from './types';
import { ANIMALS_DATA, generateRandomMix } from './types';
import {
  ensureSeeded,
  getAllBets,
  getAllPlayers,
  getAllTransactions,
  getLotteryHistory,
  getPlatformSettings,
  getPlayerBalancesMap,
  getPlayerBets,
  getPlayerTransactions,
  sanitizePlayer,
  settleRoundBetsInDb,
  validateAdminToken,
  validatePlayerToken,
  hasAdminPermission,
} from './db';
import { formatShortTime, parseCookies } from './utils';

interface SocketAttachment {
  role: 'guest' | 'player' | 'admin';
  accountId?: string;
  username?: string;
  portalMode: 'player' | 'admin';
}

interface InternalRoomData {
  currentRoundIndex: number;
  currentRoundTime: string;
  countdown: number;
  roundEndTimestamp: number;
  pauseRemainingMs: number | null;
  lastBroadcastCountdown: number;
  countdown10sBroadcastRound: number | null;
  isRevealing: boolean;
  revealStep: number;
  drawMix: number[];
  forcedWinningNumber: number | null;
  pendingWinningResult: DrawResult | null;
  phase: 'countdown' | 'revealing' | 'resetting';
  isRoundPaused: boolean;
  bettingLockoutSeconds: number;
  roundDurationSeconds: number;
}

export class LotteryRoom extends DurableObject<Env> {
  private room: InternalRoomData | null = null;
  private cachedHistory: DrawResult[] | null = null;

  private async getHistory(): Promise<DrawResult[]> {
    if (this.cachedHistory) return this.cachedHistory;
    this.cachedHistory = await getLotteryHistory(this.env.DB);
    return this.cachedHistory;
  }

  private async ensureInitialized(): Promise<InternalRoomData> {
    if (this.room) {
      return this.room;
    }

    await ensureSeeded(this.env.DB, this.env);

    const stored = await this.ctx.storage.get<InternalRoomData>('roomData');
    const settings = await getPlatformSettings(this.env.DB);
    const dbRound = await this.env.DB.prepare('SELECT * FROM round_state WHERE id = 1').first<Record<string, unknown>>();

    if (stored) {
      stored.isRoundPaused = settings.isRoundPaused;
      stored.bettingLockoutSeconds = settings.bettingLockoutSeconds;
      stored.roundDurationSeconds = settings.roundDurationSeconds;
      if (dbRound && dbRound.forced_winning_number !== undefined) {
        stored.forcedWinningNumber =
          dbRound.forced_winning_number != null ? Number(dbRound.forced_winning_number) : null;
      }
      this.room = stored;
      this.recomputeCountdown(this.room);
      return this.room;
    }

    const roundIndex = Number(dbRound?.current_round_index || 284);
    const roundTime = String(dbRound?.current_round_time || formatShortTime());
    const forced = dbRound?.forced_winning_number != null ? Number(dbRound.forced_winning_number) : null;
    const duration = Math.max(30, settings.roundDurationSeconds || 180);

    this.room = {
      currentRoundIndex: roundIndex,
      currentRoundTime: roundTime,
      countdown: duration,
      roundEndTimestamp: Date.now() + duration * 1000,
      pauseRemainingMs: null,
      lastBroadcastCountdown: duration,
      countdown10sBroadcastRound: null,
      isRevealing: false,
      revealStep: 0,
      drawMix: generateRandomMix(),
      forcedWinningNumber: forced,
      pendingWinningResult: null,
      phase: 'countdown',
      isRoundPaused: settings.isRoundPaused,
      bettingLockoutSeconds: settings.bettingLockoutSeconds,
      roundDurationSeconds: duration,
    };

    await this.saveRoom();
    await this.scheduleNextAlarm();
    return this.room;
  }

  private async saveRoom() {
    if (this.room) {
      await this.ctx.storage.put('roomData', this.room);
    }
  }

  private recomputeCountdown(r: InternalRoomData) {
    if (r.isRevealing) {
      r.countdown = 0;
      return;
    }
    if (r.isRoundPaused) {
      if (typeof r.pauseRemainingMs === 'number') {
        r.countdown = Math.max(0, Math.ceil(r.pauseRemainingMs / 1000));
      }
      return;
    }
    const remainingMs = r.roundEndTimestamp - Date.now();
    r.countdown = remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
  }

  private async scheduleNextAlarm() {
    const r = this.room;
    if (!r) return;

    if (r.phase === 'revealing') {
      await this.ctx.storage.setAlarm(Date.now() + 1100);
      return;
    }
    if (r.phase === 'resetting') {
      await this.ctx.storage.setAlarm(Date.now() + 5000);
      return;
    }
    if (r.isRoundPaused) {
      await this.ctx.storage.deleteAlarm();
      return;
    }

    const now = Date.now();
    const remainingMs = r.roundEndTimestamp - now;
    if (remainingMs <= -1100) {
      await this.ctx.storage.setAlarm(now + 50);
      return;
    }

    const hasClients = this.ctx.getWebSockets().length > 0;
    if (hasClients) {
      const nextWake = remainingMs > 0 ? Math.min(1000, Math.max(200, (remainingMs % 1000) || 1000)) : 1100;
      await this.ctx.storage.setAlarm(now + nextWake);
    } else {
      // No WebSocket clients connected: wake directly when round ends + 1.1s cue
      await this.ctx.storage.setAlarm(r.roundEndTimestamp + 1100);
    }
  }

  async alarm(): Promise<void> {
    const r = await this.ensureInitialized();

    if (r.phase === 'revealing') {
      if (r.revealStep < 11) {
        r.revealStep += 1;
        await this.saveRoom();
        this.broadcastPublic({ type: 'DRAW_STEP', revealStep: r.revealStep });
        await this.scheduleNextAlarm();
        return;
      }

      // Step 12: Final reveal + idempotent D1 settlement
      r.revealStep = 12;
      r.phase = 'resetting';
      const outcome = r.pendingWinningResult;

      if (outcome) {
        await settleRoundBetsInDb(this.env.DB, outcome);
        await this.env.DB.prepare(
          `INSERT OR REPLACE INTO lottery_history (round_id, round_index, time, number, animal, color, size, parity, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            outcome.roundId,
            outcome.roundIndex,
            outcome.time,
            outcome.number,
            outcome.animal,
            outcome.color,
            outcome.size,
            outcome.parity,
            outcome.timestamp
          )
          .run();

        this.cachedHistory = [outcome, ...(this.cachedHistory || []).filter((h) => h.roundId !== outcome.roundId)].slice(0, 200);
        await this.broadcastDrawFinished(outcome);
      }

      await this.saveRoom();
      await this.scheduleNextAlarm();
      return;
    }

    if (r.phase === 'resetting') {
      const settings = await getPlatformSettings(this.env.DB);
      const nextDuration = Math.max(30, settings.roundDurationSeconds || 180);
      r.isRevealing = false;
      r.revealStep = 0;
      r.pendingWinningResult = null;
      r.phase = 'countdown';
      r.countdown = nextDuration;
      r.roundEndTimestamp = Date.now() + nextDuration * 1000;
      r.pauseRemainingMs = null;
      r.lastBroadcastCountdown = nextDuration;
      r.countdown10sBroadcastRound = null;
      r.currentRoundIndex += 1;
      r.currentRoundTime = formatShortTime();
      r.drawMix = generateRandomMix();
      r.roundDurationSeconds = nextDuration;
      r.bettingLockoutSeconds = settings.bettingLockoutSeconds;
      r.isRoundPaused = settings.isRoundPaused;

      await this.env.DB.prepare(
        `UPDATE round_state SET current_round_index = ?, current_round_time = ?, forced_winning_number = NULL, updated_at = ? WHERE id = 1`
      )
        .bind(r.currentRoundIndex, r.currentRoundTime, Date.now())
        .run();

      await this.saveRoom();

      this.broadcastPublic({
        type: 'ROUND_RESET',
        currentRoundIndex: r.currentRoundIndex,
        countdown: r.countdown,
        roundEndTimestamp: r.roundEndTimestamp,
        serverNow: Date.now(),
        drawMix: r.drawMix,
      });

      await this.scheduleNextAlarm();
      return;
    }

    // Countdown phase
    if (r.isRoundPaused || r.isRevealing) return;

    const now = Date.now();
    const remainingMs = r.roundEndTimestamp - now;

    if (remainingMs <= -1100) {
      await this.executeDrawSequence();
      return;
    }

    const nextCountdown = remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
    r.countdown = nextCountdown;
    const lockout = r.bettingLockoutSeconds || 10;

    if (nextCountdown <= lockout && r.countdown10sBroadcastRound !== r.currentRoundIndex) {
      r.countdown10sBroadcastRound = r.currentRoundIndex;
      this.broadcastPublic({
        type: 'COUNTDOWN_10S_START',
        countdown: nextCountdown,
        currentRoundIndex: r.currentRoundIndex,
        roundEndTimestamp: r.roundEndTimestamp,
        serverNow: now,
        isBettingClosed: true,
      });
    }

    if (nextCountdown !== r.lastBroadcastCountdown) {
      r.lastBroadcastCountdown = nextCountdown;
      this.broadcastPublic({
        type: 'TICK',
        countdown: nextCountdown,
        currentRoundIndex: r.currentRoundIndex,
        roundEndTimestamp: r.roundEndTimestamp,
        serverNow: now,
        isBettingClosed: nextCountdown <= lockout,
      });
    }

    await this.saveRoom();
    await this.scheduleNextAlarm();
  }

  private async executeDrawSequence(explicitTarget?: number) {
    const r = await this.ensureInitialized();
    if (r.isRevealing) return;

    const targetNum = explicitTarget ?? r.forcedWinningNumber;
    let winningNum: number;
    let mix = generateRandomMix();

    if (targetNum && targetNum >= 1 && targetNum <= 12) {
      winningNum = targetNum;
      const remaining = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].filter((n) => n !== targetNum);
      for (let i = remaining.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
      }
      mix = [...remaining, targetNum];
      r.forcedWinningNumber = null;
      await this.env.DB.prepare('UPDATE round_state SET forced_winning_number = NULL WHERE id = 1').run();
    } else {
      winningNum = mix[11];
    }

    r.drawMix = mix;
    const animal = ANIMALS_DATA[winningNum];
    const timeStr = formatShortTime();
    const roundId = `2004#${r.currentRoundIndex}`;

    const outcomeResult: DrawResult = {
      roundId,
      roundIndex: r.currentRoundIndex,
      time: timeStr,
      number: winningNum,
      animal: animal.khmerName,
      color: animal.color,
      size: animal.size,
      parity: animal.parity,
      timestamp: Date.now(),
    };

    r.pendingWinningResult = outcomeResult;
    r.isRevealing = true;
    r.phase = 'revealing';
    r.countdown = 0;
    r.revealStep = 1;

    await this.saveRoom();

    this.broadcastPublic({
      type: 'DRAW_STARTED',
      outcomeResult,
      drawMix: mix,
      revealStep: 1,
    });

    await this.scheduleNextAlarm();
  }

  private sendJson(ws: WebSocket, message: object) {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // ignore closed socket
    }
  }

  private broadcastPublic(message: object) {
    const data = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(data);
      } catch {
        // ignore
      }
    }
  }

  private broadcastAdminOnly(message: object) {
    const data = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att?.role === 'admin') {
        try {
          ws.send(data);
        } catch {
          // ignore
        }
      }
    }
  }

  private async broadcastDrawFinished(outcomeResult: DrawResult) {
    const history = await this.getHistory();
    const publicBase = {
      type: 'DRAW_FINISHED',
      outcomeResult,
      revealStep: 12,
      newHistory: history,
    };

    const sockets = this.ctx.getWebSockets();
    const hasAdmin = sockets.some((ws) => (ws.deserializeAttachment() as SocketAttachment | null)?.role === 'admin');
    const allBets = hasAdmin ? await getAllBets(this.env.DB) : [];
    const playerBalances = hasAdmin ? await getPlayerBalancesMap(this.env.DB) : {};
    const players = await getAllPlayers(this.env.DB);

    for (const ws of sockets) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att?.role === 'admin') {
        this.sendJson(ws, {
          ...publicBase,
          recentBets: allBets,
          newBalance: playerBalances['P0001001'] ?? 0,
          playerBalances,
        });
      } else if (att?.role === 'player' && att.accountId) {
        const player = players.find((p) => p.id === att.accountId);
        if (player) {
          const pBets = await getPlayerBets(this.env.DB, player);
          this.sendJson(ws, {
            ...publicBase,
            recentBets: pBets,
            newBalance: player.balance,
          });
        } else {
          this.sendJson(ws, publicBase);
        }
      } else {
        this.sendJson(ws, publicBase);
      }
    }
  }

  private async buildStatePayload(player: StoredPlayerAccount | null, isAdmin: boolean) {
    const r = await this.ensureInitialized();
    this.recomputeCountdown(r);
    const history = await this.getHistory();

    const basePublic = {
      currentRoundIndex: r.currentRoundIndex,
      currentRoundTime: r.currentRoundTime,
      countdown: r.countdown,
      roundEndTimestamp: r.roundEndTimestamp,
      serverNow: Date.now(),
      isRevealing: r.isRevealing,
      revealStep: r.revealStep,
      drawMix: r.drawMix,
      pendingWinningResult: r.pendingWinningResult,
      history,
      isBettingClosed: r.countdown <= r.bettingLockoutSeconds || r.isRevealing || r.isRoundPaused,
      isRoundPaused: r.isRoundPaused,
    };

    if (isAdmin) {
      const [recentBets, transactions, playerBalances] = await Promise.all([
        getAllBets(this.env.DB),
        getAllTransactions(this.env.DB),
        getPlayerBalancesMap(this.env.DB),
      ]);
      return {
        ...basePublic,
        forcedWinningNumber: r.forcedWinningNumber,
        balance: playerBalances['P0001001'] ?? 0,
        authenticatedPlayer: null,
        playerBalances,
        recentBets,
        transactions,
      };
    }

    if (player) {
      const [recentBets, transactions, sanitized] = await Promise.all([
        getPlayerBets(this.env.DB, player),
        getPlayerTransactions(this.env.DB, player),
        sanitizePlayer(this.env.DB, player),
      ]);
      return {
        ...basePublic,
        forcedWinningNumber: null,
        balance: player.balance,
        authenticatedPlayer: sanitized,
        recentBets,
        transactions,
      };
    }

    return {
      ...basePublic,
      forcedWinningNumber: null,
      balance: 0,
      authenticatedPlayer: null,
      recentBets: [],
      transactions: [],
    };
  }

  private async sendScopedInitState(ws: WebSocket, att: SocketAttachment) {
    if (att.role === 'admin') {
      const payload = await this.buildStatePayload(null, true);
      this.sendJson(ws, { type: 'INIT_STATE', payload });
      return;
    }
    if (att.role === 'player' && att.accountId) {
      const row = await this.env.DB.prepare('SELECT * FROM players WHERE id = ?')
        .bind(att.accountId)
        .first<Record<string, unknown>>();
      const player = row
        ? {
            id: String(row.id),
            username: String(row.username),
            displayName: String(row.display_name),
            phone: String(row.phone || '—'),
            passwordHash: String(row.password_hash),
            status: (String(row.status) === 'disabled' ? 'disabled' : 'active') as 'active' | 'disabled',
            balance: Math.round(Number(row.balance || 0)),
            betsCount7d: Number(row.bets_count_7d || 0),
            createdAt: String(row.created_at),
            lastLogin: row.last_login ? String(row.last_login) : null,
            sessionVersion: Number(row.session_version || 1),
          }
        : null;
      const payload = await this.buildStatePayload(player, false);
      this.sendJson(ws, { type: 'INIT_STATE', payload });
      return;
    }
    const payload = await this.buildStatePayload(null, false);
    this.sendJson(ws, { type: 'INIT_STATE', payload });
  }

  private async resolveAttachment(opts: {
    portalMode?: 'player' | 'admin';
    playerToken?: string | null;
    adminToken?: string | null;
  }): Promise<SocketAttachment> {
    const portalMode = opts.portalMode === 'admin' ? 'admin' : 'player';
    if (portalMode === 'admin') {
      const admin = await validateAdminToken(this.env.DB, opts.adminToken);
      if (admin) {
        return { role: 'admin', accountId: admin.id, username: admin.username, portalMode };
      }
    } else {
      const player = await validatePlayerToken(this.env.DB, opts.playerToken);
      if (player) {
        return { role: 'player', accountId: player.id, username: player.username, portalMode };
      }
    }
    return { role: 'guest', portalMode };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // WebSocket upgrade
    if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      await this.ensureInitialized();
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);

      const cookies = parseCookies(request.headers.get('cookie'));
      const portalParam = url.searchParams.get('portal');
      const queryToken = url.searchParams.get('token');
      const portalMode: 'player' | 'admin' = portalParam === 'admin' ? 'admin' : 'player';

      const att = await this.resolveAttachment({
        portalMode,
        playerToken: (portalMode === 'player' ? queryToken : null) || cookies['l12kh_player_sid'] || null,
        adminToken: (portalMode === 'admin' ? queryToken : null) || cookies['l12kh_admin_sid'] || null,
      });

      this.ctx.acceptWebSocket(server);
      server.serializeAttachment(att);

      await this.sendScopedInitState(server, att);
      await this.scheduleNextAlarm();

      return new Response(null, { status: 101, webSocket: client });
    }

    // Internal HTTP RPCs from Worker routes
    const r = await this.ensureInitialized();

    if (url.pathname === '/internal/history') {
      const history = await this.getHistory();
      return Response.json(history);
    }

    if (url.pathname === '/internal/history-refresh' && request.method === 'POST') {
      this.cachedHistory = await getLotteryHistory(this.env.DB);
      return Response.json({ ok: true, count: this.cachedHistory.length });
    }

    if (url.pathname === '/internal/state') {
      this.recomputeCountdown(r);
      const state: RoomRuntimeState = {
        currentRoundIndex: r.currentRoundIndex,
        currentRoundTime: r.currentRoundTime,
        countdown: r.countdown,
        roundEndTimestamp: r.roundEndTimestamp,
        pauseRemainingMs: r.pauseRemainingMs,
        isRevealing: r.isRevealing,
        revealStep: r.revealStep,
        drawMix: r.drawMix,
        forcedWinningNumber: r.forcedWinningNumber,
        pendingWinningResult: r.pendingWinningResult,
        isRoundPaused: r.isRoundPaused,
        bettingLockoutSeconds: r.bettingLockoutSeconds,
        roundDurationSeconds: r.roundDurationSeconds,
        connectedClients: this.ctx.getWebSockets().length,
      };
      return Response.json(state);
    }

    if (url.pathname === '/internal/set-result' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { number?: number | null };
      r.forcedWinningNumber =
        typeof body.number === 'number' && body.number >= 1 && body.number <= 12 ? body.number : null;
      await this.env.DB.prepare('UPDATE round_state SET forced_winning_number = ? WHERE id = 1')
        .bind(r.forcedWinningNumber)
        .run();
      await this.saveRoom();
      this.broadcastAdminOnly({
        type: 'FORCED_RESULT_UPDATED',
        forcedWinningNumber: r.forcedWinningNumber,
      });
      return Response.json({ ok: true, forcedWinningNumber: r.forcedWinningNumber });
    }

    if (url.pathname === '/internal/force-draw' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { targetNumber?: number };
      await this.executeDrawSequence(body.targetNumber);
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/pause-resume' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { paused?: boolean };
      const nextPaused = typeof body.paused === 'boolean' ? body.paused : !r.isRoundPaused;
      r.isRoundPaused = nextPaused;

      if (nextPaused) {
        r.pauseRemainingMs = Math.max(0, r.roundEndTimestamp - Date.now());
        r.countdown = Math.ceil(r.pauseRemainingMs / 1000);
      } else {
        const resumeMs =
          typeof r.pauseRemainingMs === 'number'
            ? r.pauseRemainingMs
            : Math.max(1000, r.countdown * 1000);
        r.roundEndTimestamp = Date.now() + resumeMs;
        r.pauseRemainingMs = null;
      }

      await this.env.DB.prepare('UPDATE platform_settings SET is_round_paused = ? WHERE id = 1')
        .bind(nextPaused ? 1 : 0)
        .run();
      await this.saveRoom();
      await this.scheduleNextAlarm();

      this.broadcastPublic({
        type: 'TICK',
        countdown: r.countdown,
        currentRoundIndex: r.currentRoundIndex,
        roundEndTimestamp: r.roundEndTimestamp,
        serverNow: Date.now(),
        isBettingClosed: r.countdown <= r.bettingLockoutSeconds || r.isRoundPaused,
        isRoundPaused: r.isRoundPaused,
      });

      return Response.json({ ok: true, isRoundPaused: r.isRoundPaused });
    }

    if (url.pathname === '/internal/settings-updated' && request.method === 'POST') {
      const settings = await getPlatformSettings(this.env.DB);
      r.roundDurationSeconds = settings.roundDurationSeconds;
      r.bettingLockoutSeconds = settings.bettingLockoutSeconds;
      r.isRoundPaused = settings.isRoundPaused;
      await this.saveRoom();
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/broadcast' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {
        scope: 'public' | 'admin' | 'player_and_admins';
        targetPlayerId?: string;
        publicMsg?: object;
        adminMsg?: object;
        playerMsg?: object;
      };

      if (body.scope === 'public' && body.publicMsg) {
        this.broadcastPublic(body.publicMsg);
      } else if (body.scope === 'admin' && body.adminMsg) {
        this.broadcastAdminOnly(body.adminMsg);
      } else if (body.scope === 'player_and_admins') {
        for (const ws of this.ctx.getWebSockets()) {
          const att = ws.deserializeAttachment() as SocketAttachment | null;
          if (att?.role === 'admin' && body.adminMsg) {
            this.sendJson(ws, body.adminMsg);
          } else if (
            att?.role === 'player' &&
            body.targetPlayerId &&
            att.accountId === body.targetPlayerId &&
            body.playerMsg
          ) {
            this.sendJson(ws, body.playerMsg);
          }
        }
      }
      return Response.json({ ok: true });
    }

    return new Response('Not found', { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, rawMessage: string | ArrayBuffer): Promise<void> {
    try {
      const text = typeof rawMessage === 'string' ? rawMessage : new TextDecoder().decode(rawMessage);
      const msg = JSON.parse(text) as {
        type: string;
        payload?: { number?: number | null; targetNumber?: number };
        token?: string;
        portalMode?: 'player' | 'admin';
        playerToken?: string | null;
        adminToken?: string | null;
      };

      switch (msg.type) {
        case 'PING':
          this.sendJson(ws, { type: 'PONG', timestamp: Date.now() });
          break;
        case 'AUTH': {
          const att = await this.resolveAttachment({
            portalMode: msg.portalMode,
            playerToken: msg.playerToken,
            adminToken: msg.adminToken,
          });
          ws.serializeAttachment(att);
          await this.sendScopedInitState(ws, att);
          break;
        }
        case 'SET_FORCED_RESULT': {
          const admin = await validateAdminToken(this.env.DB, msg.token);
          if (admin && hasAdminPermission(admin, 'results.manage')) {
            const r = await this.ensureInitialized();
            r.forcedWinningNumber =
              typeof msg.payload?.number === 'number' && msg.payload.number >= 1 && msg.payload.number <= 12
                ? msg.payload.number
                : null;
            await this.env.DB.prepare('UPDATE round_state SET forced_winning_number = ? WHERE id = 1')
              .bind(r.forcedWinningNumber)
              .run();
            await this.saveRoom();
            this.broadcastAdminOnly({
              type: 'FORCED_RESULT_UPDATED',
              forcedWinningNumber: r.forcedWinningNumber,
            });
          }
          break;
        }
        case 'FORCE_DRAW_NOW': {
          const admin = await validateAdminToken(this.env.DB, msg.token);
          if (admin && hasAdminPermission(admin, 'results.manage')) {
            await this.executeDrawSequence(msg.payload?.targetNumber);
          }
          break;
        }
      }
    } catch {
      // ignore malformed frames
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, _wasClean: boolean): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // ignore
    }
  }

  async webSocketError(_ws: WebSocket, _error: unknown): Promise<void> {
    // ignore
  }
}
