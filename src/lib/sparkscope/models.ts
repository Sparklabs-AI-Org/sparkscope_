/**
 * SparkScope가 부르는 OpenAI 채팅 모델을 모두 여기서 정한다.
 *
 * 2026-12-21 OpenAI가 gpt-4o / gpt-4o-mini / gpt-4.1 / gpt-4.1-mini를 2027-01-14에 종료한다고 해서
 * (https://developers.openai.com/api/docs/deprecations, 공지 2026-10-14) 공식 후속 gpt-6-luna와 gpt-6.1-terra로 옮겼다.
 * 다음 교체는 이 파일 한 곳(또는 env)만 고치면 된다.
 *
 * - FAST: 분류·요약·번역·키워드처럼 많이, 싸게 도는 일. 예전 gpt-4o-mini 자리.
 * - DEEP: 심층분석·정책/딜 추출·경쟁사 인사이트·브리핑 순위/대본. 예전 gpt-4.1 / gpt-4o 자리.
 *
 * 단가(표준, 1M 토큰당, 2026-12 기준 https://developers.openai.com/api/docs/pricing):
 *   gpt-4o-mini $0.15/$0.60 · gpt-4.1 $2.00/$8.00 · gpt-4o $2.50/$10.00 (종료)
 *   gpt-6-luna  $0.10/$0.50 · gpt-6.1-terra $1.00/$5.00
 * FAST는 luna(예전보다도 싸다), DEEP은 terra다. luna는 pitchScore를 흔들어 DEEP에서 탈락 — analyzer.ts 위 비교 기록.
 *
 * GPT-6 계열은 추론 모델이라 Chat Completions 호출 모양이 다르다.
 * - max_tokens 대신 max_completion_tokens. 추론 토큰도 이 한도에 들어간다.
 * - reasoning_effort를 꼭 정한다. luna·terra는 'none'을 받는다.
 * - effort가 'none'이 아니면 temperature / top_p를 보내면 안 된다. 그래서 모든 호출에서 뺐다.
 * - luna는 Chat Completions에서 function calling을 effort 'none'일 때만 받는다(현재 도구 호출은 gpt-5.4-mini 쪽뿐).
 */
import type { ReasoningEffort } from 'openai/resources/shared';

const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high'] as const;
type Effort = (typeof EFFORTS)[number];

function effortFromEnv(value: string | undefined, fallback: Effort): Effort {
  const v = value?.trim().toLowerCase();
  return (EFFORTS as readonly string[]).includes(v ?? '') ? (v as Effort) : fallback;
}

export const FAST_MODEL = process.env.SPARKSCOPE_FAST_MODEL?.trim() || 'gpt-6-luna';
export const DEEP_MODEL = process.env.SPARKSCOPE_DEEP_MODEL?.trim() || 'gpt-6.1-terra';
export const FAST_EFFORT: Effort = effortFromEnv(process.env.SPARKSCOPE_FAST_EFFORT, 'none');
export const DEEP_EFFORT: Effort = effortFromEnv(process.env.SPARKSCOPE_DEEP_EFFORT, 'low');

/** 추론 토큰이 답보다 먼저 한도를 먹어 JSON이 잘리지 않도록, effort에 따라 한도에 더하는 여유분. */
const REASONING_HEADROOM: Record<Effort, number> = { none: 0, minimal: 1000, low: 2000, medium: 6000, high: 16000 };

type ModelParams = { model: string; reasoning_effort: ReasoningEffort; max_completion_tokens?: number };

function params(model: string, effort: Effort, maxTokens?: number): ModelParams {
  const p: ModelParams = { model, reasoning_effort: effort };
  if (maxTokens) p.max_completion_tokens = maxTokens + REASONING_HEADROOM[effort];
  return p;
}

/** `openai.chat.completions.create({ ...fastParams(2000), messages })` — maxTokens는 답 자체의 한도(예전 max_tokens). */
export const fastParams = (maxTokens?: number) => params(FAST_MODEL, FAST_EFFORT, maxTokens);
export const deepParams = (maxTokens?: number) => params(DEEP_MODEL, DEEP_EFFORT, maxTokens);
