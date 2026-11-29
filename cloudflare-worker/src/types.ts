export interface Env {
  DB: D1Database;
  LOTTERY_ROOM: DurableObjectNamespace;
  ALLOWED_ORIGINS?: string;
  ENVIRONMENT?: string;
  INITIAL_MANAGER_PASSWORD?: string;
  SEED_DEFAULT_ACCOUNTS?: string;
}

export type ColorGroup = 'red' | 'green' | 'blue';
export type SizeGroup = 'small' | 'big';
export type ParityGroup = 'odd' | 'even';
export type BetCategory =
  | 'small'
  | 'big'
  | 'odd'
  | 'even'
  | 'color_red'
  | 'color_green'
  | 'color_blue'
  | `animal_${number}`;

export interface AnimalData {
  number: number;
  khmerName: string;
  animalEn: string;
  color: ColorGroup;
  size: SizeGroup;
  parity: ParityGroup;
  odds: number;
}

export const ANIMALS_DATA: Record<number, AnimalData> = {
  1: { number: 1, khmerName: 'ជូត', animalEn: 'Rat', color: 'red', size: 'small', parity: 'odd', odds: 11 },
  2: { number: 2, khmerName: 'ឆ្លូវ', animalEn: 'Ox', color: 'green', size: 'small', parity: 'even', odds: 11 },
  3: { number: 3, khmerName: 'ខាល', animalEn: 'Tiger', color: 'blue', size: 'small', parity: 'odd', odds: 11 },
  4: { number: 4, khmerName: 'ថោះ', animalEn: 'Rabbit', color: 'red', size: 'small', parity: 'even', odds: 11 },
  5: { number: 5, khmerName: 'រោង', animalEn: 'Dragon', color: 'green', size: 'small', parity: 'odd', odds: 11 },
  6: { number: 6, khmerName: 'ម្សាញ់', animalEn: 'Snake', color: 'blue', size: 'small', parity: 'even', odds: 11 },
  7: { number: 7, khmerName: 'មមី', animalEn: 'Horse', color: 'red', size: 'big', parity: 'odd', odds: 11 },
  8: { number: 8, khmerName: 'មមែ', animalEn: 'Goat', color: 'green', size: 'big', parity: 'even', odds: 11 },
  9: { number: 9, khmerName: 'វក', animalEn: 'Monkey', color: 'blue', size: 'big', parity: 'odd', odds: 11 },
  10: { number: 10, khmerName: 'រកា', animalEn: 'Rooster', color: 'red', size: 'big', parity: 'even', odds: 11 },
  11: { number: 11, khmerName: 'ច', animalEn: 'Dog', color: 'green', size: 'big', parity: 'odd', odds: 11 },
  12: { number: 12, khmerName: 'កុរ', animalEn: 'Pig', color: 'blue', size: 'big', parity: 'even', odds: 11 },
};

export interface DrawResult {
  roundId: string;
  roundIndex: number;
  time: string;
  number: number;
  animal: string;
  color: ColorGroup;
  size: SizeGroup;
  parity: ParityGroup;
  timestamp: number;
}

export interface BetItem {
  type: BetCategory;
  label: string;
  amount: number;
  odds: number;
  potentialWin?: number;
  won: boolean;
  payout: number;
}

export interface BetHistoryRecord {
  id: string;
  roundId: string;
  time: string;
  placedTimestamp?: number;
  settledAt?: string;
  settledTimestamp?: number;
  playerId?: string;
  username?: string;
  acceptedOdds?: number;
  bets: BetItem[];
  totalStake: number;
  totalPotentialPayout: number;
  totalPayout: number;
  netProfit: number;
  resultNumber?: number;
  status: 'won' | 'lost' | 'pending' | 'refunded' | 'voided';
  voidReason?: string;
}

export interface TransactionRecord {
  id: string;
  playerId?: string;
  adminId?: string;
  adminUsername?: string;
  referenceId?: string;
  userName: string;
  userPhone: string;
  type: 'deposit' | 'withdrawal' | 'adjustment';
  amount: number;
  method: 'ABA Bank' | 'Wing' | 'ACLEDA' | 'TrueMoney' | 'Cash' | 'Manual';
  status: 'pending' | 'approved' | 'rejected';
  timestamp: number;
  timeString: string;
  dateString?: string;
  note?: string;
}

export type AccountStatus = 'active' | 'disabled';
export type AdminRole = 'super_admin' | 'operations_admin' | 'finance_auditor';
export type MasterRole = 'MASTER_1' | 'MASTER_2';

export interface StoredPlayerAccount {
  id: string;
  username: string;
  nickname?: string;
  displayName: string;
  phone: string;
  passwordHash: string;
  status: AccountStatus;
  balance: number;
  betsCount7d: number;
  createdAt: string;
  lastLogin: string | null;
  sessionVersion: number;
  mustChangePassword?: boolean;
  parentMasterId?: string | null;
  parentMasterRole?: MasterRole | null;
  createdById?: string | null;
  createdByRole?: string | null;
  createdByUsername?: string | null;
}

export interface StoredMasterAccount {
  id: string;
  username: string;
  nickname?: string;
  usernamePrefix: string;
  displayName: string;
  role: MasterRole;
  parentMasterId: string | null;
  createdById: string;
  createdByUsername: string;
  passwordHash: string;
  status: AccountStatus;
  balance: number;
  mustChangePassword: boolean;
  canCreateMaster2: boolean;
  createdAt: string;
  lastLogin: string | null;
  sessionVersion: number;
}

export interface WalletLedgerEntry {
  id: string;
  referenceId: string;
  transferKind:
    | 'admin_fund_master'
    | 'admin_withdraw_master'
    | 'master1_fund_master2'
    | 'master1_withdraw_master2'
    | 'master_fund_player'
    | 'master_withdraw_player';
  operatorId: string;
  operatorUsername: string;
  operatorRole: string;
  sourceType: 'ADMIN_TREASURY' | 'MASTER' | 'PLAYER';
  sourceId: string;
  sourceUsername: string;
  targetType: 'MASTER' | 'PLAYER' | 'ADMIN_TREASURY';
  targetId: string;
  targetUsername: string;
  amount: number;
  sourceBalanceBefore: number | null;
  sourceBalanceAfter: number | null;
  targetBalanceBefore: number | null;
  targetBalanceAfter: number | null;
  note: string;
  status: string;
  timestamp: number;
  dateString: string;
}

export interface StoredAdminAccount {
  id: string;
  username: string;
  nickname?: string;
  displayName: string;
  role: AdminRole;
  permissions: string[];
  passwordHash: string;
  status: AccountStatus;
  createdAt: string;
  lastLogin: string | null;
  sessionVersion: number;
}

export interface SessionRecord {
  token: string;
  csrfToken: string;
  accountId: string;
  username: string;
  role: 'player' | AdminRole | MasterRole;
  sessionVersion: number;
  createdAt: number;
  expiresAt: number;
  ip: string;
  userAgent: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: number;
  timeString: string;
  actorId: string;
  actorUsername: string;
  actorRole: string;
  action: string;
  targetId?: string;
  targetName?: string;
  details: string;
  ip?: string;
}

export interface PlatformSettings {
  roundDurationSeconds: number;
  bettingLockoutSeconds: number;
  isRoundPaused: boolean;
  minBetRiel: number;
  maxBetRiel: number;
  animalOdds: number;
  colorOdds: number;
  sizeParityOdds: number;
  maintenanceMode: boolean;
  sessionTimeoutMinutes: number;
}

export interface RoomRuntimeState {
  currentRoundIndex: number;
  currentRoundTime: string;
  countdown: number;
  roundEndTimestamp: number;
  pauseRemainingMs: number | null;
  isRevealing: boolean;
  revealStep: number;
  drawMix: number[];
  forcedWinningNumber: number | null;
  pendingWinningResult: DrawResult | null;
  isRoundPaused: boolean;
  bettingLockoutSeconds: number;
  roundDurationSeconds: number;
  connectedClients: number;
}

export function checkIsCategoryWon(catKey: BetCategory, outcomeNumber: number): boolean {
  if (!catKey || typeof catKey !== 'string') return false;
  const outcome = ANIMALS_DATA[outcomeNumber];
  if (!outcome) return false;
  if (catKey === 'small') return outcome.size === 'small';
  if (catKey === 'big') return outcome.size === 'big';
  if (catKey === 'odd') return outcome.parity === 'odd';
  if (catKey === 'even') return outcome.parity === 'even';
  if (catKey === 'color_red') return outcome.color === 'red';
  if (catKey === 'color_green') return outcome.color === 'green';
  if (catKey === 'color_blue') return outcome.color === 'blue';
  if (catKey.startsWith('animal_')) {
    const betNum = parseInt(catKey.replace('animal_', ''), 10);
    return betNum === outcomeNumber;
  }
  return false;
}

export function generateRandomMix(): number[] {
  const numbers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  for (let i = numbers.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [numbers[i], numbers[j]] = [numbers[j], numbers[i]];
  }
  return numbers;
}
