/**
 * 콘텐츠(기사 제목·AI 생성 문장) 한국어 → 영어 번역.
 *
 * UI 문구는 src/lib/i18n/en.ts 사전이 담당한다. 이 파일은 사전으로 다룰 수 없는
 * DB/AI 텍스트 — 기사 제목, 위기 원인 문장, 경쟁사 트렌드처럼 매번 값이 다른 것 — 만 맡는다.
 *
 * 설계:
 * - 모델은 분류용과 같은 FAST 모델(models.ts, 2026-12-21부터 gpt-6-luna). 제목 한 건이 ~25토큰이라
 *   단가($0.10/$0.50 per Mtok) 기준 전체 백필도 1달러 이하다. 모델은 models.ts 한 곳에서 바꾼다.
 * - 기사 제목은 Article.titleEn에 캐시한다. 같은 기사를 다시 볼 때 재번역하지 않는다.
 * - 화면에 뜨는 것만 번역한다(레이지). 전체 백필은 scripts/backfill-title-en.ts가 따로 한다.
 * - 번역 실패는 조용히 한국어 원문으로 떨어진다 — 화면이 비는 것보다 낫다.
 */
import OpenAI from 'openai';
import { prisma } from '@/lib/prisma';
import { PACKS, needsTranslationAnyLocale, detectSourceLocale } from './locale';
import { fastParams } from '@/lib/sparkscope/models';

// 지연 생성: 모듈을 import 하는 것만으로 키를 요구하면, 이 모듈이 딸려 들어간 곳
// (클라이언트 번들 등)에서 "Missing credentials"로 화면이 죽는다. 실제로 번역할 때만 만든다.
let _openai: OpenAI | null = null;
function client(): OpenAI {
  if (!_openai) _openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY! });
  return _openai;
}

const BATCH_SIZE = 20;
/** 배치를 동시에 몇 개까지 던질지 — 순차로 돌리면 화면 하나에 수십 초가 걸린다. */
const CONCURRENCY = 8;
/**
 * 한 번의 페이지 요청에서 즉석 번역할 최대 건수.
 *
 * 대시보드는 탭마다 쓰는 목록을 한꺼번에 불러오기 때문에(경쟁사 기사 3000건 등) 상한이 없으면
 * 첫 조회가 1분 넘게 걸린다. 상한을 넘는 것은 한국어 원문으로 두고, 백필 스크립트와
 * 수집 크론이 뒤에서 채운다 — 화면이 멈추는 것보다 일부가 한국어인 게 낫다.
 */
const MAX_PER_REQUEST = 80;

/**
 * 로케일별 지침은 팩에서 모아 붙인다 — 새 오피스를 추가해도 이 파일은 그대로다.
 * 상수로 한 번만 계산해 두어야 프롬프트 캐시 프리픽스가 매번 같은 문자열이 된다.
 */
const SYSTEM_EN = [
  'You translate East Asian startup/VC news text into natural English for a media-monitoring dashboard.',
  'The input may be in any of the languages described below. Detect it per string and translate either.',
  'Rules:',
  '- Translate the meaning, not word by word. Keep it concise, like an English news headline or analyst note.',
  '- Keep numbers, dates, and units accurate.',
  '- Do not add, omit, or explain anything.',
  '- Return ONLY a JSON array of translated strings, in the same order and with the same length as the input.',
  ...Object.values(PACKS).flatMap(p => [`Language: ${p.locale}`, ...p.translationHints]),
].join('\n');

/**
 * 한국어 번역용 지침. 대만(번체 중문) 기사 제목을 한국어 화면에 쓰기 위한 것이라
 * 입력은 사실상 중문만 들어온다(원문이 한국어면 애초에 번역 대상이 아니다).
 *
 * 회사명 규칙이 프롬프트에 들어가 있는 이유 — 대만 기사 제목은 중문 사명(稜研科技)을 쓰는데
 * 대시보드는 정식 표기(TMY Technology)로 기사를 묶는다. 제목만 중문 사명으로 남으면
 * 같은 회사가 목록에서 두 이름으로 보인다. prompts.ts의 심층분석 규칙과 같은 취지다.
 */
const SYSTEM_KO = [
  '당신은 동아시아 스타트업·VC 뉴스 제목을 한국어로 옮기는 번역가입니다.',
  '입력은 번체 중문(대만) 또는 영어입니다. 문자열마다 언어를 판별해 번역하세요.',
  '규칙:',
  '- 뜻을 옮기되 축자역하지 말고, 한국 언론의 기사 제목처럼 간결하게 씁니다.',
  '- 숫자·날짜·단위는 정확히 유지합니다. 대만 통화 元은 "대만달러"로 씁니다.',
  '- 회사명은 널리 쓰이는 영문 정식 표기를 그대로 둡니다(예: 稜研科技 → TMY Technology, 永悅健康 → H2U).',
  '  중문 사명을 한자 그대로 남기거나 음차하지 마세요.',
  '- 결과에 한자를 남기지 마세요. 인물·기업·기관·시장 이름도 모두 옮깁니다:',
  '  인물은 한국어 음역(郭台銘 → 궈타이밍), 기업은 통용 영문명(精誠資訊 → Systex, 是方電訊 → Chief Telecom,',
  '  圖睿科技/图睿科技 → GRAID Technology, 稜研科技 → TMY Technology, 永悅健康 → H2U),',
  '  시장·제도명은 한국어(興櫃 → 흥커시장, 創新板 → 혁신판)로 씁니다.',
  '  통용 표기를 모르겠으면 음역하세요 — 한자를 그대로 두는 것보다 낫습니다.',
  '- 내용을 더하거나 빼거나 설명하지 않습니다.',
  '- 번역된 문자열만 담은 JSON 배열만 반환하며, 순서와 개수는 입력과 같아야 합니다.',
].join('\n');

/**
 * 번역할 것이 있는가 — 등록된 로케일 팩 중 하나라도 자기 문자를 찾으면 대상.
 *
 * 원래 /[가-힣]/ 한글만 봤다. 대만 기사가 들어오면서 중국어 제목이 전부
 * "번역할 것 없음"으로 판정돼 영문 UI에 중국어 원문이 그대로 나갔다
 * (2026-08-31 확인, 대만 120건 전량). 이제 팩이 판정하므로 새 로케일을 등록하면
 * 이 파일은 손대지 않아도 된다.
 */
function needsTranslation(s: string | null | undefined): boolean {
  return needsTranslationAnyLocale(s);
}

/**
 * 번역 결과 메모리 캐시 — DB 컬럼이 없는 화면(소셜 시그널 등)용.
 *
 * 소셜 글 제목은 DB에 안 쌓아서 titleEn/titleKo 같은 캐시 컬럼이 없다. 그래서 매 조회마다
 * 같은 제목을 다시 번역했고, 그것만으로 응답이 2.5초씩 늘었다(2026-09-07 실측:
 * 번역 없음 0.2~0.5초 / 번역 있음 2.7~2.9초).
 *
 * 프로세스 메모리라 서버가 재시작되면 비지만, 그래도 30분 캐시 창 안의 반복 조회는 전부 걷어낸다.
 */
const memo = new Map<string, { v: string; at: number }>();
const MEMO_TTL = 6 * 60 * 60 * 1000; // 6시간
const MEMO_MAX = 4000;

/**
 * translateBatch와 같지만, 이미 번역해 본 문장은 다시 번역하지 않는다.
 * DB 캐시 컬럼이 있는 대상(Article 등)은 그쪽을 쓰고, 이건 저장할 곳이 없는 텍스트용이다.
 */
export async function translateBatchMemo(texts: string[], target: 'en' | 'ko' = 'en'): Promise<string[]> {
  if (texts.length === 0) return [];
  const now = Date.now();
  const out = [...texts];
  const missIdx: number[] = [];

  texts.forEach((t, i) => {
    const hit = memo.get(`${target}\u0000${t}`);
    if (hit && now - hit.at < MEMO_TTL) out[i] = hit.v;
    else missIdx.push(i);
  });
  if (missIdx.length === 0) return out;

  const fresh = await translateBatch(missIdx.map(i => texts[i]), target);
  missIdx.forEach((i, k) => {
    out[i] = fresh[k] ?? texts[i];
    memo.set(`${target}\u0000${texts[i]}`, { v: out[i], at: now });
  });

  // 오래된 것부터 버린다 — Map은 삽입 순서를 지키므로 앞에서 자르면 된다.
  if (memo.size > MEMO_MAX) {
    for (const k of [...memo.keys()].slice(0, memo.size - MEMO_MAX)) memo.delete(k);
  }
  return out;
}

/**
 * 문자열 배열을 한 번에 번역한다. 실패하면 입력을 그대로 돌려준다(호출부에서 원문 노출).
 * 반환 배열의 길이·순서는 입력과 항상 같다.
 */
export async function translateBatch(texts: string[], target: 'en' | 'ko' = 'en'): Promise<string[]> {
  if (texts.length === 0) return [];
  const out = [...texts];

  const starts: number[] = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) starts.push(i);

  const runChunk = async (i: number) => {
    const chunk = texts.slice(i, i + BATCH_SIZE);
    try {
      const resp = await client().chat.completions.create({
        ...fastParams(2000),
        messages: [
          { role: 'system', content: target === 'ko' ? SYSTEM_KO : SYSTEM_EN },
          { role: 'user', content: JSON.stringify(chunk) },
        ],
      });
      const raw = resp.choices[0]?.message?.content ?? '';
      // 모델이 ```json 펜스를 붙이거나 배열 앞뒤에 설명을 덧붙이는 경우가 있다.
      // 첫 '[' 부터 마지막 ']' 까지만 잘라내면 두 경우 모두 걷힌다.
      const start = raw.indexOf('[');
      const end = raw.lastIndexOf(']');
      if (start < 0 || end <= start) throw new Error(`배열을 찾지 못함: ${raw.slice(0, 120)}`);
      // 문자열 안에 실제 줄바꿈·탭이 그대로 들어오면 JSON.parse가 깨진다(기사 제목에 흔하다).
      // 이스케이프된 \n은 백슬래시+n 두 글자라 이 치환에 걸리지 않으므로 안전하다.
      const body = raw
        .slice(start, end + 1)
        .replace(/[\u0000-\u001f]/g, ' ')
        // 모델이 마지막 항목 뒤에 쉼표를 남기는 경우가 있다(["a", "b", ] → JSON 문법 위반).
        .replace(/,\s*]$/, ']');
      const parsed = JSON.parse(body);
      if (Array.isArray(parsed) && parsed.length === chunk.length) {
        parsed.forEach((v, k) => {
          if (typeof v === 'string' && v.trim()) out[i + k] = v.trim();
        });
      } else if (chunk.length > 1) {
        // 응답 개수가 어긋나면 어느 항목이 어긋났는지 알 수 없어 묶음 전체를 버려야 한다.
        // 통째로 포기하지 않고 한 건씩 다시 시도한다(드물게만 일어나므로 비용 영향이 없다).
        console.error(`[translate-content] 길이 불일치(입력 ${chunk.length} / 응답 ${Array.isArray(parsed) ? parsed.length : 'not-array'}) — 한 건씩 재시도`);
        const retried = await Promise.all(chunk.map(one => translateBatch([one], target).then(r => r[0])));
        retried.forEach((v, k) => { if (v && v !== chunk[k]) out[i + k] = v; });
      } else {
        console.error('[translate-content] 단건 번역 응답이 배열이 아님 — 원문 유지');
      }
    } catch (e: any) {
      console.error('[translate-content] 번역 실패, 원문 유지:', e?.message ?? e);
    }
  };

  for (let g = 0; g < starts.length; g += CONCURRENCY) {
    await Promise.all(starts.slice(g, g + CONCURRENCY).map(runChunk));
  }
  return out;
}

/** 단건 번역 — 캐시 없이 즉석에서. 짧은 AI 문장 하나를 옮길 때 쓴다. */
export async function translateOne(text: string): Promise<string> {
  if (!needsTranslation(text)) return text;
  return (await translateBatch([text]))[0];
}

type TranslatableArticle = {
  id: string;
  title: string;
  titleEn?: string | null;
  oneLiner?: string | null;
  oneLinerEn?: string | null;
  pitchTopic?: string | null;
  pitchTopicEn?: string | null;
};

/**
 * 화면에 뜰 기사들의 영어 필드를 채운다.
 *
 * 이미 titleEn이 있는 것은 건드리지 않으므로, 같은 기사를 두 번째로 볼 때는 LLM 호출이 없다.
 * 입력 객체를 그 자리에서 채워주고(호출부가 바로 렌더할 수 있게) DB에도 저장한다.
 */
export async function ensureArticleEn<T extends TranslatableArticle>(
  articles: T[],
  opts: { max?: number } = {},
): Promise<T[]> {
  const max = opts.max ?? MAX_PER_REQUEST;
  // 이미 영어인 제목(한국어 글자가 없는 것 — 해외 매체 인용 등)은 번역할 것이 없다.
  // 그래도 titleEn을 원문으로 복사해 "처리 완료"로 남긴다. 그러지 않으면 titleEn=null 조건으로
  // 도는 백필이 매 묶음마다 같은 행을 다시 집어와 진도가 안 나간다.
  const copyPatch = new Map<string, Record<string, string>>();
  const markCopy = (id: string, field: string, value: string) => {
    if (!copyPatch.has(id)) copyPatch.set(id, {});
    copyPatch.get(id)![field] = value;
  };
  for (const a of articles) {
    if (a.title && !needsTranslation(a.title) && !a.titleEn) markCopy(a.id, 'titleEn', a.title);
    if (a.oneLiner && !needsTranslation(a.oneLiner) && !a.oneLinerEn) markCopy(a.id, 'oneLinerEn', a.oneLiner);
    if (a.pitchTopic && !needsTranslation(a.pitchTopic) && !a.pitchTopicEn) markCopy(a.id, 'pitchTopicEn', a.pitchTopic);
  }

  const pending = articles.filter(
    a => (needsTranslation(a.title) && !a.titleEn)
      || (needsTranslation(a.oneLiner) && !a.oneLinerEn)
      || (needsTranslation(a.pitchTopic) && !a.pitchTopicEn),
  );
  if (pending.length === 0 && copyPatch.size === 0) return articles;

  // 같은 기사가 여러 목록에 중복으로 들어오므로 id로 한 번만 번역한다.
  const uniq = new Map<string, T>();
  for (const a of pending) if (!uniq.has(a.id)) uniq.set(a.id, a);
  // 상한을 넘으면 앞쪽(화면 위에 먼저 보이는 것)부터 처리한다.
  const rows = [...uniq.values()].slice(0, max);
  if (uniq.size > rows.length) {
    console.log(`[translate-content] 미번역 ${uniq.size - rows.length}건은 이번 요청에서 건너뜀(상한 ${max}) — 백필/크론이 채운다`);
  }

  // 세 필드를 한 배열에 이어붙여 한 번에 보낸다(호출 수를 줄인다).
  const jobs: { id: string; field: 'titleEn' | 'oneLinerEn' | 'pitchTopicEn'; text: string }[] = [];
  for (const a of rows) {
    if (needsTranslation(a.title) && !a.titleEn) jobs.push({ id: a.id, field: 'titleEn', text: a.title });
    if (needsTranslation(a.oneLiner) && !a.oneLinerEn) jobs.push({ id: a.id, field: 'oneLinerEn', text: a.oneLiner! });
    if (needsTranslation(a.pitchTopic) && !a.pitchTopicEn) jobs.push({ id: a.id, field: 'pitchTopicEn', text: a.pitchTopic! });
  }

  const translated = await translateBatch(jobs.map(j => j.text));

  // 번역 결과와 "이미 영어라 복사만 하는" 것을 같은 patch에 합쳐 한 번에 저장한다.
  const patch = new Map<string, Record<string, string>>(
    [...copyPatch.entries()].map(([id, v]) => [id, { ...v }]),
  );
  jobs.forEach((j, i) => {
    const v = translated[i];
    if (!v || v === j.text) return; // 번역 실패분은 저장하지 않는다 — 다음에 다시 시도한다.
    if (!patch.has(j.id)) patch.set(j.id, {});
    patch.get(j.id)![j.field] = v;
  });

  // 화면용 객체를 먼저 채운다(DB 쓰기가 실패해도 이번 화면은 영어로 보인다).
  for (const a of articles) {
    const p = patch.get(a.id);
    if (p) Object.assign(a, p);
  }

  await Promise.all(
    [...patch.entries()].map(([id, data]) =>
      prisma.article.update({ where: { id }, data }).catch((e: any) => {
        console.error(`[translate-content] titleEn 저장 실패 (${id}):`, e?.message ?? e);
      }),
    ),
  );

  return articles;
}

/**
 * 한국어 화면에 뜰 기사들의 titleKo를 채운다 — ensureArticleEn의 거울상.
 *
 * 원문이 한국어인 기사는 건드리지 않는다(titleKo는 null로 남고 화면은 title로 떨어진다).
 * 그래서 국내 4만여 건에는 LLM 호출이 한 번도 일어나지 않고, 실제 대상은 대만·영문 기사뿐이다.
 *
 * oneLiner·pitchTopic은 여기서 다루지 않는다 — 분석기가 원문 언어와 무관하게 한국어로
 * 쓰기 때문에(prompts.ts의 SONNET_DEEP_ROLE) 이미 한국어다. 제목만 원문이 남는다.
 */
export async function ensureArticleKo<T extends { id: string; title: string; titleKo?: string | null }>(
  articles: T[],
  opts: { max?: number } = {},
): Promise<T[]> {
  const max = opts.max ?? MAX_PER_REQUEST;

  // 원문이 한국어가 아닌 것만 대상.
  //
  // detectSourceLocale을 쓴다(detectLocale이 아니라) — detectLocale은 라틴 문자를
  // 일부러 null로 남기므로, 그걸 쓰면 GV 영문 제목이 전부 "번역할 것 없음"으로 빠져
  // 한국어 화면에 영문 원문이 그대로 나간다. 대만 기사가 같은 이유로 중국어 원문을
  // 노출했던 것과 같은 함정이다(2026-08-31).
  const pending = articles.filter(a => {
    if (!a.title || a.titleKo) return false;
    const src = detectSourceLocale(a.title);
    return src !== null && src !== 'ko-KR';
  });

  // 원문이 이미 한국어라 번역할 것이 없는 행은 titleKo를 채우지 않는다.
  // titleEn 쪽과 달리 "처리 완료" 표시를 위해 원문을 복사할 필요가 없다 —
  // 백필이 원문 언어로 대상을 좁히므로 같은 행을 다시 집어오지 않는다.
  if (pending.length === 0) return articles;

  const uniq = new Map<string, T>();
  for (const a of pending) if (!uniq.has(a.id)) uniq.set(a.id, a);
  const rows = [...uniq.values()].slice(0, max);
  if (uniq.size > rows.length) {
    console.log(`[translate-content] 한국어 미번역 ${uniq.size - rows.length}건은 이번 요청에서 건너뜀(상한 ${max}) — 백필/크론이 채운다`);
  }

  const translated = await translateBatch(rows.map(a => a.title), 'ko');

  const patch = new Map<string, string>();
  rows.forEach((a, i) => {
    const v = translated[i];
    if (!v || v === a.title) return; // 실패분은 저장하지 않는다 — 다음에 다시 시도한다.
    patch.set(a.id, v);
  });

  // 화면용 객체를 먼저 채운다(DB 쓰기가 실패해도 이번 화면은 한국어로 보인다).
  for (const a of articles) {
    const v = patch.get(a.id);
    if (v) a.titleKo = v;
  }

  await Promise.all(
    [...patch.entries()].map(([id, titleKo]) =>
      prisma.article.update({ where: { id }, data: { titleKo } }).catch((e: any) => {
        console.error(`[translate-content] titleKo 저장 실패 (${id}):`, e?.message ?? e);
      }),
    ),
  );

  return articles;
}

/**
 * 대시보드가 그릴 기사 묶음을 한 번에 번역한다.
 *
 * 화면 하나에 목록이 열 개 가까이 있고 같은 기사가 여러 목록에 겹쳐 들어오므로,
 * 목록별로 부르지 않고 전부 모아 한 번에 넘긴다(ensureArticleEn이 id로 중복을 걷어낸다).
 * 어느 목록이 비어 있어도 안전하다.
 */
export async function ensureArticleEnDeep(groups: (unknown[] | undefined | null)[]): Promise<void> {
  const flat: TranslatableArticle[] = [];
  for (const g of groups) {
    if (!Array.isArray(g)) continue;
    for (const item of g) {
      if (item && typeof item === 'object' && 'title' in item && 'id' in item) {
        flat.push(item as TranslatableArticle);
      }
    }
  }
  if (flat.length > 0) await ensureArticleEn(flat);
}

/**
 * DashboardInsight(위기 원인·경쟁사 트렌드·Inter 요약)의 영어판을 보장한다.
 *
 * 이 값들은 전부 value 컬럼의 JSON 안에 들어 있어서, 영어판도 같은 JSON에 `<필드>En` 키로
 * 넣는다 — 컬럼이나 유니크 제약을 건드리지 않아도 되고, 한국어판과 항상 같이 움직인다.
 *
 * 없으면 한 번 번역해서 그 자리에서 JSON에 합쳐 저장하므로, 다음 조회부터는 LLM 호출이 없다.
 * (하루 1회 도는 사전계산 배치가 값을 새로 쓰면 En 키가 사라지고, 다음 EN 조회 때 다시 채워진다.)
 *
 * @param texts 번역할 한국어 문장들
 * @returns 같은 순서의 영어 문장들. 번역이 실패하면 한국어 원문이 그대로 들어온다.
 */
export async function ensureInsightEn(
  kind: string,
  key: string,
  parsed: Record<string, unknown>,
  field: string,
  texts: string[],
): Promise<string[]> {
  const enField = `${field}En`;
  const cached = parsed[enField];
  // 캐시가 원문과 같은 개수로 들어 있을 때만 신뢰한다(원문이 바뀌었으면 다시 번역).
  if (Array.isArray(cached) && cached.length === texts.length && cached.every(v => typeof v === 'string')) {
    return cached as string[];
  }
  if (typeof cached === 'string' && texts.length === 1) return [cached];

  const translated = await translateBatch(texts);
  const merged = { ...parsed, [enField]: texts.length === 1 ? translated[0] : translated };
  await prisma.dashboardInsight
    .update({ where: { kind_key: { kind, key } }, data: { value: JSON.stringify(merged) } })
    .catch((e: any) => console.error(`[translate-content] insight 영어판 저장 실패 (${kind}/${key}):`, e?.message ?? e));
  return translated;
}

/**
 * Inter 탭의 판정 사유(InterNewsVerdict.reason)와 매칭 사유(InterPortfolioMatch.reason)를
 * 영어로 채운다. 각 테이블의 reasonEn에 캐시하므로 같은 기사를 다시 볼 때는 호출이 없다.
 *
 * 해외 기사 "제목"은 번역하지 않는다 — 원문(news.title)이 이미 영어다.
 */
export async function ensureInterReasonEn(
  verdicts: { id: string; reason: string; reasonEn?: string | null }[],
  matches: { id: string; reason: string; reasonEn?: string | null }[],
): Promise<void> {
  const jobs: { table: 'verdict' | 'match'; id: string; text: string; row: { reasonEn?: string | null } }[] = [];
  for (const v of verdicts) {
    if (needsTranslation(v.reason) && !v.reasonEn) jobs.push({ table: 'verdict', id: v.id, text: v.reason, row: v });
  }
  for (const m of matches) {
    if (needsTranslation(m.reason) && !m.reasonEn) jobs.push({ table: 'match', id: m.id, text: m.reason, row: m });
  }
  if (jobs.length === 0) return;

  // 같은 문구가 아주 흔하다("AI 인프라 트렌드" 등) — 중복은 한 번만 번역한다.
  const uniqueTexts = [...new Set(jobs.slice(0, MAX_PER_REQUEST * 2).map(j => j.text))];
  const translated = await translateBatch(uniqueTexts);
  const byText = new Map(uniqueTexts.map((t, i) => [t, translated[i]]));

  const writes: Promise<unknown>[] = [];
  for (const j of jobs) {
    const v = byText.get(j.text);
    if (!v || v === j.text) continue;
    j.row.reasonEn = v; // 이번 화면에서 바로 쓰이도록 먼저 채운다
    const data = { reasonEn: v };
    writes.push(
      (j.table === 'verdict'
        ? prisma.interNewsVerdict.update({ where: { id: j.id }, data })
        : prisma.interPortfolioMatch.update({ where: { id: j.id }, data })
      ).catch((e: any) => console.error(`[translate-content] reasonEn 저장 실패 (${j.table}/${j.id}):`, e?.message ?? e)),
    );
  }
  await Promise.all(writes);
}

/**
 * ensureArticleEnDeep의 한국어판 — 화면에 뜰 묶음을 모아 titleKo를 채운다.
 *
 * 원문이 한국어인 기사는 ensureArticleKo가 걸러내므로, 국내만 보는 화면에서는
 * LLM 호출이 0건이고 실질적으로 대만 기사가 섞인 화면에서만 동작한다.
 */
export async function ensureArticleKoDeep(groups: (unknown[] | undefined | null)[]): Promise<void> {
  const flat: { id: string; title: string; titleKo?: string | null }[] = [];
  for (const g of groups) {
    if (!Array.isArray(g)) continue;
    for (const item of g) {
      if (item && typeof item === 'object' && 'title' in item && 'id' in item) {
        flat.push(item as { id: string; title: string; titleKo?: string | null });
      }
    }
  }
  if (flat.length > 0) await ensureArticleKo(flat);
}
