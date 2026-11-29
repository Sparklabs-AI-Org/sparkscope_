'use client';
// 자펀드 탭 아래 "아직 투자 중일 펀드" 표 — DIVA 조합 현황(2026-11-27 벤처1본부 회의).
// 결성 시기별로, 그리고 투자기간 종료가 임박한 순으로 볼 수 있다. 투자기간 종료일은 추정이다(fund-invest-period.ts).
import { useMemo, useState } from 'react';
import type { ExternalFundRow } from '@/lib/sparkscope/fund-db';

type Scope = 'recent' | 'investing';
type Sort = 'new' | 'ending';
export type ExternalFundLabels = {
  title: string; note: string; asOf: string;
  scopeRecent: string; scopeInvesting: string; sortNew: string; sortEnding: string;
  search: string; gp: string; fund: string; formed: string; size: string; investEnd: string; focus: string;
  eok: string; jo: string; monthsLeft: string; ended: string; soon: string; unknown: string; more: string; empty: string; count: string;
};

const PAGE = 30;
const MONTH_MS = (365.25 * 86_400_000) / 12;
const months = (from: string, to: string) => Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MONTH_MS);

export function ExternalFundTable({ rows, today, labels: L }: { rows: ExternalFundRow[]; today: string; labels: ExternalFundLabels }) {
  const [scope, setScope] = useState<Scope>('recent');
  const [sort, setSort] = useState<Sort>('new');
  const [q, setQ] = useState('');
  const [shown, setShown] = useState(PAGE);

  const list = useMemo(() => {
    const needle = q.replace(/\s+/g, '').toLowerCase();
    const out = rows.filter(r => {
      // 회의에서 정한 기본 범위는 결성 2년 반 이내. '투자기간 남은 전체'는 추정 종료일이 아직 안 지난 펀드.
      if (scope === 'recent' ? months(r.formed, today) >= 30 : !(r.investEnd && r.investEnd >= today)) return false;
      if (!needle) return true;
      return `${r.gp}${r.name}${r.purpose ?? ''}${r.sectors.join('')}`.replace(/\s+/g, '').toLowerCase().includes(needle);
    });
    if (sort === 'ending') {
      // 종료일이 가까운 순. 이미 지났거나 계산할 수 없는 펀드는 뒤로.
      const key = (r: ExternalFundRow) => (r.investEnd && r.investEnd >= today ? r.investEnd : '9999');
      out.sort((a, b) => key(a).localeCompare(key(b)) || b.formed.localeCompare(a.formed));
    } else out.sort((a, b) => b.formed.localeCompare(a.formed));
    return out;
  }, [rows, scope, sort, q, today]);

  const money = (v: number | null) => v == null ? '—' : v >= 10000 ? `${(v / 10000).toFixed(v >= 100000 ? 0 : 1).replace(/\.0$/, '')}${L.jo}` : `${v.toLocaleString()}${L.eok}`;
  const chip = (on: boolean) => `rounded-md border px-2 py-1 text-[11.5px] font-bold transition-colors ${on ? 'border-spark-purple bg-spark-purple text-white' : 'border-spark-border bg-white text-spark-ink-soft hover:border-spark-purple/40'}`;
  const pick = <V,>(set: (v: V) => void, v: V) => () => { set(v); setShown(PAGE); };

  return (
    <div className="mt-4 rounded-xl border border-spark-border bg-white p-3.5">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h4 className="text-[14px] font-extrabold text-spark-ink">📚 {L.title}</h4>
        <span className="text-[11px] text-spark-muted">{L.asOf}</span>
      </div>
      <p className="mt-0.5 text-[11.5px] leading-snug text-spark-muted">{L.note}</p>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button type="button" onClick={pick(setScope, 'recent' as Scope)} className={chip(scope === 'recent')} aria-pressed={scope === 'recent'}>{L.scopeRecent}</button>
        <button type="button" onClick={pick(setScope, 'investing' as Scope)} className={chip(scope === 'investing')} aria-pressed={scope === 'investing'}>{L.scopeInvesting}</button>
        <span className="mx-1 h-4 w-px bg-spark-border" />
        <button type="button" onClick={pick(setSort, 'new' as Sort)} className={chip(sort === 'new')} aria-pressed={sort === 'new'}>{L.sortNew}</button>
        <button type="button" onClick={pick(setSort, 'ending' as Sort)} className={chip(sort === 'ending')} aria-pressed={sort === 'ending'}>{L.sortEnding}</button>
        <input value={q} onChange={e => { setQ(e.target.value); setShown(PAGE); }} placeholder={L.search} aria-label={L.search}
          className="ml-auto min-w-[160px] flex-1 rounded-md border border-spark-border px-2 py-1 text-[12px] outline-none focus:border-spark-purple sm:max-w-[240px]" />
      </div>
      <div className="mt-1.5 text-[11px] tabular-nums text-spark-muted">{L.count.replace('{n}', list.length.toLocaleString())}</div>

      {list.length === 0 ? <p className="py-6 text-center text-[12.5px] text-spark-muted">{L.empty}</p> : (
        <div className="mt-1 overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-spark-border text-[11px] text-spark-muted">
                <th className="py-1.5 pr-2 font-bold">{L.gp}</th>
                <th className="py-1.5 pr-2 font-bold">{L.fund}</th>
                <th className="py-1.5 pr-2 font-bold">{L.formed}</th>
                <th className="py-1.5 pr-2 text-right font-bold">{L.size}</th>
                <th className="py-1.5 pr-2 font-bold">{L.investEnd}</th>
                <th className="py-1.5 font-bold">{L.focus}</th>
              </tr>
            </thead>
            <tbody>
              {list.slice(0, shown).map(r => {
                const left = r.investEnd ? months(today, r.investEnd) : null;
                const ended = r.investEnd != null && r.investEnd < today;
                const soon = left != null && !ended && left < 6;
                return (
                  <tr key={r.id} className="border-b border-spark-border/50 align-top">
                    <td className="py-1.5 pr-2 font-bold text-spark-ink">{r.gp || '—'}</td>
                    <td className="py-1.5 pr-2 text-spark-ink-soft">{r.name}</td>
                    <td className="py-1.5 pr-2 tabular-nums text-spark-ink-soft">{r.formed.slice(0, 7)}</td>
                    <td className="py-1.5 pr-2 text-right font-bold tabular-nums text-spark-ink">{money(r.aumEok)}</td>
                    <td className="py-1.5 pr-2 tabular-nums">
                      {r.investEnd == null ? <span className="text-spark-muted">{L.unknown}</span> : (
                        <>
                          <span className="text-spark-ink-soft">{r.investEnd.slice(0, 7)}</span>
                          {ended ? <span className="ml-1 rounded bg-gray-100 px-1 py-px text-[10.5px] font-bold text-gray-600">{L.ended}</span>
                            : <span className={`ml-1 rounded px-1 py-px text-[10.5px] font-bold ${soon ? 'bg-rose-50 text-rose-700' : 'bg-spark-subtle text-spark-ink-soft'}`}>{soon ? `${L.soon} · ` : ''}{L.monthsLeft.replace('{n}', String(Math.max(0, left ?? 0)))}</span>}
                        </>
                      )}
                    </td>
                    <td className="py-1.5 text-[11.5px] text-spark-muted">{[r.purpose, ...r.sectors].filter(Boolean).join(' · ') || '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {list.length > shown && (
        <button type="button" onClick={() => setShown(n => n + PAGE)} className="mt-2 w-full rounded-md border border-spark-border bg-white py-1.5 text-[12px] font-bold text-spark-ink-soft hover:border-spark-purple/40 hover:text-spark-purple">
          {L.more.replace('{n}', (list.length - shown).toLocaleString())}
        </button>
      )}
    </div>
  );
}
