// 사건 요약: 여러 출처의 제목에서 '무엇을, 몇 발, 어디서, 어디로'를 뽑아 한눈에 읽히는 형태로 만든다.
// 규칙 기반 추출이므로 기사 표현이 다르면 비어 있을 수 있다 (비어 있으면 화면에 '미상'으로 표시).
import { OBSERVER_SOURCES } from "./correlate.js";
import type { CrisisEvent, Signal } from "./types.js";
import type { DomainId, Level } from "./warrisk.js";
import { TRIPWIRE_BY_ID, matchTripwire } from "./tripwires.js";
import { COMMENTARY_RE, airspaceViolated, PROVOCATION_RE, launchTitleKind, selfReportDay, type LaunchTitleKind } from "./classify.js";

export interface Place {
  name: string;
  lat: number;
  lon: number;
}

export interface EventBrief {
  /** 사람이 읽는 한 줄 요약 (예: "북한, 탄도미사일 10여 발 발사 → 동해 (일본 EEZ 밖)") */
  headline: string;
  /** 북한의 실제 발사·사격·경보 사건인지 (논평·분석 기사는 false) */
  isProvocation: boolean;
  weapon?: string;
  count?: string;
  launchArea?: Place;
  impactArea?: Place & { note?: string };
  distanceKm?: number;
  apogeeKm?: number;
  /** 1 관심 · 2 주의 · 3 경계 · 4 심각 · 5 위급 */
  danger: { level: 1 | 2 | 3 | 4 | 5; label: string; reason: string };
  /** 사건 기준 시각 (발생 > 공개 > 감지) */
  at: number;
  /** 언론 보도만 있고 교차확인도 안 된 사건 (12/14) — 경보 단어 항목을 절반만 켠다 */
  unconfirmed?: boolean;
  /** 한반도 연관도 0~3 (relevance.ts) — 상태를 만들 때 붙는다. relBy: 낱말로 매긴 임시(auto)인지 분석관 판단(analyst)인지 */
  rel?: 0 | 1 | 2 | 3;
  relBy?: "auto" | "analyst";
  relWhy?: string;
  latest?: { title: string; at: number; url?: string; source: string };
  /** 자국민·대사관 가족·미군 가족이 한국을 떠나는 움직임 (훈련·가짜·계획 제외).
   *  confirmed = 정부 발표 원문 또는 두 곳 이상 교차확인, official = 공식 인용 보도 한 곳, media = 공식 인용 없는 보도 */
  evacuation?: "confirmed" | "official" | "media";
  /** 경보 단어(군·정부 태세 변화, 북한 전시 태세 명령, 돈·사람이 빠지는 행동) — 훈련·부인 제외. 판정에서 해당 영역을 최소 그 수준으로 올린다 */
  posture?: { id: string; label: string; domain: DomainId; level: Level }[];
  /** 북한 매체 발표로만 알려진 발사 — day = 그 매체가 말하는 날(한국 시각 0시), reportedAt = 첫 보도 시각. at 은 그날 정오(시각 미상) */
  selfReport?: { day: number; reportedAt: number };
  /** 화면에 덧붙이는 한 줄 설명 */
  note?: string;
  /** 출처 성격 — 저장된 판정(basis)이 아니라 지금 규칙으로 다시 읽은 제목으로 정한다. 규칙이 바뀌면 옛 사건의 표시도 따라 바뀐다
   *  (2026-11-02: 해설 기사 '합참 "北발사체 모두 공지하진 않아"'가 저장 당시 판정대로 '속보 1곳'으로 보였다) */
  sourceLabel?: string;
}

const DANGER_LABEL = ["", "관심", "주의", "경계", "심각", "위급"] as const;
const H = 3600_000;
/** 북한의 '행동'이 아닌 사건 종류 — 발사 예고 항행경보·GPS 교란·항공기 급감·항공 비상·일반 지진은 도발(발사·포격) 목록에 넣지 않는다 */
const NOT_AN_ACT = new Set(["launch_notice", "gps_interference", "airspace_anomaly", "aviation_emergency", "seismic_anomaly", "world_event", "air_incursion", "security_news"]); // air_incursion: 러시아·중국 군용기의 KADIZ 진입은 북한의 행동이 아니다 — 북한 도발 통계·손님 사건 알림에 넣지 않는다
const kstText = (ms: number, time = true) => {
  const d = new Date(ms + 9 * H);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}${time ? ` ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}` : ""}`;
};

// 발사 지점 (공개 지명 기준 대략 좌표)
const LAUNCH_PLACES: [RegExp, Place][] = [
  [/순안|Sunan/i, { name: "평양 순안 일대", lat: 39.2, lon: 125.67 }],
  [/평양|Pyongyang/i, { name: "평양 일대", lat: 39.03, lon: 125.75 }],
  [/동창리|서해위성발사장|Sohae|Tongchang/i, { name: "평북 동창리", lat: 39.66, lon: 124.7 }],
  [/신포|Sinpo/i, { name: "함남 신포", lat: 40.03, lon: 128.18 }],
  [/원산|갈마|Wonsan/i, { name: "강원 원산 일대", lat: 39.17, lon: 127.48 }],
  [/함흥|Hamhung/i, { name: "함남 함흥 일대", lat: 39.92, lon: 127.54 }],
  [/숙천|Sukchon/i, { name: "평남 숙천", lat: 39.41, lon: 125.63 }],
  [/문덕|Mundok/i, { name: "평남 문덕", lat: 39.6, lon: 125.5 }],
  [/강동|Kangdong/i, { name: "평양 강동", lat: 39.15, lon: 126.1 }],
  [/구성|Kusong/i, { name: "평북 구성", lat: 39.98, lon: 125.24 }],
  [/개성|Kaesong/i, { name: "개성 일대", lat: 37.97, lon: 126.55 }],
  [/강령|Kangryong/i, { name: "황남 강령", lat: 37.9, lon: 125.5 }],
  [/황해|Hwanghae/i, { name: "황해도 일대", lat: 38.3, lon: 125.6 }],
  [/풍계리|Punggye/i, { name: "함북 풍계리 핵실험장", lat: 41.28, lon: 129.08 }],
  [/평북|North Pyongan/i, { name: "평안북도 일대", lat: 40.0, lon: 125.0 }],
  [/평남|South Pyongan/i, { name: "평안남도 일대", lat: 39.4, lon: 125.9 }],
];

// 낙하·사격 방향 (구체적인 표현을 먼저 검사)
const IMPACT_PLACES: [RegExp, Place & { note?: string }][] = [
  [/일본\s*상공|over Japan/i, { name: "일본 상공 통과 → 태평양", lat: 39.5, lon: 146.0, note: "일본 열도 통과" }],
  [/EEZ\s*(안|내)|inside .{0,20}EEZ|within .{0,20}EEZ/i, { name: "동해 · 일본 EEZ 안", lat: 41.0, lon: 137.5, note: "일본 배타적경제수역 안 낙하" }],
  [/EEZ\s*밖|outside .{0,20}EEZ/i, { name: "동해 · 일본 EEZ 밖", lat: 40.3, lon: 133.6, note: "일본 배타적경제수역 밖 낙하" }],
  [/연평|Yeonpyeong/i, { name: "서해 연평도 인근", lat: 37.67, lon: 125.7 }],
  [/백령|Baengnyeong/i, { name: "서해 백령도 인근", lat: 37.97, lon: 124.7 }],
  [/NLL|북방한계선/i, { name: "서해 NLL 인근", lat: 37.75, lon: 125.2 }],
  [/동해|East Sea|Sea of Japan/i, { name: "동해상", lat: 39.6, lon: 131.0 }],
  [/서해|황해상|Yellow Sea|West Sea/i, { name: "서해상", lat: 37.9, lon: 124.2 }],
];

const NUM_KO: Record<string, string> = { 한: "1", 두: "2", 세: "3", 네: "4", 다섯: "5" };
const NUM_EN: Record<string, string> = { a: "1", an: "1", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", eight: "8", ten: "10" };

export function extractCount(text: string): string | undefined {
  let m = /(\d+)\s*(여)?\s*발/.exec(text);
  if (m) return `${m[1]}${m[2] ? "여" : ""} 발`;
  m = /(한|두|세|네|다섯)\s*발/.exec(text);
  if (m) return `${NUM_KO[m[1]]} 발`;
  if (/여러\s*발|수\s*발|다수/.test(text)) return "여러 발";
  m = /(around|about|some|at least|up to)?\s*\b(\d+|two|three|four|five|six|eight|ten)\b\s+(?:[a-z-]+\s+){0,3}(missiles|rockets|shells|rounds)/i.exec(text);
  if (m) {
    const n = NUM_EN[m[2].toLowerCase()] ?? m[2];
    return `${m[1] ? "약 " : ""}${n} 발`;
  }
  if (/multiple|several|salvo|barrage/i.test(text)) return "여러 발";
  return undefined;
}

export function extractWeapon(text: string): string | undefined {
  const rules: [RegExp, string][] = [
    [/ICBM|대륙간/i, "대륙간탄도미사일(ICBM)"],
    [/SLBM|잠수함\s*발사/i, "잠수함발사탄도미사일(SLBM)"],
    [/극초음속|hypersonic/i, "극초음속 미사일"],
    [/순항\s*미사일|cruise missile/i, "순항미사일"],
    [/600\s*(㎜|mm)|초대형\s*방사포/i, "600㎜ 초대형 방사포"],
    [/방사포|rocket launcher|MLRS/i, "방사포"],
    [/탄도|ballistic/i, "탄도미사일"],
    [/해안포|coastal artillery/i, "해안포"],
    [/포격|포탄|artillery|shell/i, "포병 사격"],
    [/미사일|missile/i, "미사일(종류 미상)"],
    [/발사체|projectile/i, "미상 발사체"],
  ];
  for (const [re, name] of rules) if (re.test(text)) return name;
  return undefined;
}

function km(text: string, re: RegExp): number | undefined {
  const m = re.exec(text);
  return m ? Number(m[1].replace(/,/g, "")) : undefined;
}


/** 여러 기사에서 뽑은 값 중 가장 많이 나온 것 (동률이면 먼저 나온 것) */
function vote<T>(values: (T | undefined)[], key: (v: T) => string = String): T | undefined {
  const counts = new Map<string, { v: T; n: number; first: number }>();
  values.forEach((v, i) => {
    if (v === undefined) return;
    const k = key(v);
    const c = counts.get(k);
    if (c) c.n++;
    else counts.set(k, { v, n: 1, first: i });
  });
  return [...counts.values()].sort((a, b) => b.n - a.n || a.first - b.first)[0]?.v;
}

function placeIn<T extends Place>(text: string, table: [RegExp, T][]): T | undefined {
  for (const [re, p] of table) if (re.test(text)) return p;
  return undefined;
}

/** 사건 하나를 사람이 읽기 쉬운 요약으로 변환 */
export function briefEvent(e: CrisisEvent, signals: Signal[]): EventBrief {
  const sorted = [...signals].sort((a, b) => (a.publishedTime ?? a.detectedTime) - (b.publishedTime ?? b.detectedTime));
  const texts = sorted.map((s) => `${s.title} ${s.summary ?? ""}`);
  const all = texts.join(" \n ");
  // 언론 제목 한 줄씩의 성격: 발사 보도 / 북한 매체 발표 / 해설·반응 / 지난 발사 이야기 (classify.ts launchTitleKind)
  const kinds: LaunchTitleKind[] = sorted.map((s) => (s.sourceKind === "media" ? launchTitleKind(s.title) : OBSERVER_SOURCES.has(s.source) ? "none" : "report")); // 배경 관측(인터넷 장애·여행경보)은 '쐈다'는 보고가 아니다
  let at = e.eventTime ?? e.firstPublishedTime ?? e.firstDetectedTime;
  const latestSig = sorted[sorted.length - 1];
  const latest = latestSig ? { title: latestSig.title, at: latestSig.publishedTime ?? latestSig.detectedTime, url: latestSig.url, source: latestSig.source } : undefined;

  const cats = new Set(e.categories);
  const strikeLike = cats.has("missile") || cats.has("artillery") || cats.has("air_raid_alert");
  const evacOnly = cats.has("evacuation") && cats.size === 1;
  // 저장된 신호의 경보 단어를 지금 규칙으로 다시 확인한다 (12/1: 산불 '국가동원령'이 수집 때 '한국 동원령'으로 저장돼, 규칙을 고친 뒤에도 '심각'으로 남았다)
  const stillTripwire = (s: Signal) => matchTripwire(s.title)?.tripwire.id === s.tripwire;
  const postureOnly = cats.has("posture") && cats.size === 1;
  // 경보 단어: 이 사건을 이룬 신호들이 걸린 단어 (훈련·부인 신호는 뺀다)
  const posture = postureOnly && !e.drill && !e.retracted
    ? [...new Map(signals.filter((s) => s.tripwire && !s.drill && !s.retraction && TRIPWIRE_BY_ID[s.tripwire] && stillTripwire(s)).map((s) => {
        const t = TRIPWIRE_BY_ID[s.tripwire!];
        return [t.id, { id: t.id, label: t.label, domain: t.domain, level: t.level }] as const;
      })).values()]
    : [];
  // 북한의 실제 발사·사격인가: 1차 원천이면 그렇다. 언론만 있으면 '쐈다'는 보도나 북한 매체 발표가 하나는 있어야 하고,
  // 공식 인용 속보는 '…제원 분석 중' 같은 꼬리가 붙어도 인정한다. 지난 발사를 두고 하는 기사(meta)만으로는 새 발사가 아니다
  // 북한 인터넷 장애 경보(IODA)는 센서 관측이지 북한의 행동이 아니다 — '마지막 도발'로 적히던 문제 (11/14)
  const act = [...cats].some((c) => !NOT_AN_ACT.has(c)) && !(signals.length > 0 && signals.every((s) => s.source === "ioda"));
  // '1차 원천'은 그 발사·포격을 직접 알린 것이어야 한다 (11/18): 인터넷 장애 경보·여행경보 같은 배경 관측이 미사일 기사와 한 사건으로 묶여 있어도
  // 그것이 발사의 근거는 아니다 — 그런 사건은 언론 기사만 있는 것으로 보고, 기사가 '쐈다'고 할 때만 발사로 적는다
  const primaryAct = e.basis === "primary" && (signals.length === 0 || signals.some((s) => s.sourceKind !== "media" && !OBSERVER_SOURCES.has(s.source) && !NOT_AN_ACT.has(s.category)));
  const isProvocation =
    !evacOnly && !postureOnly && !e.drill && !e.retracted && act &&
    (primaryAct || kinds.some((k) => k === "report" || k === "self") || (e.basis === "official_quote" && kinds.includes("commentary")));

  // 북한 매체 발표로만 알려진 발사(합참·일본 발표 없음): 기사 시각이 아니라 그 매체가 말하는 날(보통 전날)의 일로 둔다. 시각은 모른다
  const selfIdx = kinds.indexOf("self");
  let selfReport: EventBrief["selfReport"];
  if (isProvocation && e.basis === "media" && selfIdx >= 0) {
    const s = sorted[selfIdx];
    const reportedAt = s.publishedTime ?? s.detectedTime;
    const day = selfReportDay(s.title, reportedAt);
    selfReport = { day, reportedAt };
    at = Math.min(day + 12 * H, reportedAt);
  }

  // 실제 발사를 보도한 문장만으로 수치를 뽑고, 기사마다 다르면 다수결 (논평·분석 기사의 숫자 혼입 방지)
  const isLaunchText = (i: number) =>
    sorted[i].sourceKind === "media" ? kinds[i] === "report" || kinds[i] === "self" : PROVOCATION_RE.test(texts[i]) && !COMMENTARY_RE.test(texts[i]);
  const launchTexts = texts.filter((_, i) => isLaunchText(i));
  const factTexts = launchTexts.length ? launchTexts : texts.filter((t, i) => kinds[i] !== "meta" && !COMMENTARY_RE.test(t));
  const facts = factTexts.join(" \n ") || all;
  // 보도된 그대로 (12/9: 합참 '미상 발사체'·일본 '탄도미사일 가능성'인데 '탄도미사일 발사'로 확정해 적었다) — 그 무기를 말한 글이 모두 '가능성·추정·듯'이면 '추정'을 붙인다
  // 그 주장 바로 옆의 말만 본다 — '탄도미사일 가능성 물체 발사…EEZ 밖 낙하'는 무기는 추정이지만 낙하 지점은 단정이다
  const W_HEDGE = /(탄도|미사일|발사체|missile)\S*\s*(가능성|추정|으로\s*추정|으로\s*보이)|(탄도|미사일)\S*(이면|일\s*경우|인지)|(possible|possibly|suspected|apparent|potential(ly)?)\s+(ballistic\s+)?(missile|projectile)/i;
  const I_HEDGE = /(낙하|떨어)\S{0,4}\s*(듯|추정|것으로\s*보)|(possibly|may have|apparently|likely)\s+landed/i;
  const weapon0 = strikeLike || cats.has("launch_notice") ? vote(factTexts.map(extractWeapon)) : undefined;
  const weapon = weapon0 && !/미상/.test(weapon0) && !factTexts.some((t) => extractWeapon(t) === weapon0 && !W_HEDGE.test(t)) ? `${weapon0} 추정` : weapon0;
  const count = strikeLike ? vote(factTexts.map(extractCount)) : undefined;
  const launchArea =
    vote(factTexts.map((t) => placeIn(t, LAUNCH_PLACES)), (p) => p.name) ??
    (cats.has("nuclear_test") && e.lat ? { name: "함북 풍계리 인근", lat: e.lat, lon: e.lon! } : undefined);
  // 낙하 지점은 더 구체적인 표현(EEZ 등)이 하나라도 있으면 우선
  const impacts = strikeLike ? factTexts.map((t) => placeIn(t, IMPACT_PLACES)).filter((p): p is NonNullable<typeof p> => !!p) : [];
  const impact0 = impacts.length ? impacts.sort((a, b) => IMPACT_PLACES.findIndex(([, p]) => p === a) - IMPACT_PLACES.findIndex(([, p]) => p === b))[0] : undefined;
  const impactArea = impact0 && !factTexts.some((t) => placeIn(t, IMPACT_PLACES)?.name === impact0.name && !I_HEDGE.test(t)) ? { ...impact0, name: `${impact0.name} 추정` } : impact0;
  const distanceKm = km(facts, /(\d[\d,]*)\s*(?:km|㎞|킬로)/i);
  const apogeeKm = km(facts, /(?:고도|정점고도|apogee|altitude of)\s*(?:약\s*)?(\d[\d,]*)\s*(?:km|㎞)?/i);

  // 위험도 판정
  let level: 1 | 2 | 3 | 4 | 5 = 1;
  let reason = "관련 보도·분석";
  // 한국을 떠나는 움직임: 훈련·가짜·'유사시 계획'(심각도 85 미만)은 관심 수준으로만
  const evacLive = evacOnly && !e.drill && !e.retracted && e.severity >= 85;
  const evacuation: EventBrief["evacuation"] = evacLive ? (e.status !== "UNVERIFIED" ? "confirmed" : e.basis === "media" ? "media" : "official") : undefined;
  const pTop = posture.reduce((m, p) => Math.max(m, p.level), 0);
  if (postureOnly && posture.length) [level, reason] = [(pTop >= 3 ? 4 : pTop === 2 ? 3 : 2) as 2 | 3 | 4, `경보 단어: ${posture.map((p) => p.label).join("·")}`];
  else if (postureOnly) reason = e.drill ? "경보 단어 (훈련)" : "경보 단어 (부인·오보)";
  else if (evacOnly && e.drill) reason = "대피·후송 훈련";
  else if (evacOnly && e.retracted) reason = "가짜·허위로 확인된 대피 안내";
  else if (evacuation) [level, reason] = evacuation === "confirmed" ? [5, "외국 정부·주한미군의 철수·출국 권고 (확인)"] : [4, `한국을 떠나라는 보도${evacuation === "media" ? " (공식 인용 없음, 확인 중)" : " (공식 인용, 교차확인 전)"}`];
  else if (evacOnly) reason = "대피 계획·검토 보도";
  else if (e.drill) reason = "훈련 상황";
  else if (e.retracted) reason = "오발령·해제됨";
  else if (cats.has("air_raid_alert") && e.status === "CONFIRMED") [level, reason] = [5, "정부 민방위 경보 발령"];
  else if (cats.has("nuclear_test") && e.status !== "UNVERIFIED") [level, reason] = [5, "핵실험 의심 지진 교차확인"];
  else if (isProvocation && cats.has("artillery") && /연평|백령|우리\s*(영토|측)|피격|South Korean (island|territory)/i.test(facts)) [level, reason] = [5, "우리 영토 인근 포격"];
  else if (isProvocation && /ICBM|대륙간|일본\s*상공|over Japan|EEZ\s*(안|내)/i.test(facts)) [level, reason] = [4, "장거리·일본 상공/EEZ 관련 발사"];
  else if (isProvocation && cats.has("artillery") && /포격|해안포|artillery|shell/i.test(facts)) [level, reason] = [4, "포병 사격"];
  else if (isProvocation && weapon && /탄도|ICBM|SLBM|극초음속/.test(weapon)) [level, reason] = [3, "탄도미사일 발사"];
  else if (isProvocation && strikeLike) [level, reason] = [2, "미사일·방사포 발사"];
  else if (cats.has("launch_notice") && e.status !== "UNVERIFIED" && e.severity >= 55) [level, reason] = [2, "발사 예고 항행경보"];
  else if (cats.has("nuclear_test") || cats.has("seismic_anomaly")) [level, reason] = [2, "북한 지역 지진 (원인 확인 중)"];
  else if (cats.has("airspace_anomaly") || cats.has("gps_interference")) [level, reason] = [1, cats.has("airspace_anomaly") ? "항공기 급감 (센서 하나의 관측 — 참고)" : "GPS 교란 정보"]; // 11/14: 항공기 급감은 수신망 장애로도 생긴다 — 주요 소식이 아니라 참고로
  // 주변국 군용기 (11/17): KADIZ 진입은 한 해 열 번 남짓 있는 일이지만 '주요 소식'으로 보인다(주의). 영공을 실제로 침범했으면 경계
  if (cats.has("air_incursion") && !e.drill && !e.retracted && level < 3) [level, reason] = e.severity >= 70 || [e.title, ...signals.map((x) => x.title)].some(airspaceViolated) ? [3, "주변국 군용기의 영공 침범"] : [Math.max(level, 2) as 2, "주변국 군용기의 방공식별구역(KADIZ) 진입 — 영공 침범은 아님"];
  // 넓은 그물로 받은 군사·안보 소식 (11/17): 분석관이 판단하기 전에는 군 당국 발표 인용만 '주의'로 보이고, 나머지는 참고. 판단이 오면 state 가 그 값으로 바꾼다
  if (cats.size === 1 && cats.has("security_news") && !e.drill && !e.retracted) [level, reason] = e.severity >= 40 ? [2, "군 당국 발표 — 클로드가 중요도를 확인하기 전"] : [1, "군사·안보 소식 — 클로드가 중요도를 확인하기 전"];
  if (cats.has("world_event")) reason = "세계 정세 (참고)";
  if (selfReport) reason += " · 북한 매체 발표";

  let headline: string;
  if (isProvocation && strikeLike && cats.has("air_raid_alert")) headline = "정부 민방위 경보 발령";
  else if (isProvocation && strikeLike) {
    const verb = weapon && /포|사격/.test(weapon) && !/방사포/.test(weapon) ? "사격" : "발사";
    headline = `북한, ${weapon ?? "발사체"}${count ? ` ${count}` : ""} ${verb}${impactArea ? ` → ${impactArea.name}` : ""}${selfReport ? " (북한 매체 발표)" : ""}`;
  } else if (cats.has("nuclear_test") && signals.some((s) => s.sourceKind !== "media")) headline = `북한 풍계리 인근 얕은 지진${e.status !== "UNVERIFIED" ? " (핵실험 의심)" : ""}`;
  // 언론만 있으면 지진 관측이 없다 — '얕은 지진'이라 지어 적지 않고 기사 제목을 그대로 (12/9)
  else headline = e.title;

  return {
    headline,
    isProvocation,
    weapon,
    count,
    launchArea,
    impactArea,
    distanceKm,
    apogeeKm,
    danger: { level, label: DANGER_LABEL[level], reason },
    ...(e.basis === "media" && e.status === "UNVERIFIED" ? { unconfirmed: true } : {}),
    at,
    latest,
    ...(evacuation ? { evacuation } : {}),
    ...(posture.length ? { posture } : {}),
    ...(e.basis === "official_quote" && !kinds.some((k) => k === "report" || k === "self" || k === "commentary") ? { sourceLabel: "해설·후속 기사 (공식 인용)" } : {}),
    ...(selfReport
      ? { selfReport, note: `우리 군·일본 발표 없이 북한 매체 보도(${kstText(selfReport.reportedAt)})로 알려진 발사 — 날짜(${kstText(selfReport.day, false)})만 확인, 시각 미상` }
      : {}),
  };
}

interface Briefed {
  basis: CrisisEvent["basis"];
  brief: EventBrief;
  signals: Signal[];
}

/** 같은 발사를 뒤늦게 다룬 묶음을 앞선 사건에 합친다 (사건 목록은 시각 내림차순, 제자리에서 고친다) */
export function mergeFollowUps<T extends Briefed>(events: T[]): T[] {
  const absorb = (origin: T, later: T) => {
    origin.signals = [...origin.signals, ...later.signals];
    if (later.brief.latest && (!origin.brief.latest || later.brief.latest.at > origin.brief.latest.at)) origin.brief.latest = later.brief.latest;
    events.splice(events.indexOf(later), 1);
  };
  // 북한 매체가 다음 날 스스로 밝힌 시험은 그 날 이미 잡힌 발사(합참·일본 발표, 외신)의 후속 보도로 합친다 — 같은 발사를 두 번 세지 않는다.
  // 합참과 북한은 같은 발사를 다르게 부르므로(10/29 합참 '탄도미사일' = 북한 '600㎜ 방사포') 무기 이름은 맞춰 보지 않는다.
  // 잡힌 발사가 없으면 '북한 발표로만 알려진 발사'로 남는다 (2026-10-31 전술탄도미사일: 합참이 공지하지 않음)
  for (const later of [...events]) {
    const sr = later.brief.selfReport;
    if (!sr) continue;
    const origin = events.find((e) => e !== later && !e.brief.selfReport && e.brief.isProvocation && e.brief.at >= sr.day - 6 * H && e.brief.at <= sr.reportedAt);
    if (origin) absorb(origin, later);
  }
  // 같은 도발을 뒤늦게 다룬 언론 단독 묶음은 앞선(근거가 더 강한) 사건의 후속 보도로 합친다
  for (const later of [...events]) {
    if (later.basis !== "media" || !later.brief.isProvocation || later.brief.selfReport) continue;
    const origin = events.find(
      (e) => e !== later && e.basis !== "media" && e.brief.isProvocation && later.brief.at - e.brief.at >= 0 && later.brief.at - e.brief.at < 18 * H &&
        (!later.brief.weapon || !e.brief.weapon || later.brief.weapon === e.brief.weapon),
    );
    if (origin) absorb(origin, later);
  }
  return events;
}

/** 화면 맨 위 '지금 상황' — 가장 최근 도발의 경과 시간에 따라 위험도를 낮춘다 */
export function currentThreat(briefs: EventBrief[], now = Date.now()) {
  const provocations = briefs.filter((b) => !b.evacuation && !b.posture && (b.isProvocation || b.danger.level >= 3)).sort((a, b) => b.at - a.at);
  const last = provocations[0];
  const active = briefs.filter((b) => now - b.at < 24 * 3600_000);
  const top = active.reduce<EventBrief | undefined>((m, b) => (!m || b.danger.level > m.danger.level ? b : m), undefined);
  let level = top?.danger.level ?? 1;
  // 6시간이 지나면 한 단계 낮춘다 (진행 중인 상황이 아님)
  if (top && now - top.at > 6 * 3600_000 && level > 1) level = (level - 1) as typeof level;
  const label = level <= 1 ? "평시" : DANGER_LABEL[level];
  return {
    level,
    label,
    summary: top && level > 1 ? top.headline : "최근 24시간 동안 확인된 북한의 발사·포격 없음",
    // 날짜만 아는 발사(북한 매체 발표)는 그날 0시(한국 시각)를 함께 넘겨 '어제'·'N일 전'으로 보이게 한다
    lastProvocation: last ? { headline: last.headline, at: last.at, ...(last.selfReport ? { dateOnly: last.selfReport.day } : {}) } : null,
  };
}

/** 이미 저장된 '항공기 급감' 사건 중 평소의 10% 아래로 적힌 것은 수집 이상이다 (11/13 '0대 (평소 56대)') — 화면 목록에서 뺀다. 새로는 pipeline 이 만들지 않는다 */
export function isSensorGlitch(e: { categories: string[]; title: string }): boolean {
  if (e.categories.length !== 1 || e.categories[0] !== "airspace_anomaly") return false;
  const m = /급감:\s*(\d+)대.*평소\s*(\d+)대/.exec(e.title);
  return !!m && +m[1] < +m[2] * 0.1;
}
