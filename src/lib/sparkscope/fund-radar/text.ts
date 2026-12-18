// 조합명·하우스명 맞추기와 원문에서 분야/단계/지역 읽기. 순수 함수만 둔다(화면에서도 쓴다).
import type { TagSet } from './types';

/** 조합명 대조 열쇠. 띄어쓰기·기호·'제2호'의 '제'만 지운다 — 더 느슨하게 하면 1호와 2호가 섞인다. */
export function fundKey(name: string): string {
  return name.toLowerCase().replace(/제\s*(?=\d)/g, '').replace(/[^0-9a-z가-힣]/g, '');
}

const LETTER: [string, string][] = [
  ['더블유', 'w'], ['에이치', 'h'], ['에이', 'a'], ['에프', 'f'], ['에스', 's'], ['엑스', 'x'], ['와이', 'y'], ['제이', 'j'], ['케이', 'k'],
  ['아이', 'i'], ['비', 'b'], ['씨', 'c'], ['디', 'd'], ['이', 'e'], ['지', 'g'], ['엘', 'l'], ['엠', 'm'], ['엔', 'n'], ['오', 'o'],
  ['앤', 'n'], ['피', 'p'], ['큐', 'q'], ['알', 'r'], ['티', 't'], ['유', 'u'], ['브이', 'v'], ['제트', 'z'],
];
/** 알파벳을 한글 읽기로 푼 대조 열쇠 — 기사는 'MSV 브랜드 …', 공시는 '엠에스브이 브랜드 …'라고 쓴다 */
export function spellKey(name: string): string {
  return fundKey(name).replace(/[a-z]/g, c => LETTER.find(([, l]) => l === c)![0]);
}
const GP_ALIAS: Record<string, string> = {
  카카오인베스트먼트: '카카오인베스트먼트', 소프트뱅크벤처스: 'sbva', 에스비브이에이: 'sbva', 디에스씨인베스트먼트: 'dsc인베스트먼트',
  비에스케이인베스트먼트: 'bsk인베스트먼트', bnk벤처투자: 'bnk벤처투자', 나우아이비캐피탈: '나우ib', 나우ib캐피탈: '나우ib',
  엘비인베스트먼트: 'lb인베스트먼트', 미래에셋벤처: '미래에셋벤처투자', 한투파: '한국투자파트너스', k2인베스트먼트: '케이투인베스트먼트파트너스', k2인베스트먼트파트너스: '케이투인베스트먼트파트너스', 케이투인베스트먼트: '케이투인베스트먼트파트너스',
  블루포인트: '블루포인트파트너스', 본엔젤스: '본엔젤스벤처파트너스', 컴퍼니케이: '컴퍼니케이파트너스', 스톤브릿지: '스톤브릿지벤처스', 프라이머: '프라이머시즌5',
  '500글로벌': '500글로벌매니지먼트코리아', 아주아이비투자: '아주ib투자', d3쥬빌리파트너스: '디쓰리쥬빌리파트너스', dhp: '디지털헬스케어파트너스', mysc: '엠와이소셜컴퍼니',
  한국산업은행: '산업은행', kdb산업은행: '산업은행', 중소기업은행: 'ibk기업은행', 기업은행: 'ibk기업은행', 서울대기술지주: '서울대학교기술지주',
};
/**
 * 하우스명 대조 열쇠. 공시는 '에이치비인베스트먼트', 기사는 'HB인베스트먼트'라고 쓴다 —
 * 앞머리가 한글로 읽은 알파벳 두 글자 이상이면 알파벳으로 바꾼다(한 글자는 '이노폴리스'처럼 오탐이 커서 두지 않는다).
 */
export function houseKey(name: string): string {
  let s = name.toLowerCase().replace(/\(.*?\)/g, '').replace(/&/g, 'n').replace(/주식회사|유한회사|유한책임회사|㈜/g, '').replace(/[^0-9a-z가-힣]/g, '').replace(/창경$/, '창조경제혁신센터');
  if (GP_ALIAS[s]) return GP_ALIAS[s];
  let rest = s, out = '';
  for (;;) {
    const hit = LETTER.find(([h]) => rest.startsWith(h));
    if (!hit) break;
    out += hit[1]; rest = rest.slice(hit[0].length);
  }
  if (out.length >= 2 && /^(인베|벤처|파트너|캐피탈|자산|투자|프라이빗|에쿼티|기술|엔젤|액셀|증권|$)/.test(rest)) s = out + rest;
  return GP_ALIAS[s] ?? s;
}

// ── 분야·단계·지역 사전 ─────────────────────────────────────────────────
// 앞쪽이 화면에 보이는 이름, 뒤가 원문에서 찾는 말. 원문에 그 말이 있을 때만 붙는다.
export const SECTORS: [string, RegExp][] = [
  ['AI·소프트웨어', /인공지능|(?<![a-z])AI(?![a-z])|에이아이|소프트웨어|SaaS|빅데이터|클라우드|데이터|생성형/i],
  ['반도체·소부장', /반도체|소부장|소재[·∙‧,\s]*부품|팹리스|디스플레이/],
  ['로봇·모빌리티', /로봇|로보틱스|모빌리티|자율주행|미래차|피지컬\s*AI|드론|UAM/i],
  ['바이오·헬스케어', /바이오|헬스케어|의료|제약|신약|디지털\s*헬스|라이프\s*사이언스|메디컬/],
  ['우주·방산', /우주|항공|방산|국방|스페이스/],
  ['기후·에너지', /기후|에너지|탄소|친환경|그린|ESG|이차전지|2차\s?전지|배터리|수소|원전|원자력|SMR/i],
  ['딥테크·제조', /딥테크|초격차|첨단|제조|스마트공장|신산업|양자|국가전략기술|과학기술/],
  ['콘텐츠·문화', /콘텐츠|문화|영화|드라마|게임|웹툰|음악|공연|K[-\s]?팝|(?<![a-z])IP(?![a-z0-9])|지식재산|메타버스|스포츠|관광/i],
  ['소비재·뷰티·푸드', /소비재|컨슈머|뷰티|화장품|패션|푸드|(?<!농|축산)식품|브랜드|라이콘|소상공인|리빙/],
  ['농식품·해양', /농식품|농림|농업|축산|애그|에그테크|수산(?!부)|(?<!우주·?항공\s*[·∙‧,&]?\s*)해양(?!수산부)|어촌|스마트팜/],
  ['핀테크·블록체인', /핀테크|금융\s*혁신|블록체인|가상자산|웹3|토큰/i],
  ['커머스·플랫폼', /커머스|플랫폼|유통|물류/],
  ['교육·소셜임팩트', /에듀테크|교육|임팩트|소셜벤처|사회적/],
];
export const FUND_STAGES: [string, RegExp][] = [
  ['초기(시드~프리A)', /창업\s*초기|초기\s*(?:기업|창업|스타트업|단계|투자)|극초기|시드|엔젤|프리\s*A|예비\s*창업|업력\s*3\s*년|액셀러레이|청년\s*창업|대학\s*창업/i],
  ['성장(A~B)', /시리즈\s*[AB](?![a-z])|성장\s*(?:단계|기업)|중기\s*단계|도약|스케일업/i],
  ['후기(C~프리IPO)', /시리즈\s*[CD]|(?<!기)후기(?!술)|프리\s*IPO|상장\s*(?:전|직전)|유니콘|그로스|growth/i],
  ['M&A·구주', /M\s*&\s*A|인수합병|세컨더리|구주|secondary|LP\s*지분|기업승계/i],
];
export const REGIONS: [string, RegExp][] = [
  ['서울', /서울/], ['경기·인천', /경기(?!\s*(?:침체|불황|둔화|회복))|인천|수원|성남/], ['강원', /강원|춘천|원주/], ['대전·세종·충청', /대전|세종|충남|충북|충청|천안|청주/],
  ['광주·전라', /광주|전남|전북|전라|호남|전주/], ['대구·경북', /대구|경북|영남|영호남|포항|구미/], ['부산·울산·경남', /부산|울산|경남|영남|영호남|동남권|창원/], ['제주', /제주/],
  ['지방(비수도권)', /비수도권|지방\s*(?:기업|소재|중소|시대)|지역\s*(?:혁신|기업|소재|투자|균형|엔젤)/], ['해외진출', /해외\s*진출|글로벌\s*(?:진출|펀드)|아시아|미국|일본|중국|베트남|실리콘밸리/],
];

const pick = (d: [string, RegExp][], s: string) => d.filter(([, re]) => re.test(s)).map(([k]) => k);
export function readTags(text: string): TagSet {
  return { sectors: pick(SECTORS, text), stages: pick(FUND_STAGES, text), regions: pick(REGIONS, text) };
}
export const mergeTags = (a: TagSet, b: TagSet): TagSet => ({
  sectors: [...new Set([...a.sectors, ...b.sectors])], stages: [...new Set([...a.stages, ...b.stages])], regions: [...new Set([...a.regions, ...b.regions])],
});
export const minusTags = (a: TagSet, b: TagSet): TagSet => ({
  sectors: a.sectors.filter(x => !b.sectors.includes(x)), stages: a.stages.filter(x => !b.stages.includes(x)), regions: a.regions.filter(x => !b.regions.includes(x)),
});
export const emptyTags = (): TagSet => ({ sectors: [], stages: [], regions: [] });

/** 재간접·모펀드처럼 스타트업에 직접 투자하지 않는 조합 이름 */
export const MOTHER_FUND_NAME = /모펀드|모태|재간접|fund\s*of\s*funds|출자\s*사업/i;

/** 공시의 목적·지원·분야 구분 → 태그 */
export function officialTags(labels: string[]): TagSet {
  const t = emptyTags(), s = labels.join(' ');
  if (/창업초기/.test(s)) t.stages.push('초기(시드~프리A)');
  if (/Secondary|M&A|LP지분/i.test(s)) t.stages.push('M&A·구주');
  if (/지방/.test(s)) t.regions.push('지방(비수도권)');
  if (/해외진출/.test(s)) t.regions.push('해외진출');
  if (/문화|게임|영상|공연|음반/.test(s)) t.sectors.push('콘텐츠·문화');
  if (/바이오/.test(s)) t.sectors.push('바이오·헬스케어');
  return t;
}

/**
 * 기사 문장에 적힌 결성 시기. 회고 기사("2021년 결성한 ○○펀드")의 보도일을 결성일로 착각하지 않으려고 읽는다.
 * 돌려주는 값: 날짜(그 달 말일) / 'OLD'(지난해 이전인데 달을 모름) / null(시기 표현 없음 → 이번 소식으로 본다)
 */
export function statedTime(quote: string, name: string, article: string): string | 'OLD' | null {
  const s = quote.replace(name, ' '), y = Number(article.slice(0, 4));
  const end = (yy: number, mm: number) => { const d = new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10); return d > article ? article : d; };
  let m = /(20\d\d)년\s*(\d{1,2})월/.exec(s);
  if (m) return end(Number(m[1]), Number(m[2]));
  m = /(20\d\d)년/.exec(s);
  if (m && Number(m[1]) < y) return 'OLD';
  m = /지난해\s*(\d{1,2})월/.exec(s);
  if (m) return end(y - 1, Number(m[1]));
  if (/지난해|작년|재작년|당시|운용하고\s*있|운용\s*펀드는|한\s*바\s*있|만기를\s*앞|청산|회수|기존\s*펀드|이번\s*펀드\s*외에/.test(s)) return 'OLD';
  m = /올해\s*(\d{1,2})월|지난\s*(\d{1,2})월/.exec(s);
  if (m) { const mm = Number(m[1] ?? m[2]); return end(mm > Number(article.slice(5, 7)) ? y - 1 : y, mm); }
  if (/상반기/.test(s)) return end(y, 6);
  if (/지난달/.test(s)) { const d = new Date(`${article.slice(0, 7)}-01T00:00:00Z`); return new Date(d.getTime() - 86_400_000).toISOString().slice(0, 10); }
  return null;
}

/** 스타트업에 직접 투자하지 않는 조합인가 — 공시의 '재간접펀드' 구분이 먼저, 없으면 이름과 운용사로 본다 */
export function isMotherFund(name: string, gps: string[], officialLabels: string[] = []): boolean {
  return officialLabels.includes('재간접펀드') || MOTHER_FUND_NAME.test(name) || (gps.length === 1 && /^\(?주?\)?\s*한국벤처투자/.test(gps[0]!));
}

/** "연내 결성한다"처럼 아직 결성 전이라고 적힌 문장인가. 결성을 마쳤다는 말이 같이 있으면 아니다. */
export function notYetFormed(quote: string): boolean {
  const done = /결성(?:했|됐|된|한(?!다))|(?:결성|조성|클로징)을?\s*(?:모두\s*|최종\s*)?(?:마쳤|마무리했|마무리하고|완료)|최종\s*결성하고|출범했/.test(quote);
  return !done && /결성(?:한다|할|에\s*(?:나서|나선|속도))|(?:결성|조성|클로징)을?\s*(?:추진|목표|예정|계획|앞두)|연내[^.]{0,40}(?:결성|클로징)/.test(quote);
}

/** 문장에 적힌 금액(억 원) 가운데 이 규모와 맞는 것이 있는가. 금액이 안 적혀 있으면 null */
export function sizeInQuotes(quotes: string[], eok: number): boolean | null {
  const xs: number[] = [];
  for (const m of quotes.join(' ').replace(/,/g, '').matchAll(/(?:(\d+(?:\.\d+)?)\s*조\s*)?(?:(\d+(?:\.\d+)?)\s*(천|백)?\s*억)?/g)) {
    const v = Number(m[1] ?? 0) * 10000 + Number(m[2] ?? 0) * (m[3] === '천' ? 1000 : m[3] === '백' ? 100 : 1);
    if (v > 0) xs.push(v);
  }
  return xs.length === 0 ? null : xs.some(v => Math.abs(v - eok) <= eok * 0.05);
}
