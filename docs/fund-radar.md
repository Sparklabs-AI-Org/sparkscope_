# 펀드 레이더 — 투자 가능한 자펀드 찾기

벤처1본부가 포트폴리오사의 다음 투자를 연결할 펀드를 찾는 화면과 JSON API입니다.

- 화면: `/dashboard/funds` (사내 계정만)
- 사내 로그인용 API: `GET /api/fund-radar`
- 다른 도구용 API: `GET /api/partner/fund-radar` + `Authorization: Bearer <FUND_RADAR_API_KEY>`
  - 키는 24자 이상이어야 하고, 환경변수가 없으면 503으로 닫힙니다. 블루사이트용 `PARTNER_API_KEY`와 별개입니다.

## 자료

| 출처 | 무엇 | 갱신 |
|---|---|---|
| `data/fund-radar/funds.json` | 벤처투자조합 공시 + 모태 자조합 + 기사 원문 | 공시 파일이 새로 나오면 스크립트로 다시 만든다 |
| `data/fund-radar/kvic-calls.json` | 한국벤처투자 출자 공고의 분야별 주목적 + 선정 결과로 찾은 펀드별 출자 분야 | 새 선정 결과가 나오면 사람이 공고를 읽고 더한다(자동 갱신 아님) |
| `data/fund-radar/other-calls.json` | 같은 내용, 한국벤처투자가 아닌 출자기관(KIF·성장금융·농금원 등). `issuer`에 기관 이름 | 위와 같음. 같은 펀드가 두 파일에 있으면 한국벤처투자가 먼저다 |
| `Fund`·`Deal` 표 | 매일 07:30 추출기(`deal-extract.ts`)가 쌓는 결성·투자 소식 | 매일 자동 |
| `shared_ro.external_funds` | 이준행 매니저가 정리한 DIVA 현황(`FUND_DB_URL`) | 반기. 없으면 건너뛴다 |
| `DashboardInsight` (`fund_radar_feedback`) | 사람이 누른 O/X | 누르는 즉시 |

DB 구조는 바꾸지 않았습니다. 매일 추출기가 새로 읽는 주목적 원문·대표펀드매니저·신기술조합 여부·투자기간은 `FundSource.extracted` JSON에 들어갑니다.

## 값의 뜻

- `formed.kind`: `FORMED` 결성일(모태 자료) / `REGISTERED` 조합 등록일(공시) / `REPORTED` 기사 보도일 / `STATED` 기사 문장에 적힌 결성 시기(달까지만 정확하고 날짜는 그 달 말일)
- `investEnd.basis`: `ARTICLE` 기사에 적힌 투자기간 / `FORMULA` 만기일에서 거꾸로 계산한 **추정**(`fund-invest-period.ts`)
- `purposes[].quote`: 기사 문장 그대로. `tags`는 이 문장과 공시 구분에서만, `tagsFromNameOnly`는 펀드 이름에서만 읽은 것
- `callPurpose`: **공고 기준 주목적**. 선정 결과에서 이 펀드의 출자 분야(`field`)를 찾고, 그 분야의 출자 공고 문장(`quote`)을 옮긴 것. 이 펀드만의 원문이 아니며 규약은 다를 수 있다
  - 선정 결과에는 펀드 이름이 없어 운용사·시기·규모·이름으로 대조했다. 맞은 항목은 `matchedBy`, 근거는 `call.url`·`result.url`. 후보가 둘 이상이라 갈리지 않으면 넣지 않았다
  - `issuer`는 출자사업을 낸 기관. `call.outlet`·`result.outlet`이 있으면 공고 원문을 열지 못해 그 매체의 보도로 확인한 것이다(`quote`도 기사 문장)
  - `quote`의 `…`는 각주·세부 설명을 뺀 자리. `tags`는 공고를 사람이 읽고 적었고, 빈 칸은 공고에 그 제한이 없다는 뜻이다
  - `open: true`는 운용사나 출자자가 투자 대상을 정하는 분야(루키리그·오픈이노베이션·2023년 초격차 민간제안). 공고만으로 주목적을 알 수 없다
    - 이런 분야는 선정 기사에 운용사별 주목적이 적혀 있으면 그 문장을 `news-facts.json`에 조합 정식 명칭으로 넣어 `purposes`로 보여 준다(2024년 루키리그 9개, 2025년 1개). 한 문장에 여러 운용사가 섞여 있으면 다른 운용사 부분을 `…`로 줄였다
  - 화면에서 '주목적이 틀림'을 누르면 같이 감춘다
- `remainingEok`: 항상 `null`. 실제 잔여액은 공개 자료에 없다
- `gpRecentDeals`: 펀드가 아니라 **운용사** 단위 투자 내역. `date`는 보도일
- `nameKey`: DIVA 조합명과 대조하는 열쇠(정식 명칭에서 띄어쓰기·기호·'제2호'의 '제'를 뺀 것)

## API 조건

| 이름 | 값 |
|---|---|
| `scope` | `recent` 결성 30개월 이내(기본) · `ending` 투자기간 12개월 안에 종료 · `ending18` 18개월 안 · `ending24` 24개월 안(뒤 범위가 앞 범위를 포함) · `all` |
| `sector` `stage` `region` | 화면의 선택지 이름 또는 `로봇`, `시드`, `부산` 같은 말. 모르는 값이면 400과 함께 선택지 목록을 준다 |
| `roundEok` | 라운드 금액(억 원). 펀드 전체보다 크면 뺀다 |
| `fundStage` | `CLOSED`(기본) · `GP_SELECTED` · `ANNOUNCED`. 결성 전 펀드의 금액은 `targetEok`(목표액)에 들어간다 |
| `vehicle` | `VC` 벤처투자조합 · `NEWTECH` 신기술조합 · `OTHER` |
| `q` · `purposeOnly=1` | 검색어 · 주목적을 아는 것만(기사 원문 또는 공고 기준, `open` 제외) |
| `sort` · `limit` · `offset` | `ending`/`new`/`size` · 최대 200 · 시작 위치 |
| `name` | 조합 정식 명칭 하나만 조회. 없으면 404 |
| `view=news` · `days=7` | 최근 새로 결성된 펀드와 투자기간이 12개월 안으로 들어온 펀드 |

`match.basis`는 아래 순서로 정렬됩니다. 조건이 여럿이면 가장 약한 근거를 따릅니다.

`SOURCE`(기사 원문·공시로 확인) → `CALL`(출자 공고 기준으로 맞음) → `NAME`(이름으로 짐작) → `OPEN`(주목적은 아는데 그 조건이 적혀 있지 않음) → `UNKNOWN`(주목적을 모름)

- `OPEN`은 공고에 그 조건의 제한이 없거나, 기사 주목적 문장이 그 조건을 말하지 않는 경우입니다. 기사 문장은 단계·지역을 따로 적지 않는 일이 많아, 말이 없다고 빼지 않습니다
- `match.why`는 근거를 찾은 조건, `match.notStated`는 주목적 문장·공고에 적혀 있지 않은 조건입니다
- 같은 `basis` 안에서는 `why`가 많은 펀드가 먼저 나옵니다

## 공시 파일이 새로 나왔을 때

공공데이터포털에서 세 파일(15168082 · 15123555 · 3060708)을 받아 실행합니다. DB에는 손대지 않습니다.

```bash
npx tsx scripts/fund-radar/build.ts --registry 벤처투자조합현황.csv --registry-asof 2026-07-31 --kvic 모태자조합.csv --kvic-asof 2025-12-31 --kvic-gp 운용사구분.csv --log match.log
```

`match.log`에는 이름이 정확히 같지 않은데 같은 펀드로 본 것, 애매해서 뺀 것, 옛 펀드라 걸러낸 것이 남습니다. 새 펀드가 아닌 것으로 확인되면 `data/fund-radar/exclude.json`에 이름과 이유를 적습니다.
