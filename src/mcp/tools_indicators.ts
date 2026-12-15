// 징후·경보(I&W) 분석용 MCP 도구. tools.ts 의 registerTools 끝에서 호출된다.
import { addUsage } from "../core/deep.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Env, Reading } from "../core/types.js";
import type { Store } from "../core/store.js";
import { INDICATORS, INDICATOR_BY_ID, GROUP_LABEL, STATE_LABEL } from "../core/indicators.js";
import { detectPatterns, inChineseMoratorium, inExerciseSeason } from "../core/patterns.js";
import { fetchAircraft, fetchMilitaryNeAsia, describeIsr, AIR_REGIONS } from "../core/collectors/adsb.js";
import { fetchUsdKrw } from "../core/collectors/markets.js";
import { fetchText, fmtKst } from "../core/util.js";
import { parseUsAdvisory, parseUkAdvice, US_TRAVEL_RSS, UK_TRAVEL_ATOM } from "../core/collectors/travel.js";
import { fetchKpOutages } from "../core/collectors/ioda.js";
import { searchPosts, ALARM_QUERIES } from "../core/collectors/bluesky.js";
import { fetchNkHotspots, NK_SITES } from "../core/collectors/firms.js";
import { sampleAis, vesselMetrics, KOREA_WATERS_BOX } from "../core/collectors/ais.js";
import { fetchGfwPresence, summarizeGfw, YELLOW_SEA_OFFSHORE } from "../core/collectors/gfw.js";
import { fetchSeaWeather, SEA_POINTS } from "../core/seaweather.js";
import { parseRss, BREAKING_FEEDS } from "../core/collectors/news.js";
import { parseMndList, MND_LIST_URL } from "../core/collectors/koreakr.js";

const out = (data: unknown) => ({ content: [{ type: "text" as const, text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }] });
const fail = (e: unknown) => ({ ...out({ ok: false, error: String((e as Error)?.message ?? e) }), isError: true });

export function describeReading(r: Reading | undefined, id: string) {
  const d = INDICATOR_BY_ID[id];
  if (!r) return { id, label: d?.label, state: "측정 전", value: null };
  return {
    id,
    label: d?.label,
    group: d ? GROUP_LABEL[d.group] : undefined,
    value: r.value,
    unit: d?.unit,
    baseline: r.baseline !== undefined ? +r.baseline.toFixed(1) : null,
    z: r.z !== undefined ? +r.z.toFixed(1) : null,
    samples: r.n,
    state: STATE_LABEL[r.state],
    stateCode: r.state,
    at: fmtKst(r.at),
    latency: d?.latency,
    meta: r.meta,
  };
}

export function registerIndicatorTools(server: McpServer, ctx: { env: Env; store: Store }) {
  const { env, store } = ctx;
  const latestReadings = async (): Promise<Record<string, Reading>> => {
    const raw = await store.getKv("readings");
    return raw ? JSON.parse(raw) : {};
  };

  server.registerTool(
    "get_interpretation",
    {
      title: "자동 해설 (숫자 → 뜻 → 조합 힌트)",
      description:
        "규칙 기반 해석 엔진이 징후판을 읽어 만든 결론 한 줄, 상황 설명 문단, 힌트 목록(위험/안심/주의/사각지대 — 각각 근거·반대 해석·확인 방법), 징후별 뜻풀이를 반환한다. " +
        "분석을 시작할 때 get_situation 과 함께 먼저 읽고, 여기에 없는 조합·맥락(뉴스·외교 일정·훈련 등)을 보태는 것이 분석관의 일이다. 규칙 엔진의 결론을 그대로 베끼지 말고 반증을 시도할 것.",
      inputSchema: { include_per_indicator: z.boolean().default(false).describe("true면 23개 징후 각각의 뜻풀이도 포함") },
    },
    async ({ include_per_indicator }) => {
      try {
        const { buildState } = await import("../core/state.js");
        const st = await buildState(store, Date.now() - 72 * 3600_000, env.DISABLED_SOURCES);
        const it = st.interpretation;
        return out({ now: fmtKst(st.now), headline: it.headline, narrative: it.narrative, context: it.context, hints: it.hints, counts: { abnormal: it.abnormalCount, learning: it.learningCount, unavailable: it.unavailableCount }, perIndicator: include_per_indicator ? it.perIndicator : undefined });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "get_precursor_checklist",
    {
      title: "전쟁 전조 점검표 (규칙 3.0)",
      description:
        "실제 전쟁 사례에서 뽑은 전조 33개가 지금 한반도에서 켜졌는지의 점검표. 자동으로 본 것은 채워져 있고, '확인:'이 붙은 줄은 분석관만 확인할 수 있다. " +
        "search_news 등으로 확인한 뒤 record_precursor_checks 로 남긴다. 한 줄에 하나씩 짧게 온다.",
      inputSchema: {},
    },
    async () => {
      try {
        const { buildState } = await import("../core/state.js");
        const { checklistText } = await import("../core/proximity.js");
        const st = await buildState(store, Date.now() - 14 * 24 * 3600_000, env.DISABLED_SOURCES);
        const p = st.warRisk.live.proximity;
        return { content: [{ type: "text" as const, text: p ? checklistText(p) : "전조 모형을 계산하지 못했다" }] };
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "record_signal_notes",
    {
      title: "신호별 원인 한 줄 기록 (분석관)",
      description:
        "징후판에서 **지금 주의·이상이거나 지난 24시간 안에 이상 구간(episodes_24h)이 있었던 신호에만** '왜 이런가'를 확인해 한 줄로 남긴다(내내 정상이던 신호는 조사하지도 적지도 않는다 — 적어도 저장되지 않는다). 이미 사라진 신호는 언제부터 언제까지 얼마였는지와 함께 적는다. 화면의 그 신호 바로 아래에 '클로드:'로 보인다. " +
        "한 줄에 하나: '징후id: 설명 https://근거주소'. 예: 'air.mil_airborne: 4대 중 3대는 미 공군 수송기(C-17·C-130) 정례 운항, 1대는 한국군 훈련기 — 정찰·급유기는 없어 위협 신호 아님'. " +
        "설명은 사실(기종·시각·보도)과 판단(위협인지 평범한 원인인지)을 함께, 200자 안쪽, 쉬운 말로. 원인을 못 찾았으면 '원인 미확인 — 무엇을 봤는지'를 적는다(추측으로 단정하지 않는다). 36시간 유효, 같은 신호는 새 설명으로 바뀐다. 판정(단계·%)은 바꾸지 않는다.",
      inputSchema: { notes: z.string().min(5).max(6000).describe("줄마다 '징후id: 설명 [https://주소 …]'") },
    },
    async ({ notes }) => {
      try {
        const { parseSignalNotes, mergeSignalNotes, SIGNAL_NOTES_KEY } = await import("../core/signalnotes.js");
        const now = Date.now();
        // 지금 주의·이상인 신호에만 적는다 — 정상 범위인 신호의 설명은 받지 않는다
        const rd = JSON.parse((await store.getKv("readings")) ?? "{}") as Record<string, { state?: string }>;
        // …또는 지난 24시간 안에 이상 구간이 있었던 신호 (잠깐 떴다 사라진 것도 원인을 적는다)
        const { EPISODES_KEY, episodesBy, parseEpisodes } = await import("../core/episodes.js");
        const hadEpisode = Object.keys(episodesBy(parseEpisodes(await store.getKv(EPISODES_KEY)), now, 24 * 3600_000));
        const abnormal = INDICATORS.map((d) => d.id).filter((id) => rd[id]?.state === "anomalous" || rd[id]?.state === "elevated" || hadEpisode.includes(id));
        const add = parseSignalNotes(notes, abnormal, now);
        const n = Object.keys(add).length;
        if (!n) return fail(new Error("저장할 줄이 없다 — '징후id: 설명' 형식인지, 그리고 그 신호가 지금 주의·이상이거나 지난 24시간 안에 이상 구간이 있었는지 확인 (내내 정상이던 신호에는 적지 않는다)"));
        const prev = await store.getKv(SIGNAL_NOTES_KEY);
        await store.setKv(SIGNAL_NOTES_KEY, JSON.stringify(mergeSignalNotes(prev ? JSON.parse(prev) : undefined, add, now)));
        return out({ saved: Object.keys(add) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "record_precursor_checks",
    {
      title: "전조 확인 기록 (분석관)",
      description:
        "점검표에서 분석관이 확인한 항목을 부호로 남긴다. 형식: 'id=값:근거' 를 공백으로 이어 쓴다. 값은 1(확인됨) · 0.5(보도만·미확인) · 0(찾아봤지만 없음). " +
        "예: 'g_talks_collapse=0 i_leader_threat=1:김정은 11/9 연설에서 \"영토 평정\" 언급 m_logistics=0'. 근거는 60자 안쪽, 켜짐·약함에만 쓴다. " +
        "찾아보지 않은 항목은 쓰지 않는다(0 은 '찾아봤지만 없음'이다). 자동으로 켜진 항목을 0 으로 적으면 '약함'으로만 낮아진다. 36시간 유효.",
      inputSchema: { checks: z.string().min(3).max(4000).describe("'id=1:근거 https://기사주소 id=0 id=0.5:근거' 형식 — 켠 항목은 근거 뒤에 기사 주소 1~3개(화면에 출처 링크로 나온다)") },
    },
    async ({ checks }) => {
      try {
        const { parseChecks, PROX_CHECKS_KEY } = await import("../core/proximity.js");
        const c = parseChecks(checks, Date.now());
        const n = Object.keys(c.items).length;
        if (!n) return fail(new Error("읽을 수 있는 항목이 없다 — 'id=값:근거' 형식인지 확인"));
        await store.setKv(PROX_CHECKS_KEY, JSON.stringify(c));
        return out({ saved: n, on: Object.entries(c.items).filter(([, v]) => v.v > 0).map(([k]) => k) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "get_war_risk",
    {
      title: "전쟁 위험 모델 (5개 영역 → 국면 5단계 → 30일 확률)",
      description:
        "정부의 행동·돈의 움직임·군사 동향·북한의 말·사람들의 불안을 영역별로 판정하고, 국면(1 평온 · 2 긴장 · 3 위기 · 4 임박 · 5 교전)과 " +
        "앞으로 30일 국지 충돌·전면전 확률 범위(판단값), '누가 먼저 움직였나', 다음 단계로 올릴 신호, 억제 요인, 사각지대를 반환한다. " +
        "분석관은 이 결과를 출발점으로 삼되 반증을 시도하고, 규칙이 모르는 맥락으로 확률을 조정한 뒤 이유를 record_assessment 에 남긴다.",
      inputSchema: {},
    },
    async () => {
      try {
        const { buildState } = await import("../core/state.js");
        const st = await buildState(store, Date.now() - 14 * 24 * 3600_000, env.DISABLED_SOURCES);
        const t = st.tension;
        return out({
          now: fmtKst(st.now), ...st.warRisk, at: undefined, live: undefined,
          proximity: st.warRisk.proximity && { note: "규칙 3.0 전조 모형 — 자세한 점검표는 get_precursor_checklist", index: st.warRisk.proximity.index, text: st.warRisk.proximity.text, vs: st.warRisk.proximity.vs, mix: st.warRisk.proximity.mix, on: st.warRisk.proximity.signals.filter((x) => x.s === "on").map((x) => `${x.ko}${x.weak ? "(약함)" : ""}`), waiting: st.warRisk.proximity.waiting },
          history: st.history,
          tension: {
            note: "긴장 온도계 — 2016년 이후 하루하루를 같은 잣대(북한 도발·사람들의 불안·한국만의 돈 움직임)로 잰 순위. 확률이 아니다.",
            raw: t.raw, percentile: t.pct, parts: t.parts, drivers: t.drivers,
            similarPastDays: t.view.similar.map((x) => `${x.d} ${x.label} (원점수 ${x.raw})`),
            topPastDays: t.view.top.slice(0, 5).map((x) => `${x.d} ${x.label} (원점수 ${x.raw})`),
          },
          majorProvocationForecast: {
            note: "앞으로 30일·7일 안에 큰 도발(위험도 4 이상: ICBM·일본 상공·포격·위성·핵실험 등)이 있을 확률. 최근 180일 큰 도발 빈도로 만들고 지난 10년 실제 비율로 보정했다(2022~26 검증: 평균값보다 27% 덜 틀림). 전쟁 확률이 아니다.",
            ...st.forecast,
            score: st.history?.score,
          },
          vsYesterday: {
            note: "어제 이맘때(24시간 전 시간별 판정 기록)와 비교: 위기 쪽인가(worse)·나아졌나(better)·비슷한가(same), 무엇이 바뀌었나. 대시보드 '전쟁 위험 차트'와 같은 값.",
            ...st.vsYesterday,
            agoAt: st.vsYesterday.agoAt ? fmtKst(st.vsYesterday.agoAt) : undefined,
            newEvents: st.vsYesterday.newEvents.map((e) => ({ ...e, at: fmtKst(e.at) })),
          },
          preWarFingerprints: {
            note: "다른 전쟁 직전(우크라이나 2022·걸프 1990·한국 1950 등)에 공개적으로 보였던 것 중 지금 켜진 것. 1950년·10·7 처럼 지문 없이 오는 기습도 있다.",
            on: st.fingerprints.on, watched: st.fingerprints.watched,
            items: st.fingerprints.checks.map((c) => `${c.status === "on" ? "● 켜짐" : c.status === "off" ? "○ 꺼짐" : "? 확인 필요"} ${c.label}${c.evidence ? ` — ${c.evidence}` : ""} [${c.precedent}]`),
          },
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "get_indicator_board",
    {
      title: "징후판 (모든 징후의 현재 상태)",
      description:
        "항공·해상·지진·항행경보·정부공식·북한수사·언론템포·SNS·시장·인터넷·GPS·위성열점 징후를 평소(시간대 기준선)와 비교한 상태를 반환한다. " +
        "각 항목에는 '왜 의미 있는가'와 '주의점'이 붙어 있다. 상태가 '상승/이상'인 항목과 자동 탐지된 패턴을 먼저 본다. " +
        "'학습 중'은 기준선 표본이 아직 부족하다는 뜻이다.",
      inputSchema: { only_abnormal: z.boolean().default(false).describe("true면 상승·이상 상태만") },
    },
    async ({ only_abnormal }) => {
      try {
        const readings = await latestReadings();
        const now = Date.now();
        // 토큰 절약: 설명(why/caveats)은 상승·이상 항목에만 붙인다. 나머지는 docs/INDICATORS.md 참고
        const rows = INDICATORS.map((d) => {
          const r = describeReading(readings[d.id], d.id);
          const abnormal = r.stateCode === "elevated" || r.stateCode === "anomalous";
          const { meta, ...slim } = r;
          return abnormal ? { ...r, why: d.why, caveats: d.caveats, direction: d.direction } : { ...slim, direction: d.direction };
        }).filter((r) => !only_abnormal || r.stateCode === "elevated" || r.stateCode === "anomalous");
        const { foldOverlapping } = await import("../core/correlate.js");
        const events = foldOverlapping(await store.getEvents(now - 7 * 86400_000));
        const patterns = detectPatterns(readings, events, now);
        // 지난 24시간의 이상 구간: 지금은 정상이어도 잠깐 떴다 사라진 신호가 여기 남는다 — 분석관이 원인을 확인할 대상
        const { EPISODES_KEY, episodesBy, parseEpisodes } = await import("../core/episodes.js");
        const eps = episodesBy(parseEpisodes(await store.getKv(EPISODES_KEY)), now, 24 * 3600_000);
        const episodes_24h = Object.entries(eps).flatMap(([id, l]) => l.map((e) => ({ id, label: INDICATOR_BY_ID[id]?.label, from: fmtKst(e.from), to: e.to ? fmtKst(e.to) : "이어지는 중", minutes: Math.max(5, Math.round(((e.to ?? now) - e.from) / 60_000)), peak: e.peak, usual: e.baseline, level: e.level === "anomalous" ? "이상" : "주의", detail: e.detail })));
        return out({
          episodes_24h,
          now: fmtKst(now),
          context: { chineseFishingMoratorium: inChineseMoratorium(now), usRokExerciseSeason: inExerciseSeason(now) },
          patterns,
          indicators: rows,
          reading_guide: "state: 정상=기준선 ±2σ 이내, 상승=2~3σ, 이상=3σ 초과 또는 절대 임계값 초과. direction 은 어느 방향이 나쁜 신호인지.",
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "get_indicator_history",
    {
      title: "징후 시계열",
      description: "특정 징후의 최근 관측값 시계열을 반환한다. 이상이 '언제 시작됐는지', 다른 징후와 '동시에' 움직였는지 대조할 때 쓴다.",
      inputSchema: { indicator: z.string().describe("징후 id (예: air.civil_airborne)"), hours: z.number().int().min(1).max(168).default(24) },
    },
    async ({ indicator, hours }) => {
      const d = INDICATOR_BY_ID[indicator];
      if (!d) return out({ ok: false, error: "알 수 없는 징후 id", available: INDICATORS.map((x) => x.id) });
      const pts = await store.getMetricHistory(indicator, Date.now() - hours * 3600_000);
      // 300개 이하로 다운샘플
      const step = Math.max(1, Math.ceil(pts.length / 300));
      return out({ indicator, label: d.label, unit: d.unit, points: pts.filter((_, i) => i % step === 0).map((p) => ({ at: fmtKst(p.at), value: p.value })) });
    },
  );

  server.registerTool(
    "check_military_aircraft",
    {
      title: "군용기·정찰기 현황 (ADS-B 노출분)",
      description:
        "동북아(위도 28~47°, 경도 117~147°) 상공에서 ADS-B 로 보이는 군용기 목록과, 그중 정찰·조기경보·해상초계·급유기(ISR)를 기종 설명과 함께 반환한다. " +
        "RC-135S 코브라볼·WC-135 등 특정 기체 여부는 등록번호(registration)로 판단한다. 보이지 않는 기체가 훨씬 많다는 점을 잊지 말 것.",
      inputSchema: { isr_only: z.boolean().default(false) },
    },
    async ({ isr_only }) => {
      try {
        const { aircraft } = await fetchMilitaryNeAsia();
        const air = aircraft.filter((a) => !a.onGround);
        const isr = describeIsr(air);
        return out({
          milAirborne: air.length,
          isr,
          all: isr_only ? undefined : air.map((a) => ({ type: a.type, callsign: a.callsign || undefined, registration: a.registration, lat: a.lat && +a.lat.toFixed(2), lon: a.lon && +a.lon.toFixed(2), altitudeFt: a.altitudeFt })),
          knownSpecial: { "WC-135 방사능탐지": ["61-2667", "62-3582", "64-14836"], "RC-135S 코브라볼": ["61-2662", "61-2663", "62-4128"] },
          caveat: "공개 ADS-B 기준. 전술기·대부분의 군용기는 보이지 않는다. 연합훈련 철(3월·8월)에는 평소보다 많다.",
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "check_travel_advisories",
    {
      title: "각국 정부 한국 여행경보 원문 (미·영·캐나다·독일·일본)",
      description: "미 국무부 단계·제목, 영국 FCDO 최신 갱신 요약, 캐나다 단계·문구, 독일 경고 플래그, 일본 외무성 위험 레벨과 주한 일본 공관 최근 영사 메일 제목을 반환한다. " +
        "여러 나라가 함께 올리는 경보나 '정세·출국' 문구는 정부가 위험을 행동으로 인정했다는 가장 강한 공개 신호다. 사유가 치안·재난인지 반드시 문구로 확인한다.",
      inputSchema: {},
    },
    async () => {
      const { CA_URL, DE_URL, JP_URL, parseCanada, parseGermany, parseJapan, summarizeJpMails } = await import("../core/collectors/advisories.js");
      const { fetchHead, fetchJson } = await import("../core/util.js");
      const [us, uk, ca, de, jp] = await Promise.allSettled([
        fetchText(US_TRAVEL_RSS, {}, 25000).then(parseUsAdvisory),
        fetchText(UK_TRAVEL_ATOM).then(parseUkAdvice),
        fetchJson<any>(CA_URL, {}, 20000).then(parseCanada),
        fetchJson<any>(DE_URL, {}, 20000).then(parseGermany),
        fetchHead(JP_URL, 96 * 1024, {}, 20000).then(parseJapan),
      ]);
      const err = (r: PromiseRejectedResult) => ({ error: String(r.reason).slice(0, 200) });
      return out({
        us: us.status === "fulfilled" ? us.value && { ...us.value, pubDate: fmtKst(us.value.pubDate) } : err(us),
        uk: uk.status === "fulfilled" ? { ...uk.value, updated: fmtKst(uk.value.updated) } : err(uk),
        canada: ca.status === "fulfilled" ? ca.value : err(ca),
        germany: de.status === "fulfilled" ? de.value && { ...de.value, lastModified: fmtKst(de.value.lastModified) } : err(de),
        japan: jp.status === "fulfilled"
          ? { riskLevel: jp.value.riskLevel, summary7d: summarizeJpMails(jp.value.mails, Date.now()), recentMails: jp.value.mails.slice(0, 10).map((m) => ({ at: fmtKst(m.at), title: m.title })) }
          : err(jp),
        note: "주한미대사관 경보(kr.usembassy.gov)·주한미군 FPCON 은 자동 접근이 차단돼 수집하지 않는다. 필요하면 search_news 로 보도를 찾는다.",
      });
    },
  );

  server.registerTool(
    "check_markets",
    {
      title: "돈의 움직임 — 환율·한국 증시·방산주·예측시장",
      description: "원·달러 변동, 코스피와 일본·대만 증시 비교('한국만' 빠졌나), 방산 3종의 코스피 대비 움직임, 미국 상장 한국 ETF, 예측시장의 한반도 침공·대화 가격을 반환한다. " +
        "뉴스 없는 시간대의 급변은 시장이 먼저 반응했다는 신호일 수 있지만, 세계 증시·국내 정치·업종 뉴스가 더 흔한 이유다.",
      inputSchema: {},
    },
    async () => {
      try {
        const { fetchEquities, equityMetrics } = await import("../core/collectors/markets.js");
        const { collectPolymarket } = await import("../core/collectors/polymarket.js");
        const [fx, eq, pm] = await Promise.allSettled([fetchUsdKrw(), fetchEquities(), collectPolymarket()]);
        return out({
          usdkrw: fx.status === "fulfilled" ? { ...fx.value, changePct: +fx.value.changePct.toFixed(2), at: fmtKst(fx.value.at) } : { error: String(fx.reason).slice(0, 200) },
          equities: eq.status === "fulfilled" ? { moves: eq.value.map((m) => ({ symbol: m.symbol, changePct: +m.changePct.toFixed(2) })), metrics: equityMetrics(eq.value) } : { error: String(eq.reason).slice(0, 200) },
          predictionMarket: pm.status === "fulfilled" ? pm.value.metrics?.[0] ?? { error: pm.value.error } : { error: String(pm.reason).slice(0, 200) },
          caveat: "환율은 금리·달러 요인이 대부분, 증시는 세계 증시·반도체·국내 정치 요인이 더 흔하다. 예측시장 수 % 대 가격은 과대평가 경향. 다른 영역과 함께 볼 것.",
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "check_internet_outages",
    {
      title: "북한 인터넷 장애 (IODA)",
      description: "최근 북한(KP) 국가 단위 인터넷 장애 경보 목록(시각·데이터원·수준)을 반환한다.",
      inputSchema: { hours: z.number().int().min(1).max(168).default(48) },
    },
    async ({ hours }) => {
      try {
        const alerts = await fetchKpOutages(Date.now(), hours);
        return out({ count: alerts.length, alerts: alerts.slice(0, 30).map((a) => ({ ...a, time: fmtKst(a.time) })), caveat: "북한 인터넷은 평소에도 불안정하다." });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "check_social_pulse",
    {
      title: "SNS 목격담 검색 (Bluesky)",
      description: "임의 질의로 Bluesky 최신 게시물을 검색한다. 사이렌·폭발음·전투기 소음 같은 현장 목격담을 찾을 때 쓴다. 표본이 작고 가짜 뉴스가 섞이므로 단독 근거로 쓰지 말 것. (2026-10-30 현재 Cloudflare 서버에서 403 — 실패하면 search_news 로 대체)",
      inputSchema: { query: z.string().min(2).optional().describe("비우면 기본 경보 키워드 묶음"), hours: z.number().int().min(1).max(48).default(3) },
    },
    async ({ query, hours }) => {
      try {
        const qs = query ? [query] : ALARM_QUERIES;
        const results = await Promise.allSettled(qs.map((q) => searchPosts(q, 30)));
        const since = Date.now() - hours * 3600_000;
        const posts = results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])).filter((p) => p.createdAt >= since);
        const uniq = [...new Map(posts.map((p) => [p.uri, p])).values()].sort((a, b) => b.createdAt - a.createdAt);
        return out({ queries: qs, count: uniq.length, posts: uniq.slice(0, 25).map((p) => ({ at: fmtKst(p.createdAt), author: p.author, text: p.text })), failed: results.filter((r) => r.status === "rejected").length });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "check_state_media",
    {
      title: "북한 담화·관영매체 보도 (연합뉴스 북한 섹션)",
      description: "최근 북한 담화·성명·관영매체 보도 제목을 시간순으로 반환하고 적대 수사 핵심어를 표시한다. 도발 전 '명분 쌓기' 단계인지 판단할 때 쓴다.",
      inputSchema: { hours: z.number().int().min(1).max(168).default(48) },
    },
    async ({ hours }) => {
      try {
        const xml = await fetchText(BREAKING_FEEDS[1]);
        const since = Date.now() - hours * 3600_000;
        const items = parseRss(xml).filter((i) => (i.pubDate ?? 0) >= since);
        const re = /담화|성명|대변인|경고|위협|비난|규탄|핵|선제|보복|초토화|전쟁|적대|응징|격멸/;
        return out({
          count: items.length,
          items: items.map((i) => ({ at: fmtKst(i.pubDate), title: i.title, hostileTerms: i.title.match(re) ? [...new Set(i.title.match(new RegExp(re.source, "g")) ?? [])] : [], url: i.link })),
          caveat: "조선중앙통신 원문은 접근 불가. 연합뉴스 북한 섹션 보도 기준.",
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "check_mnd_press",
    {
      title: "국방부 보도자료 목록 (정책브리핑)",
      description: "korea.kr 에 게재된 국방부 보도자료 제목·날짜 목록(최신 20건). 정부 공식 확인·훈련 일정·북한 도발 관련 발표를 찾을 때 쓴다.",
      inputSchema: {},
    },
    async () => {
      try {
        const items = parseMndList(await fetchText(MND_LIST_URL, {}, 25000));
        return out({ count: items.length, items: items.map((i) => ({ date: i.date ? fmtKst(i.date).slice(0, 10) : "-", dept: i.dept, title: i.title, url: i.url })) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "check_thermal_anomalies",
    {
      title: "위성 열 이상 (NASA FIRMS, 북한 영역)",
      description: "최근 24~72시간 북한 영역 위성 열점과 알려진 발사장·시험장 12km 이내 열점을 반환한다. FIRMS_MAP_KEY 가 있어야 동작한다.",
      inputSchema: { days: z.number().int().min(1).max(3).default(1) },
    },
    async ({ days }) => {
      if (!env.FIRMS_MAP_KEY) return out({ ok: false, error: "FIRMS_MAP_KEY 미설정 — https://firms.modaps.eosdis.nasa.gov/api/map_key/ 에서 무료 발급 후 GitHub Secrets 에 등록", sites: NK_SITES });
      try {
        const r = await fetchNkHotspots(env.FIRMS_MAP_KEY, Date.now(), days * 24);
        if (!r) return out({ ok: false, error: "NOAA-20·Suomi NPP 모두 이 기간 자료 없음 (NASA 처리 지연) — 0건이 아니라 측정 불가", sites: NK_SITES });
        const nk = r.hot.filter((h) => h.inNk);
        const near = nk.filter((h) => h.nearSite);
        return out({ satellite: r.source, northKorea: nk.length, boxTotalInclChinaSouthKorea: r.hot.length, nearSites: near.map((h) => ({ site: h.nearSite!.name, km: h.nearSite!.km, at: fmtKst(h.acqTime), frp: h.frp, night: h.daynight === "N", confidence: h.confidence })), caveat: "북한 경계 안만 센 값. 농업 소각·산불이 대부분. 야간(night) 고출력(frp) 열점이 더 의미 있다." });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "check_chinese_fishing_fleet",
    {
      title: "서해 중국 선박 일별 추이 (위성 AIS, 약 5일 지연)",
      description:
        "Global Fishing Watch 위성 AIS 로 서해 한가운데(양국 항구 제외)의 국적별 선박 체류시간을 하루 단위로 반환한다(최근 최대 30일). " +
        "'중국 어선이 사라졌는가'를 볼 때 쓴다. chinaSpecificPct(직전 2주 대비와 다른 배 대비 중 작은 감소폭)가 크게 음수일 때만 주목한다. " +
        "모든 배가 같이 줄면 태풍·풍랑·위성 처리 지연, 다른 배만 늘어도 상대 감소처럼 보인다. 실시간이 아니다.",
      inputSchema: { days: z.number().int().min(10).max(30).default(21) },
    },
    async ({ days }) => {
      if (!env.GFW_API_TOKEN) return out({ ok: false, error: "GFW_API_TOKEN 미설정 — https://globalfishingwatch.org/our-apis/tokens 에서 무료 발급 후 GitHub Secrets 에 등록" });
      try {
        const rows = await fetchGfwPresence(env.GFW_API_TOKEN, Date.now(), days);
        const s = summarizeGfw(rows);
        return out({
          region: { polygon: YELLOW_SEA_OFFSHORE, note: "서해 한가운데, 중국·한국 항구 제외" },
          unit: "선박·시간(그날 해역에 머문 선박들의 시간 합)",
          summary: s && { recentDates: s.recentDates, chinaSpecificPct: +s.chinaSpecificPct.toFixed(1), cnChangePct: +s.changePct.toFixed(1), otherChangePct: s.otherChangePct === undefined ? undefined : +s.otherChangePct.toFixed(1), relativeChangePct: s.relativeChangePct === undefined ? undefined : +s.relativeChangePct.toFixed(1), recentCnHoursPerDay: Math.round(s.recentCnHours), priorCnHoursPerDay: Math.round(s.priorCnHours), recentShareCnPct: Math.round(s.recentShareCn * 100), priorShareCnPct: Math.round(s.priorShareCn * 100), latestDataDate: s.latestDate, droppedIncomplete: s.droppedIncomplete },
          daily: s?.days.map((d) => ({ date: d.date, CHN: Math.round(d.CHN), KOR: Math.round(d.KOR), PRK: Math.round(d.PRK), other: Math.round(d.other), cnVessels: d.cnVessels })),
          chineseMoratorium: inChineseMoratorium(Date.now()),
          caveat: "국적은 AIS 식별번호(MMSI) 앞자리로 정해진다 — 식별번호를 규정대로 쓰지 않는 중국 어선은 기타·불명으로 잡혀 중국 수치가 실제보다 작을 수 있다. 추세만 본다.",
          attribution: "Powered by Global Fishing Watch (globalfishingwatch.org)",
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "check_sea_weather",
    {
      title: "바다 날씨 사후 확인 (날짜별 최대 파고·풍속)",
      description:
        "선박이 줄었거나 해상 활동이 이상할 때 '풍랑 같은 평범한 이유로 설명되는가'를 날짜별로 확인한다. Open-Meteo 해양·기상 모델(키 불필요)의 하루 최대 파고(m)와 최대 풍속(m/s), " +
        "기상청 풍랑주의보 기준(파고 3m·풍속 14m/s 이상)에 맞춘 판정을 돌려준다. 같은 날 선박 감소가 '풍랑주의보급'이면 날씨로 설명됨, '잔잔'인데 줄었으면 날씨로 설명 안 됨. " +
        "공식 특보 이력이 필요하면 웹 검색('기상청 풍랑주의보 <날짜> 서해')으로 확인한다.",
      inputSchema: {
        area: z.enum(Object.keys(SEA_POINTS) as [keyof typeof SEA_POINTS, ...(keyof typeof SEA_POINTS)[]]).default("yellow_sea"),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("시작일 YYYY-MM-DD (기본: 21일 전)"),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("종료일 YYYY-MM-DD (기본: 오늘)"),
      },
    },
    async ({ area, from, to }) => {
      const kst = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
      const end = to ?? kst(Date.now());
      const start = from ?? kst(Date.parse(`${end}T00:00:00Z`) - 21 * 86400_000);
      try {
        const pts = await fetchSeaWeather(area, start, end);
        const rough = pts.flatMap((p) => p.days.filter((d) => d.verdict === "풍랑주의보급").map((d) => `${d.date} ${p.name} 파고 ${d.waveMaxM ?? "?"}m·풍속 ${d.windMaxMs ?? "?"}m/s`));
        return out({
          area,
          period: `${start} ~ ${end}`,
          roughDays: rough,
          points: pts,
          howToUse: "선박·어선 감소 날짜와 맞춰 본다: 같은 날 '풍랑주의보급'이면 날씨로 설명됨(✅), 앞뒤 며칠이 '잔잔'인데 줄었으면 날씨로는 설명 안 됨(❌ — 중국 당국 조치·AIS 정책·위성 처리 지연을 다음으로 확인). 모델 값이라 실제 관측과 다를 수 있다.",
          source: "Open-Meteo Marine/Forecast API (open-meteo.com, CC BY 4.0)",
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "check_yellow_sea_vessels",
    {
      title: "한반도 해역 선박 표본 (aisstream, 참고용)",
      description: "aisstream.io 로 한반도 전 해역 AIS 를 25초간 표본 수집한다. 공개 수신소가 한국 연안 일부뿐이라 수 척 수준이며 중국 선박은 거의 안 잡힌다 — 중국 어선은 check_chinese_fishing_fleet 를 쓸 것.",
      inputSchema: {},
    },
    async () => {
      if (!env.AISSTREAM_API_KEY) return out({ ok: false, error: "AISSTREAM_API_KEY 미설정" });
      try {
        const sample = await sampleAis(env.AISSTREAM_API_KEY, KOREA_WATERS_BOX);
        return out({ metrics: vesselMetrics(sample), diag: sample.diag, caveat: "공개 수신소 범위가 좁아 참고용" });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "check_airspace_detail",
    {
      title: "특정 영역 항공기 상세",
      description: "지정 영역의 공중 항공기 목록(기종·콜사인·고도)을 반환한다. 민항기 급감이 진짜인지(수신기 장애·기상)와 군용기 비중을 확인할 때 쓴다. region: korea, seoul_metro, dmz, yellow_sea_nll, east_sea, north_korea",
      inputSchema: { region: z.enum(["korea", "seoul_metro", "dmz", "yellow_sea_nll", "east_sea", "north_korea"]).default("korea") },
    },
    async ({ region }) => {
      try {
        const { now, aircraft } = await fetchAircraft(AIR_REGIONS[region]);
        const air = aircraft.filter((a) => !a.onGround);
        return out({ region, dataTime: fmtKst(now), airborne: air.length, military: air.filter((a) => a.military).length, aircraft: air.slice(0, 80).map((a) => ({ type: a.type, callsign: a.callsign || undefined, registration: a.registration, altitudeFt: a.altitudeFt, military: a.military || undefined, squawk: a.squawk })) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "record_assessment",
    {
      title: "구조화된 분석 기록 (대시보드 '클로드 분석')",
      description:
        "경쟁가설분석(ACH) 형식으로 판단을 기록한다. 대시보드에 그대로 표시되므로 사실과 해석을 구분하고, 각 가설에 찬성·반대 근거와 다음 확인 사항을 적는다. " +
        "overall_level: 1 평시, 2 주의, 3 경계, 4 심각, 5 위급. 단일 징후로 3 이상을 주지 말 것. " +
        "war_phase·p_clash_30d·p_war_30d 는 get_war_risk 의 자동 판정을 출발점으로 한 분석관 자신의 판단이며, 다르게 본다면 war_reasoning 에 이유를 쓴다.",
      inputSchema: {
        overall_level: z.number().int().min(1).max(5),
        overall: z.string().max(300).describe("한 줄 종합 판단"),
        hypotheses: z.array(z.object({
          hypothesis: z.string().max(200),
          likelihood: z.enum(["low", "medium", "high"]),
          evidence_for: z.array(z.string().max(200)).max(6),
          evidence_against: z.array(z.string().max(200)).max(6),
          next_checks: z.array(z.string().max(200)).max(4),
        })).max(5),
        anomalies: z.array(z.string().max(200)).max(8).describe("이번에 새로 눈에 띈 이상·조합"),
        gaps: z.array(z.string().max(200)).max(6).describe("감시 공백·측정 불가 소스"),
        war_phase: z.number().int().min(1).max(5).optional().describe("전쟁 위험 국면 1 평온 · 2 긴장 · 3 위기 · 4 임박 · 5 교전"),
        p_clash_30d: z.number().min(0).max(100).optional().describe("앞으로 30일 국지 충돌(교전·영토 직접 공격) 확률 %"),
        p_war_30d: z.number().min(0).max(100).optional().describe("앞으로 30일 전면전 확률 %"),
        war_reasoning: z.string().max(400).optional().describe("확률 판단의 핵심 근거 — 자동 모델과 다르면 왜 다른지. 일반인이 이해하는 말로"),
        tripwires: z.array(z.string().max(150)).max(4).optional().describe("이 판단을 바꿀 신호 (올리는 것·내리는 것)"),
      },
    },
    async (a) => {
      const text = [
        `[종합] ${a.overall_level}단계 — ${a.overall}`,
        a.war_phase ? `[전쟁 위험] ${a.war_phase}단계 · 30일 국지 충돌 ${a.p_clash_30d ?? "?"}% · 전면전 ${a.p_war_30d ?? "?"}%${a.war_reasoning ? ` — ${a.war_reasoning}` : ""}` : "",
        a.tripwires?.length ? `[지켜볼 신호] ${a.tripwires.join(" / ")}` : "",
        ...a.hypotheses.map((h) => `[가설·${h.likelihood}] ${h.hypothesis}\n  찬성: ${h.evidence_for.join(" / ") || "-"}\n  반대: ${h.evidence_against.join(" / ") || "-"}\n  확인: ${h.next_checks.join(" / ") || "-"}`),
        a.anomalies.length ? `[이상] ${a.anomalies.join(" / ")}` : "",
        a.gaps.length ? `[감시 공백] ${a.gaps.join(" / ")}` : "",
      ].filter(Boolean).join("\n");
      await store.addNote({ at: Date.now(), author: "claude-agent", text, kind: "assessment", data: a });
      // 정기 분석 실행 1회 — 판단을 남길 때 서버가 센다(지침을 잊어도 0회가 되지 않게). 토큰은 record_usage 가 채운다
      await addUsage(store, "scheduled", {}, Date.now(), undefined, true).catch(() => undefined);
      return out({ ok: true });
    },
  );
}
