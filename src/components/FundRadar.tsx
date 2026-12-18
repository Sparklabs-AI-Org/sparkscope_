'use client';
// 펀드 레이더 화면 — 조건을 넣고(분야·단계·지역·라운드 금액) 지금 투자할 수 있는 자펀드를 찾는다.
// 걸러내는 규칙은 lib/sparkscope/fund-radar/search.ts 하나뿐이다(JSON API와 같은 결과가 나와야 한다).
import { useEffect, useMemo, useState } from 'react';
import { useT } from '@/lib/i18n/client';
import type { Translate } from '@/lib/i18n/translate';
import { ENDING_MONTHS, ENDING_WITHIN, inScope, SCOPES, searchRadar, type RadarHit, type Scope, type Sort } from '@/lib/sparkscope/fund-radar/search';
import { FUND_STAGES, houseKey, REGIONS, SECTORS } from '@/lib/sparkscope/fund-radar/text';
import type { CallPurpose, Evidence, FeedbackReason, RadarDeal, RadarMeta, RadarRow, SourceRef } from '@/lib/sparkscope/fund-radar/types';

type Mine = Record<string, { verdict: 'O' | 'X'; reason: string | null; note: string | null }>;
const PAGE = 30;
const ROUND: Record<string, string> = { SEED: '시드', PRE_A: '프리A', A: '시리즈A', B: '시리즈B', C: '시리즈C', D_PLUS: '시리즈D+', BRIDGE: '브릿지', PRE_IPO: '프리IPO', STRATEGIC: '전략적 투자', MA: 'M&A', OTHER: '기타' };
const FORMED: Record<string, string> = { FORMED: '결성일', REGISTERED: '등록일', REPORTED: '보도일', STATED: '결성 시기' };
const REASON: [FeedbackReason, string][] = [
  ['SPENT', '이미 소진됨 (목록에서 빼기)'], ['NOT_CLOSED', '아직 결성 전 (목록에서 빼기)'], ['MOTHER', '모펀드·재간접 (목록에서 빼기)'],
  ['WRONG_PURPOSE', '주목적이 틀림 (주목적 감추기)'], ['WRONG_INFO', '다른 정보가 틀림'], ['OTHER', '기타'],
];
const dot = (d: string) => d.replace(/-/g, '.');
const eok = (v: number) => (v >= 10000 ? `${(v / 10000).toFixed(1).replace(/\.0$/, '')}조` : `${v >= 100 ? Math.round(v).toLocaleString('ko-KR') : v}억`);
const input = 'rounded-lg border border-spark-border bg-white px-2.5 py-1.5 text-[13px] text-spark-ink outline-none focus:border-spark-purple';

function Src({ e }: { e: Evidence }) {
  return <a href={e.url} target="_blank" rel="noopener noreferrer" title={e.title} className="whitespace-nowrap text-[11px] font-semibold text-spark-purple hover:underline">{e.outlet}{e.date ? ` ${dot(e.date)}` : ''} ↗</a>;
}
function AnySrc({ s }: { s: Evidence | SourceRef }) {
  if ('quote' in s) return <Src e={s} />;
  const label = `${s.label}${s.asOf ? ` ${dot(s.asOf)}` : ''}`;
  return s.url ? <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-[11px] font-semibold text-spark-purple hover:underline">{label} ↗</a> : <span className="text-[11px] text-spark-muted">{label}</span>;
}

function OX({ row, mine, t, onChange }: { row: RadarRow; mine: Mine[string] | undefined; t: Translate; onChange: (m: Mine[string] | undefined) => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<string>(mine?.reason ?? 'SPENT');
  const [note, setNote] = useState(mine?.note ?? '');
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | 'fail'>('idle');
  async function send(verdict: 'O' | 'X' | null) {
    setState('busy');
    try {
      const r = await fetch('/api/fund-radar/feedback', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fundId: row.id, fundName: row.name, verdict, reason: verdict === 'X' ? reason : null, note: verdict === 'X' ? note : null }),
      });
      if (!r.ok) throw new Error(String(r.status));
      onChange(verdict ? { verdict, reason: verdict === 'X' ? reason : null, note: verdict === 'X' ? note : null } : undefined);
      setOpen(false); setState('saved');
    } catch { setState('fail'); }
  }
  const btn = (v: 'O' | 'X', on: string) => `rounded-md border px-2.5 py-0.5 text-[12px] font-extrabold disabled:opacity-60 ${mine?.verdict === v ? on : 'border-spark-border bg-white text-spark-ink-soft hover:border-spark-purple/40'}`;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] text-spark-muted">{t('이 정보가 맞나요?')}</span>
      <button type="button" disabled={state === 'busy'} aria-pressed={mine?.verdict === 'O'} onClick={() => send(mine?.verdict === 'O' ? null : 'O')} className={btn('O', 'border-emerald-600 bg-emerald-600 text-white')}>O</button>
      <button type="button" disabled={state === 'busy'} aria-pressed={mine?.verdict === 'X'} onClick={() => (mine?.verdict === 'X' ? send(null) : setOpen(v => !v))} className={btn('X', 'border-rose-600 bg-rose-600 text-white')}>X</button>
      {row.feedback.o + row.feedback.x > 0 && <span className="text-[11px] tabular-nums text-spark-muted">{t('지금까지 O {o} · X {x}', { o: row.feedback.o, x: row.feedback.x })}</span>}
      {state === 'saved' && <span className="text-[11px] text-emerald-700">{t('저장했습니다. 새로 고치면 목록에 반영됩니다.')}</span>}
      {state === 'fail' && <span className="text-[11px] text-red-600">{t('저장하지 못했습니다.')}</span>}
      {open && (
        <div className="flex w-full flex-wrap gap-1.5 pt-1">
          <select value={reason} onChange={e => setReason(e.target.value)} aria-label={t('틀린 이유')} className={input}>{REASON.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select>
          <input value={note} onChange={e => setNote(e.target.value)} maxLength={500} placeholder={t('설명 (선택)')} className={`${input} min-w-0 flex-1`} />
          <button type="button" onClick={() => send('X')} disabled={state === 'busy'} className="rounded-lg bg-spark-purple px-3 py-1.5 text-[12px] font-bold text-white disabled:opacity-60">{t('저장')}</button>
        </div>
      )}
    </div>
  );
}

function Tags({ row, t }: { row: RadarRow; t: Translate }) {
  const all = (x: RadarRow['tags']) => [...x.sectors, ...x.stages, ...x.regions];
  // 공고가 정한 조건 가운데 원문·공시에 이미 있는 것은 두 번 적지 않는다.
  const known = all(row.tags), call = row.callPurpose && !row.callPurpose.open ? all(row.callPurpose.tags).filter(x => !known.includes(x)) : [];
  return (
    <div className="flex flex-wrap gap-1">
      {all(row.tags).map(x => <span key={x} className="rounded-md bg-violet-50 px-1.5 py-0.5 text-[11px] font-semibold text-violet-800">{t(x)}</span>)}
      {call.map(x => <span key={x} title={t('출자 공고의 분야별 주목적에서 읽은 값입니다.')} className="rounded-md bg-teal-50 px-1.5 py-0.5 text-[11px] font-semibold text-teal-800">{t(x)} · {t('공고 기준')}</span>)}
      {all(row.nameTags).filter(x => !call.includes(x)).map(x => <span key={x} title={t('펀드 이름에서만 읽은 값이라 원문 확인이 필요합니다.')} className="rounded-md border border-dashed border-spark-border px-1.5 py-0.5 text-[11px] text-spark-muted">{t(x)} · {t('이름 추정')}</span>)}
    </div>
  );
}

/** 출자 공고에 적힌 분야별 주목적 — 이 펀드만의 원문이 아니라는 것을 같이 적는다 */
function CallBlock({ c, full, t }: { c: CallPurpose; full: boolean; t: Translate }) {
  const link = 'whitespace-nowrap text-[11px] font-semibold text-spark-purple hover:underline';
  return (
    <div className="mt-2.5 border-l-2 border-teal-600/40 pl-3">
      <p className="text-[12px] text-spark-ink-soft"><b className="font-semibold text-teal-800">{t('공고 기준 주목적')}</b> · {t('{issuer} 출자 분야', { issuer: t(c.issuer) })} <b className="font-semibold">{c.field}</b></p>
      <p className={`mt-0.5 text-[13px] leading-relaxed text-spark-ink ${full ? '' : 'line-clamp-3'}`}>“{c.quote}”</p>
      {c.open && <p className="mt-0.5 text-[12px] text-amber-700">{t('운용사나 출자자가 투자 대상을 정하는 분야라 공고만으로는 실제 주목적을 알 수 없습니다. GP에 확인이 필요합니다.')}</p>}
      <p className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-spark-muted">
        <a href={c.call.url} target="_blank" rel="noopener noreferrer" title={c.call.title} className={link}>{c.call.outlet ? t('출자 공고 보도({outlet})', { outlet: c.call.outlet }) : t('출자 공고')} {dot(c.call.date)} ↗</a>
        <a href={c.result.url} target="_blank" rel="noopener noreferrer" title={c.result.title} className={link}>{c.result.outlet ? t('선정 결과 보도({outlet})', { outlet: c.result.outlet }) : t('선정 결과')} {dot(c.result.date)} ↗</a>
        {full && <span>{t('선정 결과에는 펀드 이름이 없어 다음으로 대조했습니다')}: {c.matchedBy.map(x => t(x)).join(', ')}</span>}
      </p>
    </div>
  );
}

/** 같은 운용사가 긴 이름과 짧은 이름으로 두 번 적힌 것은 한 번만 보여 준다. 자료와 API는 그대로 둔다. */
const HOUSE_SUFFIX = /^(인베스트먼트|인베스트|벤처스|벤처투자|파트너스)$/;
function uniqInvestors(names: string[]): string[] {
  const out: string[] = [];
  for (const n of names) {
    const k = houseKey(n);
    const i = out.findIndex(o => houseKey(o) === k || (o.startsWith(n) && HOUSE_SUFFIX.test(o.slice(n.length))) || (n.startsWith(o) && HOUSE_SUFFIX.test(n.slice(o.length))));
    if (i < 0) out.push(n); else if (n.length > out[i]!.length) out[i] = n;
  }
  return out;
}

function Card({ hit, deals, mine, setMine, t, canVote }: { hit: RadarHit; deals: RadarDeal[]; mine: Mine[string] | undefined; setMine: (m: Mine[string] | undefined) => void; t: Translate; canVote: boolean }) {
  const r = hit.row;
  const [all, setAll] = useState(false);
  const ending = r.monthsLeftEst != null && r.monthsLeftEst >= 0 && r.monthsLeftEst < ENDING_MONTHS;
  const left = r.investEndEst == null ? null : r.monthsLeftEst! < 0 ? t('투자기간 종료') : r.monthsLeftEst === 0 ? t('1개월 미만') : t('{n}개월 남음', { n: r.monthsLeftEst! });
  return (
    <article className="rounded-xl border border-spark-border bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-bold text-spark-ink">{r.name}
            {r.vehicle === 'NEWTECH' && <span className="ml-1.5 rounded bg-sky-50 px-1.5 py-0.5 align-middle text-[11px] font-semibold text-sky-800">{t('신기술조합')}</span>}
            {r.hiddenBy && <span className="ml-1.5 rounded bg-rose-50 px-1.5 py-0.5 align-middle text-[11px] font-semibold text-rose-700">{t('목록에서 뺀 펀드')}</span>}
          </h3>
          <p className="mt-0.5 text-[13px] text-spark-ink-soft">{r.gps.join(' · ') || t('운용사 미상')}{r.managers.length > 0 && <> · {t('대표펀드매니저')} <b className="font-semibold">{r.managers.map(m => m.name).join(', ')}</b> <Src e={r.managers[0]!.src} /></>}</p>
        </div>
        <dl className="flex shrink-0 gap-4 text-[13px] tabular-nums">
          <div><dt className="text-[11px] text-spark-muted">{t('결성 규모')}</dt><dd className="font-bold">{r.sizeEok != null ? eok(r.sizeEok) : t('모름')}</dd></div>
          <div><dt className="text-[11px] text-spark-muted">{t(FORMED[r.formedKind]!)}</dt><dd>{dot(r.formedKind === 'STATED' ? r.formed.slice(0, 7) : r.formed)}</dd></div>
          <div><dt className="text-[11px] text-spark-muted">{r.investEndBasis === 'ARTICLE' ? t('투자기간 종료') : t('투자기간 종료(추정)')}</dt>
            <dd className={ending ? 'font-bold text-amber-700' : ''}>{r.investEndEst ? <>{dot(r.investEndEst.slice(0, 7))} <span className="text-[12px]">({left})</span></> : t('모름')}</dd></div>
        </dl>
      </div>

      <div className="mt-2.5"><Tags row={r} t={t} /></div>
      {hit.basis === 'OPEN' && hit.unstated.length > 0 && <p className="mt-2 text-[12.5px] text-spark-ink-soft">
        {hit.why.length > 0 && <><span className="text-spark-muted">{t('근거를 찾은 조건')}</span> <b className="font-semibold">{hit.why.map(x => t(x)).join(', ')}</b> · </>}
        <span className="text-spark-muted">{t('주목적 문장·공고에 적혀 있지 않은 조건')}</span> {hit.unstated.map(x => t(x)).join(', ')}</p>}

      {r.purposes.length > 0 ? (
        <ul className="mt-2.5 space-y-1.5">{r.purposes.slice(0, all ? 9 : 2).map(p => (
          <li key={p.quote} className="text-[13px] leading-relaxed text-spark-ink">“{p.quote}” <Src e={p} /></li>
        ))}</ul>
      ) : !r.callPurpose && <p className="mt-2.5 text-[12.5px] text-spark-muted">{t('주목적 원문을 아직 찾지 못했습니다. GP에 확인이 필요합니다.')}{r.officialLabels.length > 0 && <> {t('공시 구분')}: {r.officialLabels.join(', ')}</>}</p>}

      {r.callPurpose && <CallBlock c={r.callPurpose} full={all} t={t} />}

      {r.lps.length > 0 && <p className="mt-2 text-[12.5px] text-spark-ink-soft"><span className="text-spark-muted">{t('LP·출자사업')}</span> {r.lps.map((l, i) => <span key={l.name + i}>{i > 0 && ', '}{l.name}{l.program && ` (${l.program})`}</span>)} <AnySrc s={r.lps[0]!.src} /></p>}
      {hit.roundShare != null && <p className="mt-2 text-[12.5px] text-spark-ink-soft">{t('입력한 라운드 금액은 이 펀드 규모의 {p}%입니다. (참고)', { p: hit.roundShare < 0.1 ? (hit.roundShare * 100).toFixed(1) : Math.round(hit.roundShare * 100) })}</p>}

      {deals.length > 0 && (
        <div className="mt-3 rounded-lg bg-spark-subtle px-3 py-2">
          <p className="text-[11.5px] font-semibold text-spark-muted">{t('이 운용사의 최근 투자 {n}건', { n: deals.length })}</p>
          <ul className="mt-1 space-y-1">{deals.slice(0, all ? 20 : 3).map(d => (
            <li key={d.src.url + d.company} className="text-[12.5px] leading-relaxed">
              <span className="tabular-nums text-spark-muted">{dot(d.date)}</span> <b className="font-semibold">{d.company}</b> {[d.round && t(ROUND[d.round] ?? d.round), d.amountText].filter(Boolean).join(' ')}
              <span className="text-spark-ink-soft"> · {t('투자자')} {uniqInvestors(d.investors).join(', ')}</span> <Src e={d.src} />
            </li>
          ))}</ul>
        </div>
      )}

      {all && (r.articles.length > 0 || r.sources.length > 0) && (
        <div className="mt-3 text-[12px] text-spark-ink-soft">
          <p className="text-[11.5px] font-semibold text-spark-muted">{t('근거')}</p>
          <ul className="mt-1 space-y-1">
            {r.articles.map(a => <li key={a.url}>“{a.quote}” <Src e={a} /></li>)}
            {r.sources.map(s => <li key={s.label}><AnySrc s={s} /></li>)}
            {r.investPeriod && <li>“{r.investPeriod.src.quote}” <Src e={r.investPeriod.src} /></li>}
          </ul>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-spark-border/60 pt-2.5">
        <button type="button" onClick={() => setAll(v => !v)} aria-expanded={all} className="text-[12px] font-semibold text-spark-purple hover:underline">{all ? t('접기') : t('근거와 투자 내역 모두 보기')}</button>
        {canVote && <OX row={r} mine={mine} t={t} onChange={setMine} />}
      </div>
    </article>
  );
}

export function FundRadar({ rows, deals, meta, today, news, mine: mine0, feedbackReady, initial }: {
  rows: RadarRow[]; deals: RadarDeal[]; meta: RadarMeta; today: string; news: { newFunds: string[]; enteredEnding: string[] };
  mine: Mine; feedbackReady: boolean; initial: Record<string, string | undefined>;
}) {
  const t = useT();
  const one = <T extends string>(v: string | undefined, xs: readonly T[], d: T): T => ((xs as readonly string[]).includes(v ?? '') ? (v as T) : d);
  const [scope, setScope] = useState<Scope>(one<Scope>(initial.scope, SCOPES, 'recent'));
  const [sort, setSort] = useState<Sort>(one<Sort>(initial.sort, ['ending', 'new', 'size'], ENDING_WITHIN[initial.scope as Scope] ? 'ending' : 'new'));
  const [sector, setSector] = useState(initial.sector ?? '');
  const [stage, setStage] = useState(initial.stage ?? '');
  const [region, setRegion] = useState(initial.region ?? '');
  const [round, setRound] = useState(initial.roundEok ?? '');
  const [vehicle, setVehicle] = useState(initial.vehicle ?? '');
  const [q, setQ] = useState(initial.q ?? '');
  const [purposeOnly, setPurposeOnly] = useState(initial.purposeOnly === '1');
  const [hidden, setHidden] = useState(false);
  const [week, setWeek] = useState<null | 'new' | 'ending'>(null);
  const [n, setN] = useState(PAGE);
  const [mine, setMine] = useState<Mine>(mine0);

  // 조건을 주소에 남겨 그대로 공유할 수 있게 한다.
  useEffect(() => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ scope: scope === 'recent' ? '' : scope, sort: sort === (ENDING_WITHIN[scope] ? 'ending' : 'new') ? '' : sort, sector, stage, region, roundEok: round, vehicle, q, purposeOnly: purposeOnly ? '1' : '' })) if (v) p.set(k, v);
    window.history.replaceState(null, '', `${window.location.pathname}${p.size ? `?${p}` : ''}`);
    setN(PAGE);
  }, [scope, sort, sector, stage, region, round, vehicle, q, purposeOnly]);

  const byHouse = useMemo(() => {
    const m = new Map<string, RadarDeal[]>();
    for (const d of deals) for (const k of new Set(d.investors.map(houseKey))) m.set(k, [...(m.get(k) ?? []), d]);
    return m;
  }, [deals]);
  const dealsFor = (r: RadarRow) => [...new Set(r.gps.flatMap(g => byHouse.get(houseKey(g)) ?? []))].sort((a, b) => b.date.localeCompare(a.date));

  const hits = useMemo(() => {
    if (week) {
      const ids = new Set(week === 'new' ? news.newFunds : news.enteredEnding);
      return rows.filter(r => ids.has(r.id)).map((row): RadarHit => ({ row, basis: 'SOURCE', why: [], unstated: [], roundShare: null }));
    }
    const amount = Number(round);
    return searchRadar(rows, { scope, sort, sector: sector || undefined, stage: stage || undefined, region: region || undefined, roundEok: amount > 0 ? amount : null, q, vehicle: (vehicle || undefined) as RadarRow['vehicle'] | undefined, purposeOnly, includeHidden: hidden });
  }, [rows, week, news, scope, sort, sector, stage, region, round, vehicle, q, purposeOnly, hidden]);

  const counts = useMemo(() => {
    const live = rows.filter(r => !r.hiddenBy);
    const n = (s: Scope) => live.filter(r => inScope(r, s)).length;
    return { recent: n('recent'), ending: n('ending'), ending18: n('ending18'), ending24: n('ending24'), all: live.length } satisfies Record<Scope, number>;
  }, [rows]);
  const filtering = !week && !!(sector || stage || region);
  const groups: [RadarHit['basis'], string][] = [['SOURCE', '주목적 원문이나 공시에서 조건을 확인한 펀드'], ['CALL', '출자 공고 기준으로 조건이 맞는 펀드'], ['NAME', '펀드 이름으로만 짐작한 펀드'], ['OPEN', '주목적은 알지만 일부 조건이 적혀 있지 않은 펀드'], ['UNKNOWN', '주목적을 몰라 확인이 필요한 펀드']];
  const by = (b: RadarHit['basis']) => hits.filter(h => h.basis === b).length;
  const shown = hits.slice(0, n);
  const reset = () => { setSector(''); setStage(''); setRegion(''); setRound(''); setVehicle(''); setQ(''); setPurposeOnly(false); setWeek(null); };
  const select = (v: string, set: (x: string) => void, label: string, opts: string[]) => (
    <label className="flex flex-col gap-1 text-[11.5px] font-semibold text-spark-muted">{t(label)}
      <select value={v} onChange={e => { setWeek(null); set(e.target.value); }} className={input}><option value="">{t('전체')}</option>{opts.map(o => <option key={o} value={o}>{t(o)}</option>)}</select>
    </label>
  );
  const card = (h: RadarHit) => <Card key={h.row.id} hit={h} deals={dealsFor(h.row)} t={t} canVote={feedbackReady} mine={mine[h.row.id]}
    setMine={m => setMine(p => { const c = { ...p }; if (m) c[h.row.id] = m; else delete c[h.row.id]; return c; })} />;

  return (
    <div className="mx-auto max-w-[1080px] px-4 py-6 text-spark-ink">
      <a href="/dashboard?tab=fund" className="text-[12px] font-semibold text-spark-purple hover:underline">← {t('대시보드')}</a>
      <h1 className="mt-2 text-[22px] font-extrabold">{t('투자 가능한 펀드 찾기')}</h1>
      <p className="mt-1 max-w-[70ch] text-[13.5px] leading-relaxed text-spark-ink-soft">{t('결성이 끝난 자펀드만 모았습니다. 포트폴리오사의 분야, 단계, 라운드 금액을 넣으면 맞는 펀드가 나옵니다.')}</p>

      <section className="mt-4 flex flex-wrap items-center gap-2 text-[13px]" aria-label={t('최근 7일 소식')}>
        <b className="font-bold">{t('최근 7일')}</b>
        {([['new', '새로 결성된 펀드', news.newFunds.length], ['ending', '투자기간이 1년 안으로 들어온 펀드', news.enteredEnding.length]] as const).map(([k, l, c]) => (
          <button key={k} type="button" disabled={c === 0} aria-pressed={week === k} onClick={() => setWeek(week === k ? null : k)}
            className={`rounded-lg border px-3 py-1.5 font-semibold disabled:opacity-50 ${week === k ? 'border-spark-purple bg-spark-purple text-white' : 'border-spark-border bg-white text-spark-ink-soft hover:border-spark-purple/40'}`}>{t(l)} <span className="tabular-nums">{c}</span></button>
        ))}
      </section>

      <section className="mt-4 rounded-xl border border-spark-border bg-white p-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {select(sector, setSector, '분야', SECTORS.map(x => x[0]))}
          {select(stage, setStage, '투자 단계', FUND_STAGES.map(x => x[0]))}
          {select(region, setRegion, '지역', REGIONS.map(x => x[0]))}
          <label className="flex flex-col gap-1 text-[11.5px] font-semibold text-spark-muted">{t('라운드 금액(억 원)')}
            <input inputMode="decimal" value={round} onChange={e => { setWeek(null); setRound(e.target.value.replace(/[^0-9.]/g, '')); }} placeholder={t('예: 30')} className={input} /></label>
          <label className="col-span-2 flex flex-col gap-1 text-[11.5px] font-semibold text-spark-muted">{t('이름으로 찾기')}
            <input type="search" value={q} onChange={e => { setWeek(null); setQ(e.target.value); }} placeholder={t('펀드, 운용사, LP, 주목적 문장')} className={input} /></label>
          <label className="flex flex-col gap-1 text-[11.5px] font-semibold text-spark-muted">{t('조합 종류')}
            <select value={vehicle} onChange={e => { setWeek(null); setVehicle(e.target.value); }} className={input}><option value="">{t('전체')}</option><option value="VC">{t('벤처투자조합')}</option><option value="NEWTECH">{t('신기술조합')}</option><option value="OTHER">{t('기타·미확인')}</option></select></label>
          <label className="flex flex-col gap-1 text-[11.5px] font-semibold text-spark-muted">{t('정렬')}
            <select value={sort} onChange={e => setSort(e.target.value as Sort)} className={input}><option value="ending">{t('투자기간이 먼저 끝나는 순')}</option><option value="new">{t('최근 결성 순')}</option><option value="size">{t('규모가 큰 순')}</option></select></label>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[12.5px]">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={purposeOnly} onChange={e => { setWeek(null); setPurposeOnly(e.target.checked); }} />{t('주목적을 아는 펀드만')}</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={hidden} onChange={e => setHidden(e.target.checked)} />{t('X로 뺀 펀드도 보기')}</label>
          <button type="button" onClick={reset} className="font-semibold text-spark-purple hover:underline">{t('조건 지우기')}</button>
        </div>
      </section>

      <div className="mt-4 flex flex-wrap gap-1.5" role="tablist" aria-label={t('펀드 범위')}>
        {([['recent', '결성 2년 반 이내'], ['ending', '투자기간 1년 안에 종료'], ['ending18', '1년 반 안에 종료'], ['ending24', '2년 안에 종료'], ['all', '투자기간이 남은 전체']] as const).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={!week && scope === k} onClick={() => { setWeek(null); setScope(k); setSort(ENDING_WITHIN[k] ? 'ending' : 'new'); }}
            className={`rounded-lg border px-3 py-1.5 text-[13px] font-bold ${!week && scope === k ? 'border-spark-purple bg-spark-purple text-white' : 'border-spark-border bg-white text-spark-ink-soft hover:border-spark-purple/40'}`}>{t(l)} <span className="tabular-nums opacity-80">{counts[k].toLocaleString('ko-KR')}</span></button>
        ))}
      </div>
      <p className="mt-3 text-[13px]"><b className="tabular-nums">{filtering ? t('확인된 펀드 {a}개, 공고 기준 {d}개, 이름으로 짐작 {b}개, 조건 언급 없음 {e}개, 확인 필요 {c}개', { a: by('SOURCE'), d: by('CALL'), b: by('NAME'), e: by('OPEN'), c: by('UNKNOWN') }) : t('{n}개 펀드', { n: hits.length.toLocaleString('ko-KR') })}</b> <span className="text-spark-muted">· {t('투자기간 종료일은 만기일에서 거꾸로 계산한 추정입니다. 실제 남은 투자금은 공개되지 않아 GP에 확인해야 합니다.')}</span></p>

      {hits.length === 0 && <p className="mt-3 rounded-xl border border-dashed border-spark-border bg-white px-4 py-8 text-center text-[13px] text-spark-muted">{t('조건에 맞는 펀드가 없습니다. 지역이나 단계 조건을 하나씩 빼 보세요.')}</p>}
      {filtering ? groups.map(([b, label]) => {
        const g = shown.filter(h => h.basis === b), total = by(b);
        return g.length > 0 && <section key={b} className="mt-4"><h2 className="mb-2 text-[13.5px] font-bold">{t(label)} <span className="tabular-nums text-spark-muted">{total}</span></h2><div className="space-y-3">{g.map(card)}</div></section>;
      }) : <div className="mt-3 space-y-3">{shown.map(card)}</div>}
      {hits.length > n && <button type="button" onClick={() => setN(n + PAGE)} className="mt-4 w-full rounded-xl border border-spark-border bg-white py-2.5 text-[13px] font-bold text-spark-purple hover:border-spark-purple/40">{t('더 보기 ({n}개 남음)', { n: (hits.length - n).toLocaleString('ko-KR') })}</button>}

      <footer className="mt-8 border-t border-spark-border pt-4 text-[12px] leading-relaxed text-spark-muted">
        <p>{t('오늘 {d} 기준', { d: dot(today) })} · {t('벤처투자조합 공시')} {meta.registryAsOf ? dot(meta.registryAsOf) : '—'} · {t('모태펀드 자조합')} {meta.kvicAsOf ? dot(meta.kvicAsOf) : '—'} · {t('기사 수집')} {meta.newsAsOf ? dot(meta.newsAsOf) : '—'} · {t('매일 추출')} {meta.dailyAsOf ? dot(meta.dailyAsOf) : '—'}</p>
        {meta.unavailable.length > 0 && <p className="mt-1 text-amber-700">{t('지금 읽지 못한 자료')}: {meta.unavailable.map(x => t(x)).join(', ')}</p>}
      </footer>
    </div>
  );
}
