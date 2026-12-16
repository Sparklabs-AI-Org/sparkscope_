// 펀드 레이더 — 포트폴리오사 후속 투자를 연결할 "지금 돈을 쓸 수 있는 자펀드" 목록의 자료형.
// 서버(load.ts)와 화면(FundRadar.tsx)이 같이 쓴다. 여기에는 서버 전용 모듈을 import 하지 않는다.
//
// 원칙: 값마다 근거(Evidence)나 출처(SourceRef)가 붙는다. 계산한 값은 이름에 Est를 붙이고 화면에 '추정'이라고 적는다.

/** 기사·보도자료에서 글자 그대로 옮긴 문장 하나 */
export interface Evidence {
  quote: string;
  url: string;
  outlet: string;
  /** 기사 보도일(yyyy-mm-dd). 모르면 null — 결성일과 다르다 */
  date: string | null;
  title?: string;
}

export interface SourceRef { label: string; url: string | null; asOf: string | null }

/** 날짜가 무엇을 뜻하는지. 등록일은 조합 등록일, 보도일은 기사 날짜라 실제 결성일과 며칠~몇 달 차이 날 수 있다. */
/** STATED: 기사 문장에 적힌 결성 시기(달까지만 안다 — formed에는 그 달 말일을 넣고 화면에는 달만 보인다) */
export type FormedKind = 'FORMED' | 'REGISTERED' | 'REPORTED' | 'STATED';
export type FundStageCode = 'ANNOUNCED' | 'GP_SELECTED' | 'CLOSED';
/** VC: 벤처투자조합 / NEWTECH: 신기술사업투자조합(신기사) / OTHER: 사모·미확인 */
export type Vehicle = 'VC' | 'NEWTECH' | 'OTHER';
export type Origin = 'REGISTRY' | 'KVIC' | 'NEWS' | 'DAILY' | 'SLAB';

export interface TagSet { sectors: string[]; stages: string[]; regions: string[] }

export interface RadarFund {
  id: string;
  /** 조합 정식 명칭(DIVA 대조 열쇠). 기사에만 나온 펀드는 기사 표기 그대로 */
  name: string;
  gps: string[];
  vehicle: Vehicle;
  stage: FundStageCode;
  formed: string;
  formedKind: FormedKind;
  maturity: string | null;
  sizeEok: number | null;
  /** 결성 전 펀드의 목표액(억). 결성액과 섞지 않는다 */
  targetEok?: number | null;
  /** 기사에 투자기간이 적혀 있을 때만. 없으면 만기일에서 추정한다 */
  investPeriod: { years: number; src: Evidence } | null;
  managers: { name: string; src: Evidence }[];
  lps: { name: string; program: string | null; src: Evidence | SourceRef }[];
  /** 주목적 원문 — 기사 문장 그대로 */
  purposes: Evidence[];
  /** 원문·공시에서 읽은 분야/단계/지역 */
  tags: TagSet;
  /** 펀드 이름에서만 짐작한 것(근거가 약하다 — 따로 표시) */
  nameTags: TagSet;
  /** 공시의 목적·지원 구분(해당없음은 뺀다) */
  officialLabels: string[];
  origins: Origin[];
  sources: SourceRef[];
  articles: Evidence[];
  /** 같은 펀드가 다른 출처에서 쓰던 id — 그때 남긴 O/X를 잃지 않으려고 둔다 */
  aliasIds?: string[];
}

export interface RadarDeal {
  company: string;
  round: string | null;
  amountText: string | null;
  /** 보도일(실제 납입일이 아니다) */
  date: string;
  investors: string[];
  src: Evidence;
  /** DAILY: 매일 추출기가 쌓은 것, NEWS: 초기 수집분 */
  origin: 'DAILY' | 'NEWS';
}

export interface RadarFeedback {
  fundId: string;
  fundName: string;
  verdict: 'O' | 'X';
  reason: FeedbackReason | null;
  note: string | null;
  by: string;
  at: string;
}
/** X를 누를 때 고르는 이유. 앞의 셋은 목록에서 빼고, 뒤의 셋은 해당 값만 감춘다. */
export const FEEDBACK_REASONS = ['MOTHER', 'NOT_CLOSED', 'SPENT', 'WRONG_PURPOSE', 'WRONG_INFO', 'OTHER'] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];
export const HIDING_REASONS: readonly FeedbackReason[] = ['MOTHER', 'NOT_CLOSED', 'SPENT'];

/** 공고문 하나를 가리키는 말(제목·주소·게시일). outlet이 있으면 공고 원문이 아니라 그 매체의 보도로 확인한 것이다 */
export interface NoticeRef { title: string; url: string; date: string; outlet?: string }
/**
 * 공고 기준 주목적 — 출자기관(한국벤처투자·한국성장금융·KIF 등)의 선정 결과에서 이 펀드의 출자 분야를 찾고, 그 분야의 출자계획 공고에 적힌 주목적을 옮긴 것.
 * 이 펀드만의 문장이 아니라 '분야' 단위 조건이라 기사 원문(purposes)과 섞지 않는다.
 */
export interface CallPurpose {
  /** 출자사업을 낸 기관 */
  issuer: string;
  field: string;
  /** 공고 문장 그대로. 각주·세부 설명을 뺀 자리는 …로 적는다 */
  quote: string;
  /** 운용사나 출자자가 대상을 정하는 분야(루키리그 등) — 공고만으로는 실제 주목적을 알 수 없다 */
  open: boolean;
  /** 공고가 정한 분야·단계·지역. 빈 칸은 공고에 그 제한이 없다는 뜻이다(사람이 읽고 적었다) */
  tags: TagSet;
  call: NoticeRef;
  result: NoticeRef;
  /** 선정 결과에는 펀드 이름이 없다 — 무엇이 맞아서 이 펀드로 보았는지 */
  matchedBy: string[];
}

/** 화면·API가 받는 한 줄 — 오늘 기준 계산값과 피드백을 얹은 것 */
export interface RadarRow extends RadarFund {
  callPurpose: CallPurpose | null;
  /** 투자기간 종료일(추정) */
  investEndEst: string | null;
  monthsLeftEst: number | null;
  /** ARTICLE: 기사에 적힌 투자기간으로 계산 / FORMULA: 만기일에서 역산한 추정 */
  investEndBasis: 'ARTICLE' | 'FORMULA' | null;
  ageMonths: number;
  /** 사람이 X로 바로잡아 기본 목록에서 뺀 이유 */
  hiddenBy: FeedbackReason | null;
  feedback: { o: number; x: number; notes: { reason: FeedbackReason | null; note: string | null }[] };
}

export interface RadarMeta {
  registryAsOf: string | null;
  kvicAsOf: string | null;
  newsAsOf: string | null;
  slabAsOf: string | null;
  dailyAsOf: string | null;
  /** 읽지 못한 출처 — 화면에 숨기지 않고 적는다 */
  unavailable: string[];
}
