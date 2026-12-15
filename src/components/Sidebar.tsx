import React from 'react';
import { Trash2 } from 'lucide-react';
import { DrawResult, BetHistoryRecord, BettingSlipItem } from '../types';

interface SidebarProps {
  playerUsername?: string;
  balance: number;
  activeBetsTotal: number;
  latestResults: DrawResult[];
  recentBets: BetHistoryRecord[];
  currentCambodiaDate?: string;
  bettingSlip?: BettingSlipItem[];
  isConfirmingSlip?: boolean;
  isBettingClosed?: boolean;
  slipFeedback?: { type: 'success' | 'error'; message: string } | null;
  onDeleteSlipItem?: (itemId: string) => void;
  onClearSlip?: () => void;
  onConfirmSlip?: () => void;
  onRefreshResults: () => void;
  onClearBetsHistory?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  playerUsername,
  balance,
  activeBetsTotal,
  latestResults,
  recentBets,
  currentCambodiaDate,
  bettingSlip = [],
  isConfirmingSlip = false,
  isBettingClosed = false,
  slipFeedback = null,
  onDeleteSlipItem,
  onClearSlip,
  onConfirmSlip,
  onRefreshResults,
  onClearBetsHistory,
}) => {
  // Format KHR currency (e.g. 50,000៛)
  const formatKHR = (amount: number) => {
    return `${amount.toLocaleString()}៛`;
  };

  // Format Cambodia timezone (UTC+7) date key for grouping betting history by day
  const formatCambodiaDay = (ts?: number) => {
    if (!ts || !Number.isFinite(ts)) return null;
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Phnom_Penh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(ts));
    } catch {
      return null;
    }
  };

  // Deduplicate by ID, keep newest betting records at the top, and show only current Cambodia day
  const activeCambodiaDate = currentCambodiaDate || formatCambodiaDay(Date.now()) || '';

  const todaysBets = React.useMemo(() => {
    const seen = new Set<string>();
    const unique: BetHistoryRecord[] = [];
    for (const b of recentBets) {
      if (!b?.id || seen.has(b.id)) continue;
      seen.add(b.id);
      const betDay = formatCambodiaDay(b.placedTimestamp || b.settledTimestamp);
      if (betDay === activeCambodiaDate) {
        unique.push(b);
      }
    }
    return unique.sort((a, b) => {
      const ta = a.placedTimestamp || a.settledTimestamp || 0;
      const tb = b.placedTimestamp || b.settledTimestamp || 0;
      return tb - ta;
    });
  }, [recentBets, activeCambodiaDate]);

  return (
    <div className="w-full lg:w-[290px] xl:w-[320px] bg-white border-r border-[#94a3b8] flex flex-col select-none text-sm">
      {/* Top Account Header Card */}
      <div className="p-3.5 border-b border-[#cbd5e1] bg-slate-50">
        <div className="flex items-center justify-between text-[#1e40af] font-bold text-xs sm:text-sm mb-2.5">
          <span data-testid="sidebar-player-username">2026-11-01 (៛) {playerUsername || '—'}</span>
          <button
            onClick={onRefreshResults}
            className="text-slate-500 hover:text-blue-600 transition-transform active:rotate-180"
            title="Refresh Account Info"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </button>
        </div>

        {/* Row 1: Balance (សមតុល្យទឹកប្រាក់) */}
        <div className="flex items-center justify-between py-1.5 border-b border-dashed border-slate-200">
          <span className="text-slate-700 font-semibold text-xs sm:text-sm">សមតុល្យទឹកប្រាក់</span>
          <div className="flex items-center gap-2">
            <span className="text-[#16a34a] font-extrabold text-sm sm:text-base">
              {formatKHR(balance)}
            </span>
          </div>
        </div>

        {/* Row 2: Betting in play (លុយកំពុងភ្នាល់) */}
        <div className="flex items-center justify-between py-1.5">
          <span className="text-slate-700 font-semibold text-xs sm:text-sm">លុយកំពុងភ្នាល់</span>
          <span className="text-[#16a34a] font-extrabold text-sm sm:text-base">
            {formatKHR(activeBetsTotal)}
          </span>
        </div>
      </div>

      {/* Latest Results Section (លទ្ធផលចុងក្រោយ) */}
      <div className="flex-1 flex flex-col">
        <div className="flex items-center justify-between px-3.5 py-2 bg-[#e2e8f0] text-slate-800 font-extrabold border-y border-[#cbd5e1]">
          <span className="text-sm sm:text-base font-extrabold">លទ្ធផលចុងក្រោយ</span>
          <button
            onClick={onRefreshResults}
            className="text-slate-600 hover:text-blue-700 transition-transform active:rotate-180"
            title="Refresh Results"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </button>
        </div>

        {/* Results List (3 lines max so betting slip & history have room) */}
        <div className="divide-y divide-slate-100 bg-white">
          {latestResults.slice(0, 3).map((res, idx) => {
            const isBig = res.size === 'big';
            const colorBadgeBg =
              res.color === 'red'
                ? 'bg-[#ef4444]'
                : res.color === 'green'
                ? 'bg-[#16a34a]'
                : 'bg-[#1e40af]';

            const colorKhmer =
              res.color === 'red' ? 'ក្រហម' : res.color === 'green' ? 'បៃតង' : 'ខៀវ';

            const isNewest = idx === 0;

            return (
              <div
                key={`${res.roundId}-${res.timestamp || idx}`}
                className={`px-3.5 py-2.5 flex items-center justify-between text-xs sm:text-sm transition-colors ${
                  isNewest ? 'bg-amber-50/80 border-l-4 border-amber-500 font-bold' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-1.5 font-bold text-slate-700 text-xs sm:text-sm">
                  {isNewest && (
                    <span className="px-1.5 py-0.5 bg-red-600 text-yellow-200 text-[10px] font-black rounded-sm animate-pulse shadow-xs">
                      ថ្មី
                    </span>
                  )}
                  <span className="tracking-tight">{res.roundId}</span>
                  <span className="text-slate-500 font-medium text-[11px] sm:text-xs">{res.time}</span>
                </div>

                <div className="flex items-center gap-2">
                  {/* Size Pill */}
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-black text-white shadow-xs ${
                      isBig ? 'bg-[#ec4899]' : 'bg-[#06b6d4]'
                    }`}
                  >
                    {isBig ? 'ធំ' : 'តូច'}
                  </span>

                  <span className="text-slate-300 text-xs">|</span>

                  {/* Color Pill */}
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-black text-white shadow-xs ${colorBadgeBg}`}
                  >
                    {colorKhmer}
                  </span>

                  <span className="text-slate-300 text-xs">|</span>

                  {/* Winning Number */}
                  <span className="font-black text-slate-900 text-xs sm:text-sm md:text-base">
                    លេខ {res.number}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Two-Step Temporary Betting Slip (ការភ្នាល់ថ្មី) — Matches Screenshot 2 */}
        <div className="mt-2 border-t border-[#cbd5e1] bg-white" data-testid="betting-slip-section">
          <div className="flex items-center justify-between px-3 py-2 bg-[#f8fafc] border-b border-[#cbd5e1]">
            <div className="flex items-center gap-2">
              <span className="text-sm sm:text-base font-extrabold text-slate-900">ការភ្នាល់ថ្មី</span>
              <span
                data-testid="betting-slip-count"
                className="bg-blue-50 text-blue-700 px-2 py-0.5 rounded text-xs font-bold border border-blue-200"
              >
                {bettingSlip.length}
              </span>
            </div>
            <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
              Unconfirmed
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-center text-xs border-collapse">
              <thead>
                <tr className="bg-[#1e3a8a] text-white font-bold">
                  <th className="py-1.5 px-2">ចំនួន</th>
                  <th className="py-1.5 px-2">ប្រភេទភ្នាល់</th>
                  <th className="py-1.5 px-2">លុយភ្នាល់</th>
                  <th className="py-1.5 px-2">លុប</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 bg-white">
                {bettingSlip.length === 0 ? (
                  <tr data-testid="betting-slip-empty">
                    <td colSpan={4} className="py-3 px-2 text-slate-400 italic text-xs">
                      សូមជ្រើសរើសលេខភ្នាល់ខាងស្តាំ (Select numbers to add to slip)
                    </td>
                  </tr>
                ) : (
                  bettingSlip.map((item, idx) => (
                    <tr key={item.id} data-testid={`betting-slip-row-${idx}`} className="hover:bg-slate-50 text-sm">
                      <td className="py-2 px-2 font-black text-slate-900 text-base">{idx + 1}</td>
                      <td className="py-2 px-2 font-black text-slate-900 text-sm sm:text-base">{item.displayNumber}</td>
                      <td className="py-2 px-2 font-extrabold text-slate-900 text-sm sm:text-base whitespace-nowrap">
                        {formatKHR(item.amount)} × {item.odds}
                      </td>
                      <td className="py-1.5 px-2">
                        <button
                          type="button"
                          data-testid={`slip-delete-${idx}`}
                          onClick={() => onDeleteSlipItem?.(item.id)}
                          className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-[#b91c1c] hover:bg-[#dc2626] text-white shadow cursor-pointer transition-colors"
                          title="លុប (Delete)"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot>
                <tr className="bg-[#dbeafe] text-slate-900 font-black border-t border-[#93c5fd] text-sm sm:text-base">
                  <td colSpan={2} className="py-2 px-3 text-left">
                    សរុប (Total)
                  </td>
                  <td colSpan={2} data-testid="betting-slip-total" className="py-2 px-3 text-right font-mono text-base font-black">
                    {formatKHR(bettingSlip.reduce((sum, it) => sum + it.amount, 0))}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {slipFeedback && (
            <div
              data-testid="betting-slip-feedback"
              className={`mx-2.5 mt-2 px-2.5 py-1.5 rounded text-xs font-bold border ${
                slipFeedback.type === 'success'
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                  : 'bg-rose-50 text-rose-800 border-rose-300'
              }`}
            >
              {slipFeedback.message}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 p-2.5 bg-white border-b border-[#cbd5e1]">
            <button
              type="button"
              data-testid="slip-clear-all"
              disabled={bettingSlip.length === 0 || isConfirmingSlip}
              onClick={() => onClearSlip?.()}
              className="py-2 px-2 rounded bg-[#16a34a] hover:bg-[#15803d] disabled:opacity-50 text-white font-extrabold text-xs shadow cursor-pointer transition-colors"
            >
              លុបទាំងអស់ (Clear All)
            </button>
            <button
              type="button"
              data-testid="slip-confirm-bet"
              disabled={bettingSlip.length === 0 || isConfirmingSlip || isBettingClosed}
              onClick={() => onConfirmSlip?.()}
              className="py-2 px-2 rounded bg-[#0284c7] hover:bg-[#0369a1] disabled:opacity-50 text-white font-extrabold text-xs shadow cursor-pointer transition-colors"
            >
              {isConfirmingSlip ? 'កំពុងបញ្ជាក់...' : 'បញ្ជាក់ការភ្នាល់ (Confirm Bet)'}
            </button>
          </div>
        </div>

        {/* Confirmed Betting History Section (ទើបភ្នាល់ / ប្រវត្តិភ្នាល់) */}
        <div className="flex items-center justify-between px-3.5 py-2 bg-[#e2e8f0] text-slate-800 font-extrabold border-b border-[#cbd5e1]">
          <div className="flex items-center gap-2">
            <span className="text-sm sm:text-base">ទើបភ្នាល់</span>
            <span
              data-testid="betting-history-count"
              className="bg-white text-blue-700 px-2 py-0.5 rounded text-xs font-bold border border-slate-300"
            >
              {todaysBets.length}
            </span>
            <span className="text-slate-500 text-xs font-medium">(Confirmed)</span>
          </div>
          <div className="flex items-center gap-2">
            {todaysBets.length > 0 && onClearBetsHistory && (
              <button
                type="button"
                onClick={onClearBetsHistory}
                className="text-slate-500 hover:text-rose-600 transition-colors text-xs underline font-semibold"
                title="លុបប្រវត្តិភ្នាល់ (Clear History)"
              >
                លុប
              </button>
            )}
            <button
              type="button"
              onClick={onRefreshResults}
              className="text-slate-600 hover:text-blue-700 transition-transform active:rotate-180"
              title="Refresh Results"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
            </button>
          </div>
        </div>

        {/* Confirmed Bets List */}
        <div
          data-testid="betting-history-list"
          className="divide-y divide-slate-200 bg-white max-h-[380px] overflow-y-auto overscroll-contain scrollbar-thin"
        >
          {todaysBets.length === 0 ? (
            <div data-testid="betting-history-empty" className="p-4 text-center text-slate-400 text-sm italic">
              មិនទាន់មានប្រវត្តិភ្នាល់ថ្ងៃនេះទេ (No confirmed bets today.)
            </div>
          ) : (
            todaysBets.map((bet) => {
              const potentialWin =
                bet.totalPotentialPayout ||
                bet.bets.reduce((s, leg) => s + Math.round(leg.amount * (leg.odds || 1.95)), 0);

              return (
                <div
                  key={bet.id}
                  data-testid="betting-history-item"
                  className="p-3 flex flex-col gap-1.5 text-xs hover:bg-slate-50 transition-colors"
                >
                  {/* Top Row: Ticket ID, Round ID, Time & Status */}
                  <div className="flex justify-between items-center gap-1">
                    <div className="flex flex-col">
                      <span className="text-[11px] font-mono font-bold text-blue-700 underline">
                        #{bet.id}
                      </span>
                      <span className="font-bold text-xs text-slate-700">
                        {bet.roundId} <span className="text-slate-500 font-normal">{bet.time}</span>
                      </span>
                    </div>
                    <span
                      className={`font-bold px-2 py-0.5 rounded text-[11px] border ${
                        bet.status === 'won'
                          ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                          : bet.status === 'lost'
                          ? 'bg-rose-100 text-rose-800 border-rose-300 font-extrabold'
                          : bet.status === 'refunded' || bet.status === 'voided'
                          ? 'bg-slate-100 text-slate-700 border-slate-300'
                          : 'bg-amber-100 text-amber-800 border-amber-300'
                      }`}
                    >
                      {bet.status === 'won'
                        ? 'ឈ្នះ (Win)'
                        : bet.status === 'lost'
                        ? 'ចាញ់ (Loss)'
                        : bet.status === 'refunded' || bet.status === 'voided'
                        ? 'សងវិញ (Refunded)'
                        : 'កំពុងរង់ចាំ (Pending)'}
                    </span>
                  </div>

                  {/* Individual Betting Legs with per-bet Win/Loss in Khmer & Amount Won */}
                  <div className="space-y-1.5 bg-slate-50 rounded p-2 border border-slate-200/80">
                    {bet.bets.map((leg, i) => {
                      const isSettled = bet.status === 'won' || bet.status === 'lost';
                      const isLegWon = Boolean(leg.won || (leg.payout || 0) > 0);
                      const legPayout = leg.payout || (isLegWon ? Math.round(leg.amount * leg.odds) : 0);
                      return (
                        <div key={`${bet.id}-leg-${i}`} className="flex justify-between items-center gap-1.5 text-slate-800 text-xs sm:text-sm">
                          <span className="font-extrabold truncate max-w-[100px]" title={leg.label}>
                            {leg.label}
                          </span>
                          <span className="font-mono font-extrabold text-sm text-slate-900 whitespace-nowrap">
                            {formatKHR(leg.amount)} × {leg.odds}
                          </span>
                          <span className="font-extrabold text-xs sm:text-sm whitespace-nowrap">
                            {isSettled ? (
                              isLegWon ? (
                                <span className="text-emerald-700">ឈ្នះ +{formatKHR(legPayout)}</span>
                              ) : (
                                <span className="text-rose-600">ចាញ់</span>
                              )
                            ) : bet.status === 'refunded' || bet.status === 'voided' ? (
                              <span className="text-slate-500">សងវិញ</span>
                            ) : (
                              <span className="text-amber-700">រង់ចាំ</span>
                            )}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Bottom Row: Total Stake & Outcome */}
                  <div className="flex justify-between items-center text-slate-700 pt-1.5 border-t border-dashed border-slate-200 text-sm">
                    <div>
                      សរុប: <strong className="text-slate-900 font-black text-sm sm:text-base">{formatKHR(bet.totalStake)}</strong>
                    </div>
                    <div>
                      {bet.status === 'pending' ? (
                        <span className="text-emerald-700 font-bold text-xs sm:text-sm">
                          អាចឈ្នះ: <strong className="font-black text-sm sm:text-base text-emerald-800">{formatKHR(potentialWin)}</strong>
                        </span>
                      ) : bet.status === 'won' ? (
                        <span className="text-emerald-700 font-black text-sm sm:text-base">
                          +{formatKHR(bet.totalPayout)}
                        </span>
                      ) : bet.status === 'refunded' || bet.status === 'voided' ? (
                        <span className="text-slate-600 font-bold">Refunded (0៛)</span>
                      ) : (
                        <span className="text-rose-700 font-extrabold text-sm sm:text-base">-{formatKHR(bet.totalStake)}</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
