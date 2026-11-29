// 투자기간 종료일 추정 (2026-11-27 이준행 매니저 공식 — 벤처1본부가 자체 도구에서 쓰는 것과 같게 맞춘다).
// DIVA는 투자기간 종료일을 공시하지 않아 만기일에서 역산한다.
//   존속기간       = 만기일 - 결성일
//   투자기간       = clamp(존속기간 - 3년, 최소 3년, 최대 5년)
//   투자기간 종료일 = 결성일 + 투자기간
// 예: 통상 존속 8년이면 투자기간 5년. 업계 통상값을 단순화한 것이라 조합마다 실제와 다를 수 있다 → 화면에 '추정'이라고 적는다.

const YEAR_MS = 365.25 * 86_400_000;

/** 투자기간(년). 결성일·만기일이 없거나 순서가 뒤집혔으면 null. */
export function investYears(formation: string | null, maturity: string | null): number | null {
  if (!formation || !maturity) return null;
  const f = Date.parse(`${formation}T00:00:00Z`), m = Date.parse(`${maturity}T00:00:00Z`);
  if (!Number.isFinite(f) || !Number.isFinite(m) || m <= f) return null;
  return Math.min(5, Math.max(3, (m - f) / YEAR_MS - 3));
}

/** 투자기간 종료일(yyyy-mm-dd). 계산할 수 없으면 null. */
export function investEndDate(formation: string | null, maturity: string | null): string | null {
  const y = investYears(formation, maturity);
  if (y == null || !formation) return null;
  // 정수 해는 달력으로 더한다(2020-01-01 + 5년 = 2025-01-01). 365.25일로만 더하면 하루가 밀려 달이 바뀐다.
  const d = new Date(`${formation}T00:00:00Z`);
  const whole = Math.floor(y + 1e-9);
  d.setUTCFullYear(d.getUTCFullYear() + whole);
  return new Date(d.getTime() + Math.max(0, y - whole) * YEAR_MS).toISOString().slice(0, 10);
}

/** 두 날짜 사이 개월 수(내림). to가 from보다 앞이면 음수. */
export function monthsBetween(from: string, to: string): number {
  return Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / (YEAR_MS / 12));
}
