// 전쟁 근접도 (규칙 3.0) — 한반도의 지금 상태를 전조 가설 33개에 대어 보고(precursors.ts), 단계·확률·근접도를 정한다.
//  ① 자동: 이미 모으는 징후(징후판)와 보도(경보 단어·철수 보도)에서 켜짐/꺼짐을 읽는다.
//  ② 분석관: 자동으로 못 보는 것(협상 결렬·병참 이동·명분 만들기 등)은 AI 분석관이 하루 두 번 확인해 짧은 부호로 남긴다.
//  ③ 쌓기: 하루 한 줄(가설 33글자 + 숫자 넷)만 남긴다 — 그 기록으로 '한반도 평소 빈도'를 고쳐 가므로 쌓일수록 정확해지고,
//     어제·지난주·과거 위기와 같은 눈금으로 견줄 수 있다. 근거: docs/INDICATORS.md 0.22, docs/PRECURSORS.md
import type { BoardRow } from "./state.js";
import type { EventBrief } from "./brief.js";
import { kstDay } from "./store.js";
import { PRECURSOR_DATA } from "./precursor_data.js";
import { MODEL, evaluate, type Obs, type Proximity, type SignalNow, type SourceLink } from "./precursors.js";
import { PCT_AT, BASE_SEED, RUBRIC, TOTAL_ITEMS, PCT_BASE, clashOf, scoreRubric, type RubricScore } from "./rubric.js";
import { worldEvent } from "./classify.js";
import { powerClash } from "./relevance.js";
import { BANDS, PHASE_LABEL, eventFloors, fmtRiskPct, type Band, type Phase, type WarRisk } from "./warrisk.js";

export const PROX_HIST_KEY = "prox:hist";
export const PROX_CHECKS_KEY = "prox:checks";
/** 분석관 확인이 유효한 시간 — 하루 두 번(8시·20시) 도니 한 번 빠져도 이어지게 */
export const CHECK_TTL = 36 * 3600_000;
export const HIST_DAYS = 400;

/** 분석관이 남기는 확인: 가설 id → 1(켜짐)·0.5(약함·미확인)·0(없음) 과 근거 한 줄 */
export interface AnalystChecks {
  at: number;
  items: Record<string, { v: 0 | 0.5 | 1; ev?: string; src?: SourceLink[] }>;
}

/** 하루 한 줄. s = 가설 순서대로 2(켜짐)·1(약함)·0(꺼짐)·?(못 봄) */
/** k = 그날 평소 범위를 가장 많이 벗어났던 신호 수 (normal.ts, 11/13~) */
export interface ProxDay { d: string; s: string; i: number; c: number; w: number; ph: number; k?: number }
export interface ProxHist {
  v: 1;
  days: ProxDay[];
  /** 한반도 평소 빈도의 재료: 가설 id → [켜진 날, 본 날] (3단계 이상이던 날은 '평소'가 아니라 세지 않는다) */
  base: Record<string, [number, number]>;
  /** base 에 반영한 마지막 날 */
  baseUpTo?: string;
}
export const emptyHist = (): ProxHist => ({ v: 1, days: [], base: {} });

const HYP_IDS = PRECURSOR_DATA.table.hyps.map((h) => h.id);
/** 채점표의 모든 항목 (바탕 6 + 신호) */
export const ALL_IDS = RUBRIC.flatMap((l) => l.groups.flatMap((g) => g.items.map((i) => i.id)));
/** 바탕 항목의 분석관 확인이 유효한 시간 */
export const BASE_TTL = 45 * 86400_000;
/** 세계 정세 중 '사건'에 가까운 항목은 금방 낡는다 — 확인은 7일만 유효 */
/** 제목으로 자동으로 켠 세계 사건이 화면에 남는 날 수 */
export const WORLD_AUTO_DAYS = 3;
export const WORLD_EVENT_IDS = ["w_infra", "w_new_war", "w_power_clash"];
export const WORLD_EVENT_TTL = 7 * 86400_000;
const DAY = 86400_000;

/** 발사장 인근 열점을 '발사 준비 정황'으로 세는 기준: 시설에서 이 거리 안 · 이 세기 이상 */
export const HOTSPOT = { km: 5, frp: 5 };

/** 자동으로 볼 수 있는 가설 — 나머지는 분석관만 확인할 수 있다 */
export const AUTO_IDS = new Set([
  "g_evac_order", "g_leave_now", "g_staff_restrict", "g_intel_warning", "m_buildup", "m_mobilization", "m_strategic_assets", "m_civil_defense", "m_airspace",
  "m_gps_ew", "m_cyber", "m_border_fire", "m_alert_level", "f_fx", "f_equity", "f_safe_haven", "f_prediction", "f_capital_flight", "i_news_surge", "i_public_anxiety", "t_trigger", "t_provocation", "t_major_test", "a_fleet", "a_launch_prep", "a_nk_dark", "w_alarm", "w_infra", "w_new_war", "w_power_clash", "w_markets", "m_leadership",
]);

/** 징후판·보도에서 자동으로 읽은 한반도 상태 */
export function autoStatus(board: BoardRow[], briefs: EventBrief[], now: number): Record<string, SignalNow> {
  const by = Object.fromEntries(board.map((b) => [b.id, b])) as Record<string, BoardRow | undefined>;
  const ok = (id: string) => !!by[id]?.reading && by[id]!.stateLabel !== "측정 불가" && !by[id]!.failing;
  const lvl = (id: string) => (!ok(id) ? -1 : by[id]!.reading!.state === "anomalous" ? 2 : by[id]!.reading!.state === "elevated" ? 1 : 0);
  const recent = briefs.filter((b) => now - b.at < 7 * DAY && now - b.at >= -3600_000);
  const wire = (...ids: string[]) => recent.find((b) => b.posture?.some((p) => ids.includes(p.id)));
  const out: Record<string, SignalNow> = {};
  const set = (id: string, s: Obs, w = 1, ev?: string) => { out[id] = { s, ...(s === "on" && w < 1 ? { w } : {}), ...(ev ? { ev: ev.slice(0, 90) } : {}), by: "auto" }; };
  /** 지표 여러 개 중 가장 높은 수준으로: 이상 → 켜짐, 상승 → 약함, 모두 평소 → 꺼짐, 하나도 못 재면 못 봄 */
  const fromIndicators = (id: string, inds: string[], headline?: EventBrief) => {
    const ls = inds.map((x) => ({ x, l: lvl(x) })).filter((r) => r.l >= 0);
    const top = ls.reduce((m, r) => (r.l > m.l ? r : m), { x: "", l: -1 });
    if (headline) return set(id, "on", headline.unconfirmed ? 0.5 : 1, headline.headline);
    if (top.l === 2) return set(id, "on", 1, `${by[top.x]!.label} 이상`);
    if (top.l === 1) return set(id, "on", 0.5, `${by[top.x]!.label} 상승`);
    set(id, ls.length ? "off" : "unk");
  };
  // ── 정부·외교 ──
  const evac = recent.filter((b) => b.evacuation);
  if (lvl("official.us_departure_kr") === 2 || evac.some((b) => b.evacuation === "confirmed")) set("g_evac_order", "on", 1, evac[0]?.headline ?? "미 국무부 주한 대사관 철수·출국 권고");
  else if (evac.some((b) => b.evacuation === "official")) set("g_evac_order", "on", 0.5, evac[0].headline);
  else set("g_evac_order", ok("official.us_departure_kr") ? "off" : "unk");
  const adv = ["official.us_travel_level_kr", "official.ca_level_kr", "official.jp_risk_level_kr", "official.de_warning_kr"];
  const advHot = adv.filter((x) => lvl(x) === 2), advUp = adv.filter((x) => lvl(x) >= 1);
  if (advHot.length) set("g_leave_now", "on", 1, `${by[advHot[0]]!.label} 최고 수준`);
  else if (advUp.length >= 2) set("g_leave_now", "on", 0.5, `여행경보 상향 ${advUp.length}개국`);
  else set("g_leave_now", adv.some(ok) ? "off" : "unk");
  fromIndicators("g_staff_restrict", ["official.jp_embassy_alert"]);
  fromIndicators("g_intel_warning", [], wire("us_intel_warning"));
  if (!out.g_intel_warning || out.g_intel_warning.s === "unk") set("g_intel_warning", "off");
  // ── 군사 ──
  // 언론 한 곳의 미확인 보도로 걸린 경보 단어는 절반만 (12/14: '하남시 변환소…중단' 기사 한 건이 '항공사 운항 중단'으로 읽혀 위기 단계가 됐다) — 무거운 신호 바닥은 확인된 것만 올린다
  const wired = (id: string, ...ids: string[]) => { const b = wire(...ids); set(id, b ? "on" : "off", b?.unconfirmed ? 0.5 : 1, b?.headline); };
  wired("m_buildup", "nk_forward_deploy");
  wired("m_mobilization", "kr_mobilization");
  // 사이버: 공식 경보 단계가 '경계'면 약하게, '심각'이면 온전히. 경보 격상 기사(경보 단어)가 있으면 그것으로도 켠다 (11/18)
  fromIndicators("m_cyber", ["official.cyber_alert_level"], wire("cyber_alert"));
  if (out.m_cyber.s === "unk") set("m_cyber", "off");
  wired("m_alert_level", "defcon_up", "watchcon_up", "defense_situation_a", "defense_situation", "nk_war_posture");
  // 전략자산 집결 (11/12 사용자: 군용기 4대 떴다고 켜지는 게 맞나 — 아니다): 이 징조는 과거 전쟁에서 항모·폭격기·급유기 편대의 '집결'을 센 것이다.
  // ADS-B 에 보이는 군용기 수(수송기·연락기 포함)가 평소보다 많은 것은 근거가 못 된다 — 징후판에는 그대로 보이고 판정에는 넣지 않는다.
  // 자동으로는 정찰·급유기가 한꺼번에 5대 이상('이상' 수준)일 때만 약한 신호로 켜고, 항모 입항·폭격기 전개 같은 실제 집결은 분석관이 보도로 확인한다.
  if (lvl("air.isr_airborne") === 2) set("m_strategic_assets", "on", 0.5, `정찰·급유기 ${by["air.isr_airborne"]!.reading!.value}대 동시 비행`);
  else set("m_strategic_assets", ok("air.isr_airborne") ? "off" : "unk");
  fromIndicators("m_civil_defense", ["official.civil_defense_alerts_6h"], wire("nk_border_evacuation"));
  fromIndicators("m_airspace", ["air.civil_airborne", "air.easa_czib_korea"], wire("airlines_suspend", "war_insurance"));
  // 온전히 켜는 것은 항공사 운항 중단·전쟁 보험 중단 보도나 항공당국의 고시에 한국이 들어갔을 때뿐 — 민항기 수 감소나 북한 고시만으로는 약하게
  if (out.m_airspace.s === "on" && !wire("airlines_suspend", "war_insurance") && lvl("air.easa_czib_korea") < 2) out.m_airspace.w = 0.5;
  fromIndicators("m_gps_ew", ["gnss.bad_ratio_korea", "gnss.bad_ratio_westsea", "gnss.bad_ratio_north"]);
  fromIndicators("m_border_fire", ["border.incidents_72h", "official.mnd_provocation_24h"]);
  // ── 돈 ──
  fromIndicators("f_fx", ["market.usdkrw_change_pct"]);
  fromIndicators("f_equity", ["market.kr_equity_rel_pct"]);
  // 방산주가 같이 빠진 '한국만 하락'은 업종·세계 증시 요인일 가능성이 커서 약하게만 (warrisk.ts 와 같은 이유)
  if (out.f_equity.s === "on" && lvl("market.defense_rel_pct") <= 0 && lvl("market.pm_war_prob") <= 0) out.f_equity.w = 0.5;
  fromIndicators("f_safe_haven", ["market.defense_rel_pct"]);
  fromIndicators("f_prediction", ["market.pm_war_prob"]);
  const fn = lvl("elite.foreign_net_kospi"), bj = lvl("elite.kr_bizjets"), firms = wire("firms_evacuate");
  if (firms) set("f_capital_flight", "on", 1, firms.headline);
  else if (fn >= 1 && bj >= 1) set("f_capital_flight", "on", 1, "외국인 대량 매도와 기업 제트기 출국이 함께");
  else if (fn === 2 || bj === 2) set("f_capital_flight", "on", 0.5, fn === 2 ? "외국인 대량 매도" : "기업 제트기 출국 급증");
  else set("f_capital_flight", fn >= 0 || bj >= 0 ? "off" : "unk");
  // ── 말·여론 ──
  fromIndicators("i_news_surge", ["media.war_talk_24h", "psych.wiki_korea_attention"]);
  fromIndicators("i_public_anxiety", ["psych.naver_war_search"]);
  // ── 계기 ──
  const trigger = briefs.find((b) => now - b.at < 14 * DAY && !b.evacuation && !b.posture && b.danger.level >= 5);
  set("t_trigger", trigger ? "on" : "off", 1, trigger?.headline);
  // 채점표의 사건 항목: 최근 7일 도발 · 최근 30일 핵실험/ICBM급 (우리가 가진 사건 기록 안에서)
  // 실제 발사·포격만 센다 (인터넷 장애 같은 위험도 높은 다른 사건이 '도발'로 적히던 문제 — 11/12)
  const prov = eventFloors(briefs, now).prov7.filter((b) => b.isProvocation && b.danger.level >= 2); // 위험도 '관심'(1)은 발사·포격이 아니다 — 북한 인터넷 장애 경보가 여기 걸렸다
  set("t_provocation", prov.length ? "on" : "off", 1, prov.length ? `최근 7일 도발 ${prov.length}건 — ${[...prov].sort((a, b) => b.at - a.at)[0].headline}` : undefined);
  const big = briefs.find((b) => now - b.at < 30 * DAY && !b.evacuation && !b.posture && /ICBM|대륙간탄도|핵실험|nuclear test/i.test(`${b.headline} ${b.weapon ?? ""}`));
  set("t_major_test", big ? "on" : "off", 1, big?.headline);
  // 실제 행동 측정값 중 가설 33개에 없던 것
  fromIndicators("a_fleet", ["sea.gfw_cn_change_pct"]);
  fromIndicators("a_launch_prep", ["navwarn.launch_notice_active"]);
  // 발사장 인근 열점은 시설 가까이(5km 안)의 뚜렷한 불(5MW 이상)만 센다 (11/12 사용자): 원산 갈마에서 11km 떨어진 0.25MW 열점 하나로 숫자가 15% → 17% 가 됐다 —
  // 12km 반경에는 농경지·마을이 들어 있고, 0.25MW 는 작은 소각 수준이다. 약하거나 먼 열점은 징후판에는 그대로 보이지만 '조용한 움직임'으로 세지 않는다.
  const hot = (((by["thermal.launch_site_hotspots"]?.reading?.meta as { points?: { site: string; km: number; frp: number }[] } | undefined)?.points) ?? []).filter((x) => x.km <= HOTSPOT.km && x.frp >= HOTSPOT.frp);
  if (ok("thermal.launch_site_hotspots") && hot.length && out.a_launch_prep.s !== "on") set("a_launch_prep", "on", 0.5, `${hot[0].site} ${hot[0].km}km 안 열점 ${hot[0].frp}MW`);
  else if (out.a_launch_prep.s === "unk" && ok("thermal.launch_site_hotspots")) set("a_launch_prep", "off");
  fromIndicators("a_nk_dark", ["internet.kp_outage_alerts_24h", "nk.pyongyang_lights_pct"]);
  // 세계 금융의 전쟁 공포·지도부 공백을 숫자로 (11/18) — 전에는 분석관이 뉴스로만 확인해 며칠씩 '미확인'이었다
  fromIndicators("w_markets", ["market.world_fear"]);
  fromIndicators("m_leadership", ["nk.kim_absence_days"]);
  // 세계 매체의 무력·마비 속보가 평소보다 몰림 (11/18 사용자: "미국 뉴스를 받되 너무 크게 올리지 않게 — 불안한 배경 정도로" → 같은 날: "미국이 난리가 나서 속보가 마구 터지면 그때는 신호가 가야 한다")
  // 평소보다 많으면 절반(0.5), 평소를 크게 벗어나면 온전히(1). 그래도 배경 한 항목이다
  fromIndicators("w_alarm", ["media.world_alarm_24h"]);
  // 세계 정세 사건 (11/14): 제목으로 잡은 것은 약한 신호(절반) — 원인·규모는 분석관이 확인해 올리거나 내린다
  const worldOf = (kind: "infra" | "war", days: number) => briefs.find((b) => now - b.at < days * DAY && now - b.at >= -3600_000 && worldEvent(b.headline) === kind);
  // 세계 사건은 '아직 이어지는가'로 유지한다 (11/17 사용자: "기계적으로 다음 날 내리는 게 아니다 — 문제가 지속 중이면 유지하고, 그때 하루뿐이었으면 내린다").
  // ① 관련 보도가 계속 나오면 그때마다 창이 뒤로 밀려 유지된다 ② 분석관이 하루 두 번 '이어지는 중'(1·0.5)이라고 적으면 유지된다 ③ 끝났다(0)고 적으면 내린다 —
  // 그 뒤 새 보도가 오면 다시 켠다 ④ 보도도 분석관 확인도 사흘 동안 없으면 끝난 것으로 본다
  const wi = worldOf("infra", WORLD_AUTO_DAYS), ww = worldOf("war", WORLD_AUTO_DAYS);
  set("w_infra", wi ? "on" : "off", 0.5, wi?.headline);
  set("w_new_war", ww ? "on" : "off", 0.5, ww?.headline);
  if (wi) out.w_infra.evAt = wi.at;
  if (ww) out.w_new_war.evAt = ww.at;
  // 강대국 직접 충돌 (11/21): 러시아 미사일이 나토 회원국 폴란드에 떨어졌는데 분석관이 이 칸을 비워 둬 0으로 셌다. 제목으로 잡히면 절반 켜 두고,
  // 고의인지·실수인지는 분석관이 확인해 1 또는 0 으로 바꾼다 (다른 세계 사건과 같은 길 — 보도가 이어지면 유지, 사흘 조용하면 내린다)
  const pc = briefs.find((b) => now - b.at < WORLD_AUTO_DAYS * DAY && now - b.at >= -3600_000 && powerClash(b.headline));
  set("w_power_clash", pc ? "on" : "off", 0.5, pc?.headline);
  if (pc) out.w_power_clash.evAt = pc.at;
  return out;
}

/** 자동 + 분석관. 분석관의 '켜짐'은 그대로, 자동이 켠 것을 분석관이 '없음'이라 하면 약함으로만 낮춘다(사실 자료를 말로 끄지 않게) */
export function koreaStatus(board: BoardRow[], briefs: EventBrief[], now: number, checks?: AnalystChecks): Record<string, SignalNow> {
  const st = autoStatus(board, briefs, now);
  const age = checks ? now - checks.at : Infinity;
  for (const id of ALL_IDS) {
    const isBase = id.startsWith("s_") || id.startsWith("w_");
    // 분석관 확인: 날마다 변하는 신호는 36시간, 천천히 변하는 바탕 항목은 45일 유효. 바탕은 확인이 없으면 코드에 적어 둔 값(BASE_SEED)
    const c = checks && age < (WORLD_EVENT_IDS.includes(id) ? WORLD_EVENT_TTL : isBase ? BASE_TTL : CHECK_TTL) ? checks.items[id] : undefined, a = st[id];
    if (!c) {
      const seed = isBase ? BASE_SEED.items[id] : undefined;
      if (seed) st[id] = { s: seed.v ? "on" : "off", ...(seed.v === 0.5 ? { w: 0.5 } : {}), ev: seed.ev.slice(0, 120), by: "analyst", ...(seed.src ? { src: seed.src.map(([t, u]) => ({ t, u })) } : {}) };
      else if (!a) st[id] = { s: "unk" };
      continue;
    }
    const ev = c.ev?.slice(0, 90);
    if (c.v > 0) {
      if (a?.s === "on" && (a.w ?? 1) >= c.v) continue;
      st[id] = { s: "on", ...(c.v < 1 ? { w: c.v } : {}), ev: ev ?? a?.ev, by: "analyst", ...(c.src ? { src: c.src } : {}) };
    } else if (a?.s === "on" && WORLD_EVENT_IDS.includes(id) && (a.evAt ?? 0) > checks!.at) continue; // 분석관이 '끝났다'고 적은 뒤에 새 보도가 왔다 — 다시 켜 두고 다음 분석 때 확인한다
    else if (a?.s === "on" && WORLD_EVENT_IDS.includes(id)) st[id] = { s: "off", by: "analyst", ev: `${a.ev ?? ""} — 분석관: ${ev ?? "사고·일시 장애로 확인"}`.slice(0, 120) }; // 세계 사건은 제목만으로 켜지므로 분석관이 아니라고 하면 내린다
    else if (a?.s === "on") st[id] = { ...a, w: 0.5, ev: `${a.ev ?? ""}${ev ? ` — 분석관: ${ev}` : ""}`.slice(0, 120) };
    else st[id] = { s: "off", by: "analyst", ...(ev ? { ev } : {}) };
  }
  // 대화 채널이 아예 없으면 '협상 결렬'은 일어날 수 없다 — 꺼짐으로 둔다 (코드북: 협상 자체가 없었으면 '없음')
  if (st.g_talks_collapse?.s === "unk" && st.s_talks?.s === "on" && (st.s_talks.w ?? 1) >= 1) st.g_talks_collapse = { s: "off", by: "auto", ev: "진행 중인 협상이 없음" };
  return st;
}

export interface ProximityView extends Proximity {
  /** 어제·7일 전·30일 전과의 차이 (근접도 점수) */
  vs: { d1?: number; d7?: number; d30?: number; days: number };
  /** 주식 차트처럼: 하루 한 점 (오래된 → 최근) */
  series: { d: string; i: number; c: number }[];
  /** 과거 사례를 같은 눈금에 놓은 기준점 */
  anchors: { name: string; when: string; index: number; cls: string; signs: number; moves: number; context: number }[];
  /** 쌓인 기록으로 평소 빈도를 고친 날 수 */
  learnedDays: number;
  /** 분석관 확인 시각 (없거나 오래됐으면 undefined) */
  checkedAt?: number;
  /** 분석관만 볼 수 있는데 아직 확인이 없는 가설 수 */
  waiting: number;
  /** 채점표 결과 — 화면의 점수·층·항목은 모두 여기서 나온다 */
  /** 최근 2주 사이 새로 켜진 징조·조용한 움직임 (11/18) — 전쟁 직전은 '많이 켜진 상태'보다 '꺼져 있던 것이 며칠 사이 연달아 켜지는 것'이다 */
  fresh?: Fresh;
  rubric: RubricScore;
  /** 과거 기록: 징조 수 구간별 사례 수와 그중 전쟁으로 간 수 */
  record: typeof PRECURSOR_DATA.record;
  score: typeof PRECURSOR_DATA.score;
  cases: typeof PRECURSOR_DATA.table.cases;
  text: string;
}

/** 하나만으로 단계의 바닥을 올리는 무거운 신호 — 확인된 것(온전히 켜진 것)만. 3 = 최소 위기, 4 = 최소 임박.
 *  군 경계태세 격상(워치콘·데프콘·북한의 전시 태세 보도)은 넣지 않았다 — 워치콘 격상 기사 한 건으로 위기가 되면 과하다(징조 9개에도 못 든 참고 신호다) */
export const HEAVY: { id: string; phase: 3 | 4; what: string }[] = [
  { id: "m_mobilization", phase: 4, what: "한국의 동원령·전시 선포가 확인됐어요" },
  { id: "g_evac_order", phase: 3, what: "동맹국 대사관의 철수·출국 명령이 확인됐어요" },
  { id: "g_leave_now", phase: 3, what: "주요국이 자국민에게 한국을 즉시 떠나라고 권고했어요" },
  { id: "m_airspace", phase: 3, what: "외국 항공사의 한국 노선 운항 중단·전쟁 보험 중단이 확인됐어요" },
];
export function heavyOf(status: Record<string, SignalNow>): { phase: 3 | 4; what: string } | undefined {
  return HEAVY.filter((h) => status[h.id]?.s === "on" && (status[h.id].w ?? 1) >= 1).sort((a, b) => b.phase - a.phase)[0];
}
export const FRESH_DAYS = 14;
/** 2주 사이 새로 켜진 징조·움직임이 이만큼이면 최소 위기(3단계) — 판단값 (알림은 3개부터: phasealert.ts FRESH_AT) */
export const FRESH_CRISIS = 5;
export interface Fresh { days: number; n: number; items: { id: string; ko: string; since: string }[]; /** 견줄 기록이 며칠 치 있나 (적으면 '새로'를 말하기 이르다) */ known: number }
/**
 * 지금 켜져 있는 징조·조용한 움직임 가운데, 2주 전에는 꺼져 있던 것. 하루 한 줄 기록(가설 33개의 그날 상태)에서 센다.
 * 기록이 없는 항목(어선·발사 준비·북한이 어두워짐)과 2주 치 기록에 '못 봄'뿐인 항목은 세지 않는다 — 새로 켜진 것인지 알 수 없다.
 */
export function freshOf(r: RubricScore, days: ProxDay[], now: number): Fresh {
  const from = dayAgo(now, FRESH_DAYS), today = kstDay(now);
  const win = days.filter((x) => x.d >= from && x.d < today).sort((a, b) => a.d.localeCompare(b.d));
  const items: Fresh["items"] = [];
  for (const l of r.layers) {
    if (l.id !== "signs" && l.id !== "moves") continue;
    for (const g of l.groups) for (const it of g.items) {
      if (it.got <= 0) continue;
      const k = HYP_IDS.indexOf(it.id);
      if (k < 0) continue;
      const seq = win.map((x) => ({ d: x.d, c: x.s[k] ?? "?" })).filter((x) => x.c !== "?");
      // 창의 처음에 꺼져 있었어야 '새로 켜진 것'이다. 켜진 날은 꺼짐이 마지막으로 보인 다음 날
      if (!seq.length || seq[0].c !== "0") continue;
      const lastOff = [...seq].reverse().find((x) => x.c === "0")!.d;
      const since = seq.find((x) => x.d > lastOff && x.c !== "0")?.d ?? today;
      items.push({ id: it.id, ko: it.ko.split(" (")[0], since });
    }
  }
  return { days: FRESH_DAYS, n: items.length, items: items.sort((a, b) => b.since.localeCompare(a.since)), known: win.length };
}

/** 지금 징조 수가 속한 과거 기록 구간 */
export const recordFor = (signs: number) => PRECURSOR_DATA.record.find((b) => Math.floor(signs) >= b.lo && Math.floor(signs) <= b.hi);

const dayAgo = (now: number, n: number) => kstDay(now - n * DAY);

export function assessProximity(board: BoardRow[], briefs: EventBrief[], now: number, hist?: ProxHist, checks?: AnalystChecks): ProximityView {
  const status = koreaStatus(board, briefs, now, checks);
  // 사례집 통계(가설별 '전쟁 몇 건 중 몇 건')는 항목 설명용으로만 쓴다. 점수·단계·확률은 채점표(rubric.ts)가 정한다
  const p0 = evaluate(PRECURSOR_DATA.table, status, hist?.base, PRECURSOR_DATA.anchorLogOdds);
  const r0 = scoreRubric(status);
  // 빠르게 연달아 켜지면 숫자가 25%에 못 미쳐도 최소 위기로 본다 (11/18 사용자: "2주 사이 동시에 켜지면 그만큼 드라마틱하게 올라가야 한다").
  // 배수를 곱하지 않고 단계의 바닥만 올린다 — %는 '켜진 개수의 비율' 그대로 두고, 왜 위기인지는 이유에 적는다.
  const fresh = freshOf(r0, hist?.days ?? [], now);
  const fast = fresh.n >= FRESH_CRISIS && r0.phase < 3;
  const r1: RubricScore = fast ? { ...r0, phase: 3, reason: `2주 사이 꺼져 있던 신호 ${fresh.n}개가 연달아 켜졌어요 (${fresh.items.slice(0, 3).map((x) => x.ko).join(", ")}${fresh.n > 3 ? " 등" : ""}) — 켜진 수는 ${r0.index}%지만 위기로 봐요` } : r0;
  // 무거운 신호는 하나만으로도 단계의 바닥을 올린다 (11/18 사용자가 가져온 설계 문서와 견주다 찾은 빈틈): '신호 하나로 울리지 않는다'는 대화 단절처럼
  // 흔한 신호에 맞는 원칙이다. 동맹국의 대사관 철수·즉시 출국 권고, 외국 항공사의 운항 중단, 동원령은 수십 년에 한 번 있을까 말까 한 일이라
  // 켜진 수가 적어도 긴장으로 두면 안 된다. 확인된 것(약함·미확인이 아닌 것)만 센다. %는 그대로 두고 이유에 적는다.
  const heavy = heavyOf(status);
  const r2: RubricScore = heavy && heavy.phase > r1.phase ? { ...r1, phase: heavy.phase, reason: `${heavy.what} — 이 신호 하나만으로 ${heavy.phase === 4 ? "임박" : "위기"}으로 봐요 (켜진 수는 ${r0.index}%)` } : r1;
  // 단계와 % 가 어긋나지 않게 (12/1 사용자: "15%인데 왜 임박이야? 임박은 50% 이상이다"): 바닥 규칙이 단계를 올리면 % 도 그 단계 구간의 최저값(위기 25%·임박 50%)으로 올린다.
  // 켜진 수 그대로의 % 는 countIndex 에 남기고 이유에 적는다. 화면의 눈금·숫자·단계가 늘 같은 이야기를 한다
  const r: RubricScore = r2.phase > r0.phase ? { ...r2, index: Math.max(r0.index, PCT_AT[r2.phase] ?? r0.index), countIndex: r0.index } : r2;
  const clashPct = clashOf(r.signs, r.phase, p0.quiet.clashPct);
  const warPct = +Math.min(clashPct, p0.quiet.warPct + Math.max(0, clashPct - p0.quiet.clashPct) * (MODEL.Q_WAR / MODEL.Q_CLASH)).toFixed(clashPct < 5 ? 2 : 1);
  const p = { ...p0, index: r.index, phase: r.phase, clashPct, warPct, on: Math.ceil(r.signs + r.moves), watched: r.watched, parts: r.layers.map((l) => ({ cluster: "G" as const, label: l.label, pts: l.pts })) };
  const days = hist?.days ?? [];
  const at = (n: number) => days.find((x) => x.d === dayAgo(now, n));
  const diff = (n: number) => { const x = at(n); return x ? p.index - x.i : undefined; };
  const today = kstDay(now);
  const series = [...days.filter((x) => x.d !== today).map((x) => ({ d: x.d, i: x.i, c: x.c })), { d: today, i: p.index, c: p.clashPct }].slice(-120);
  const d1 = diff(1);
  const rec = recordFor(r.signs);
  const text =
    `긴장 ${r.index}% (지켜보는 ${TOTAL_ITEMS}개 중 ${r.signs + r.moves + r.context}개 켜짐 — %는 고정 기준 ${PCT_BASE}개 대비: 전쟁 전 징조 ${r.signs}/9 · 조용한 움직임 ${r.moves}/19 · 배경 ${r.context}/16). ${r.reason}.` +
    (rec ? ` 과거 기록: 징조가 ${rec.label} 켜졌던 ${rec.cases}건 중 ${rec.wars}건이 전쟁으로 갔다${rec.surprise ? ` — 그 ${rec.surprise}건은 공개 징조 없이 온 기습` : ""} (조사한 사례 안에서 — 확률이 아니다).` : "") +
    (d1 === undefined ? "" : d1 === 0 ? " 어제와 같아요." : ` 어제보다 징조가 ${d1 > 0 ? "늘었어요" : "줄었어요"}.`);
  return {
    ...p,
    vs: { d1, d7: diff(7), d30: diff(30), days: days.length },
    series,
    anchors: PRECURSOR_DATA.anchors.map(({ name, when, index, cls, signs, moves, context }) => ({ name, when, index, cls, signs, moves, context })),
    learnedDays: days.length,
    checkedAt: checks && now - checks.at < CHECK_TTL ? checks.at : undefined,
    waiting: r.waiting,
    fresh,
    rubric: r,
    record: PRECURSOR_DATA.record,
    score: PRECURSOR_DATA.score,
    cases: PRECURSOR_DATA.table.cases,
    text,
  };
}


/**
 * 판정: 단계·확률은 위기 지수(채점표) 하나에서 나온다. 교전(5단계)만 이전 규칙의 사건 판정을 그대로 쓴다 — 그때 지수는 100.
 * 영역 수준 같은 옛 설명은 그대로 남겨 두지만 화면에는 쓰지 않는다.
 */
export function withProximity(legacy: WarRisk, prox: ProximityView, _briefs: EventBrief[] = [], _now = 0): WarRisk & { proximity: ProximityView } {
  if (legacy.phase === 5) return { ...legacy, proximity: { ...prox, index: 100 } };
  const phase = prox.phase as Phase, clash = prox.clashPct, war = prox.warPct;
  const r = prox.rubric;
  const pos = Math.min(0.95, Math.max(0.05, (r.signs % 2) / 2 + 0.25));
  const band = (a: number, b: number, point: number): Band => ({ low: +Math.min(a, point).toFixed(2), high: +Math.max(b, point).toFixed(2), point: +point.toFixed(2) });
  const onOf = (id: string) => r.layers.find((l) => l.id === id)!.groups.flatMap((x) => x.items).filter((x) => x.got > 0).map((x) => `${x.ko.split(" (")[0]}${x.weak ? "(약함)" : ""}`);
  const reasons = [
    r.reason,
    ...(onOf("signs").length ? [`켜진 징조: ${onOf("signs").join(", ")}`] : []),
    ...(onOf("moves").length ? [`조용한 움직임: ${onOf("moves").slice(0, 4).join(", ")}`] : ["사람·돈·군의 움직임은 평소대로"]),
    ...(onOf("context").length ? [`배경: ${onOf("context").slice(0, 4).join(", ")}${onOf("context").length > 4 ? " 등" : ""}`] : []),
  ];
  return {
    ...legacy,
    phase,
    phaseLabel: PHASE_LABEL[phase],
    phaseReasons: reasons,
    clash30d: band(BANDS[phase].clash[0], BANDS[phase].clash[1], clash),
    war30d: band(BANDS[phase].war[0], BANDS[phase].war[1], war),
    usual: { clash: prox.quiet.clashPct, war: prox.quiet.warPct },
    gauge: { now: +((phase - 1 + pos) / 5).toFixed(3), usual: 0.01 },
    vsUsual: +(clash / Math.max(0.1, prox.quiet.clashPct)).toFixed(2),
    headline: `${phase}단계(${PHASE_LABEL[phase]}) ${prox.index}% · 전쟁 전 징조 9개 중 ${r.signs}개 — 앞으로 30일 국지 충돌 약 ${fmtRiskPct(clash)}, 전면전 ${fmtRiskPct(war)}`,
    proximity: prox,
  };
}

const code = (s?: SignalNow) => (!s || s.s === "unk" ? "?" : s.s === "off" ? "0" : (s.w ?? 1) < 1 ? "1" : "2");
const worse = (a: string, b: string) => { const r = "?012"; return r.indexOf(a) >= r.indexOf(b) ? a : b; };

/** 오늘 줄을 고친다(그날 가장 높았던 상태). 날이 바뀌면 지난 날들을 '평소 빈도' 재료에 더한다. 바뀐 것이 없으면 changed=false */
export function foldProx(hist: ProxHist | undefined, prox: Proximity, phase: number, now: number, k?: number): { hist: ProxHist; changed: boolean } {
  const h: ProxHist = hist ? { ...hist, days: [...hist.days], base: { ...hist.base } } : emptyHist();
  const d = kstDay(now);
  const s = HYP_IDS.map((id) => code(prox.signals.find((x) => x.id === id) as SignalNow | undefined)).join("");
  let changed = false;
  // 지난 날을 평소 빈도에 반영 (하루에 한 번)
  for (const day of h.days) {
    if (day.d >= d || (h.baseUpTo && day.d <= h.baseUpTo)) continue;
    if (day.ph <= 2) HYP_IDS.forEach((id, k) => {
      const ch = day.s[k];
      if (!ch || ch === "?") return;
      const [on, obs] = h.base[id] ?? [0, 0];
      h.base[id] = [on + (ch === "2" ? 1 : ch === "1" ? 0.5 : 0), obs + 1];
    });
    h.baseUpTo = day.d;
    changed = true;
  }
  const i = h.days.findIndex((x) => x.d === d);
  const cur = i >= 0 ? h.days[i] : undefined;
  const next: ProxDay = cur
    ? { d, s: s.split("").map((ch, k) => worse(ch, cur.s[k] ?? "?")).join(""), i: Math.max(cur.i, prox.index), c: Math.max(cur.c, prox.clashPct), w: Math.max(cur.w, prox.warPct), ph: Math.max(cur.ph, phase), ...(k !== undefined || cur.k !== undefined ? { k: Math.max(cur.k ?? 0, k ?? 0) } : {}) }
    : { d, s, i: prox.index, c: prox.clashPct, w: prox.warPct, ph: phase, ...(k !== undefined ? { k } : {}) };
  if (!cur || JSON.stringify(cur) !== JSON.stringify(next)) changed = true;
  if (i >= 0) h.days[i] = next; else h.days.push(next);
  if (h.days.length > HIST_DAYS) h.days = h.days.slice(-HIST_DAYS);
  return { hist: h, changed };
}

type Kv = { getKv(k: string): Promise<string | undefined>; setKv(k: string, v: string): Promise<void> };
export async function loadProx(store: Kv): Promise<{ hist?: ProxHist; checks?: AnalystChecks }> {
  const [h, c] = await Promise.all([store.getKv(PROX_HIST_KEY), store.getKv(PROX_CHECKS_KEY)]);
  return { hist: h ? (JSON.parse(h) as ProxHist) : undefined, checks: c ? (JSON.parse(c) as AnalystChecks) : undefined };
}
/** 5분 주기에서: 오늘 줄이 달라졌을 때만 쓴다 */
export async function recordProx(store: Kv, prox: Proximity, phase: number, now: number, hist?: ProxHist, k?: number): Promise<boolean> {
  const r = foldProx(hist, prox, phase, now, k);
  if (r.changed) await store.setKv(PROX_HIST_KEY, JSON.stringify(r.hist));
  return r.changed;
}

/** 분석관 부호 한 줄을 읽는다: "g_ultimatum=0 g_talks_collapse=1:북미 실무회담 결렬 선언(11/9) m_logistics=0.5:…" — 근거는 다음 id= 앞까지 */
const URL_RE = /https?:\/\/[^\s<>"']+/g;
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u.slice(0, 40); } };
export function parseChecks(text: string, now: number): AnalystChecks {
  const items: AnalystChecks["items"] = {};
  const re = /([a-z]_[a-z_]+)\s*=\s*(1|0\.5|0)(?![\d.])(?::([^\n]*?))?(?=\s+[a-z]_[a-z_]+\s*=|\s*$)/gm;
  for (const m of text.matchAll(re)) {
    if (!ALL_IDS.includes(m[1])) continue;
    // 근거 뒤에 붙인 기사 주소(최대 3개)는 떼어 출처 링크로 둔다 (11/14 사용자: 항목을 누르면 어디서 얻은 정보인지 링크로)
    const raw = m[3]?.trim() ?? "";
    const urls = [...new Set(raw.match(URL_RE) ?? [])].slice(0, 3);
    const ev = raw.replace(URL_RE, "").replace(/\s+/g, " ").replace(/[\s,·|]+$/, "").trim();
    items[m[1]] = { v: Number(m[2]) as 0 | 0.5 | 1, ...(ev ? { ev: ev.slice(0, 90) } : {}), ...(urls.length ? { src: urls.map((u) => ({ t: hostOf(u), u })) } : {}) };
  }
  return { at: now, items };
}

/** 분석관만 확인할 수 있는 가설의 확인 방법 한 줄 (자동으로는 못 본다) */
export const ANALYST_GUIDE: Record<string, string> = {
  m_strategic_assets: "항모 전단 입항·폭격기 전개·급유기 편대 증파가 정례 순환을 넘어 늘었나 (자동은 정찰·급유기 5대 이상만 약하게 본다)",
  g_regional_drawdown: "주일미군 가족·주변국 공관 인력 감축, 평양 주재 공관 철수 권고",
  g_attacker_evac: "북한·중국·러시아가 한국·개성·접경에서 자기 사람을 뺌",
  g_ultimatum: "시한 달린 최후통첩, 무력사용 공식 승인, 단교·대사 소환",
  g_talks_collapse: "진행 중이던 남북·북미 대화 채널이 공식 결렬·중단 선언",
  m_logistics: "야전병원·혈액·연료·탄약의 전방 이동 보도 (병력 수만은 아님)",
  m_exercise_cover: "훈련 병력이 끝난 뒤에도 전방에 남거나 예고 없는 훈련 연장",
  m_leadership: "지도부의 벙커·전시지휘소 이동, 잠적, 비상 안보회의 연속",
  f_sovereign: "한국 CDS·국채 금리가 전쟁 위험을 이유로 급등",
  i_leader_threat: "김정은 본인의 명시적 위협·명분 연설 (대변인 담화는 아님)",
  i_pretext: "'도발·학살' 주장, 자작극 의혹, '우리 국민 보호' 서사가 평소보다 격해짐",
  i_state_mobilization: "북한 관영매체의 전시 동원 서사 (입대 탄원 군중대회, 준전시 선포 보도)",
  t_deadline: "공개된 시한·날짜 조건의 만료가 임박",
  m_cyber: "정부 핵심 전산망과 주요 은행이 동시에 마비되거나 데이터 삭제(와이퍼) 공격을 받았나 — 일상적인 해킹 시도·개별 기관 침해는 아니다 (자동은 국가 사이버위기 경보 격상만 본다)",
  w_infra: "(세계·사건) 미국·동맹국 기반시설의 전국 규모 마비·공격 — 원인보다 '아직 이어지는가'를 본다: 마비·혼란이 지금도 이어지면 유지(국가 배후 공격으로 확인 1 · 원인 불명이거나 사고지만 아직 정상화 안 됨 0.5), 정상화돼 끝났으면 0 (0 이면 내려간다). 매번 다시 확인한다",
  w_new_war: "(세계·사건) 새 전쟁·대규모 공격 — 지금도 교전이 이어지면 1, 충돌 직전 대치·제한 교전이면 0.5, 가라앉았으면 0",
  w_power_clash: "(세계·사건·비워 두지 않는다) 강대국끼리 직접 부딪쳤나 — 러시아·중국이 나토·미국·일본·대만·필리핀의 영토·군대를 쳤거나 격추·함정 충돌·교전. 고의로 확인되면 1, 실수·유탄 가능성이 있거나 한 번 뒤 가라앉았으면 0.5, 찾아봤지만 없으면 0 (7일 유효)",
  w_us_commit: "(세계) 미국이 동맹 방위에서 발을 빼는 신호가 있나 — 주한미군 감축 발표, 방위비 갈등으로 철수 거론",
  w_us_war: "(세계·한 달에 한 번) 미국이 한반도 밖에서 전쟁·대규모 군사작전을 하고 있나",
  w_us_assets_out: "(세계) 주한미군·인도태평양 전력(사드·패트리엇·항모·탄약)이 다른 곳으로 빠져 있나",
  w_patron_war: "(세계) 러시아·중국이 전쟁 중이거나 북한이 파병했나",
  w_taiwan: "(세계) 대만해협·동중국해에 봉쇄·대규모 포위 훈련 같은 군사 위기가 있나",
  w_nuclear: "(세계) 강대국의 핵 위협, 핵실험 재개, 군비통제 조약 붕괴가 있나",
  w_markets: "(세계) 금·유가·변동성 지수가 전쟁 공포로 급등했나",
  w_alarm: "(세계·자동) 한반도 전쟁과 가까운 세계 속보(연관도 점수의 합)가 평소보다 몰렸나 — 숫자로 잰다. 많으면 절반(0.5), 크게 벗어나면 온전히(1)",
  s_talks: "(바탕·한 달에 한 번) 남북·북미 사이에 열려 있는 대화 채널이 하나도 없나",
  s_agreement: "(바탕) 9·19 군사합의 등 충돌 방지 합의가 파기·효력 정지 상태인가",
  s_doctrine: "(바탕) 북한이 한국을 적대국으로 규정했거나 핵 선제사용을 법에 명시했나",
  s_friction: "(바탕) 확성기·전단·풍선·GPS 교란 같은 접경 마찰이 몇 달째 이어지나",
  s_tests: "(바탕) 최근 12개월 안에 핵실험이나 ICBM급 발사가 있었나",
  s_casualty: "(바탕) 최근 5년 안에 사상자가 난 남북 충돌이 있었나",
};

/** 분석관에게 주는 점검표 — 짧은 줄로 (토큰 절약) */
export function checklistText(p: ProximityView): string {
  const mark = (x: { s: Obs; weak: boolean }) => (x.s === "on" ? (x.weak ? "약함" : "켜짐") : x.s === "off" ? "꺼짐" : "미확인");
  const lines = p.rubric.layers.flatMap((l) => l.groups.flatMap((gr) => gr.items.map((x) => {
    const guide = ANALYST_GUIDE[x.id];
    return `${x.id} | ${l.label}·${gr.label} | ${x.ko} | ${mark(x)}${x.by === "analyst" ? "(분석관)" : ""}${x.ev ? ` | ${x.ev}` : ""}${guide ? ` | 확인: ${guide}` : ""}`;
  })));
  return [
    `전쟁 전 징조 9개 중 ${p.rubric.signs}개 · 조용한 움직임 ${p.rubric.moves}개 · 배경 ${p.rubric.context}개 · ${p.phase}단계 · 확인 대기 ${p.waiting}개`,
    "id | 구분 | 항목 | 지금 | 근거 | 확인 방법(분석관 전용 항목)",
    ...lines,
  ].join("\n");
}
