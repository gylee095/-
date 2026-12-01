// 규칙 3.0 — 전조 모형과 한반도 적용 (proximity.ts · precursors.ts)
import { describe, expect, it } from "vitest";
import { clashOf, scoreRubric, RUBRIC, BASE_SEED, SIGNS, PCT_AT, TOTAL_ITEMS, PCT_BASE } from "../src/core/rubric.js";
import { ACTION_KEYS, INDEX_AT, MODEL, clashOfIndex as clashOfIndexOld, buildTable, caseEvidence, classOf, evaluate, ordinaryRate, rate, type CaseRecord, type SignalNow } from "../src/core/precursors.js";
import { PRECURSOR_DATA } from "../src/core/precursor_data.js";
import { ALL_IDS, AUTO_IDS, ANALYST_GUIDE, BASE_TTL, HOTSPOT, WORLD_EVENT_IDS, autoStatus, assessProximity, checklistText, foldProx, koreaStatus, parseChecks, withProximity } from "../src/core/proximity.js";
import { assessWarRisk } from "../src/core/warrisk.js";

const NOW = Date.parse("2026-11-11T03:00:00Z");
const T = PRECURSOR_DATA.table;
const IDS = T.hyps.map((h) => h.id);
const st = (on: string[], weak: string[] = []): Record<string, SignalNow> => Object.fromEntries(IDS.map((id) => [id, on.includes(id) ? { s: "on" as const } : weak.includes(id) ? { s: "on" as const, w: 0.5 } : { s: "off" as const }]));
const ev = (on: string[], weak: string[] = []) => evaluate(T, st(on, weak), undefined, PRECURSOR_DATA.anchorLogOdds);

describe("전조 모형", () => {
  it("조용한 날: 1단계, 근접도 0, 확률은 기습 몫의 바닥", () => {
    const p = ev([]);
    expect(p.phase).toBe(1);
    expect(p.index).toBe(0);
    expect(p.clashPct).toBeGreaterThan(0.5);
    expect(p.clashPct).toBeLessThan(MODEL.PHASE[2]);
  });
  it("신호 하나로는 위기(3단계)가 되지 않는다 — 가장 무거운 것이라도", () => {
    for (const id of IDS) expect(ev([id]).phase, id).toBeLessThan(3);
  });
  it("한 묶음 안의 신호만으로는 위기가 되지 않는다", () => {
    expect(ev(IDS.filter((x) => x.startsWith("i_"))).phase).toBeLessThan(3);
    expect(ev(IDS.filter((x) => x.startsWith("f_"))).phase).toBeLessThan(3);
  });
  it("말·태세·전략자산이 다 켜져도(2013년형) 임박(4단계)은 아니다 — 행동 신호가 둘 이상 있어야", () => {
    const p = ev(["i_leader_threat", "i_pretext", "i_state_mobilization", "m_alert_level", "m_strategic_assets", "m_cyber", "g_ultimatum"]);
    expect(p.phase).toBe(3);
    // 우크라이나 2022년형: 넓게 켜지고(지수 70 이상) 행동 신호도 둘 이상
    const q = ev(["g_evac_order", "g_leave_now", "g_attacker_evac", "g_intel_warning", "g_ultimatum", "m_buildup", "m_logistics", "m_exercise_cover", "m_civil_defense", "m_cyber", "m_border_fire", "f_equity", "i_leader_threat", "i_pretext"]);
    expect(q.phase).toBe(4);
    expect(ACTION_KEYS.every((k) => IDS.includes(k))).toBe(true);
  });
  it("약한(미확인) 신호는 확인된 신호보다 덜 민다 · 켜질수록 근접도가 오른다", () => {
    const a = ev(["g_evac_order", "m_buildup"]), b = ev([], ["g_evac_order", "m_buildup"]);
    expect(a.index).toBeGreaterThan(b.index);
    expect(b.index).toBeGreaterThan(0);
    expect(ev(["g_evac_order", "m_buildup", "i_pretext"]).index).toBeGreaterThanOrEqual(a.index);
  });
  it("위기 지수 하나에서 단계·확률이 나온다: 구간과 단계가 일치하고, 다섯 묶음의 몫을 더하면 지수", () => {
    for (const on of [[], ["g_evac_order"], ["i_pretext", "f_fx", "m_gps_ew"], ["i_leader_threat", "i_pretext", "m_alert_level", "m_strategic_assets", "g_ultimatum"], IDS]) {
      const p = ev(on);
      expect(p.phase).toBe(p.index >= INDEX_AT[4] ? 4 : p.index >= INDEX_AT[3] ? 3 : p.index >= INDEX_AT[2] ? 2 : 1);
      expect(p.parts.reduce((a, x) => a + x.pts, 0)).toBe(p.index);
      expect(p.clashPct).toBe(clashOfIndexOld(p.index, p.quiet.clashPct));
    }
  });
  it("전면전 % 는 국지 충돌 % 를 넘지 않는다", () => {
    for (const on of [[], ["g_evac_order"], IDS]) { const p = ev(on); expect(p.warPct).toBeLessThanOrEqual(p.clashPct); }
  });
  it("쌓인 기록이 평소 빈도를 고친다: 평소에 자주 켜지는 신호는 힘이 빠진다", () => {
    expect(ordinaryRate("m_gps_ew", { m_gps_ew: [300, 400] })).toBeGreaterThan(ordinaryRate("m_gps_ew"));
    const base = { i_leader_threat: [350, 400] as [number, number], i_pretext: [350, 400] as [number, number] };
    const s = st(["i_leader_threat", "i_pretext", "m_alert_level"]);
    expect(evaluate(T, s, base, PRECURSOR_DATA.anchorLogOdds).index).toBeLessThan(evaluate(T, s, undefined, PRECURSOR_DATA.anchorLogOdds).index);
  });
  it("사례 집계: 모름은 절반짜리 없음, 기습·내전은 따로", () => {
    expect(rate([0, 0, 0])).toBe(0.5);
    expect(rate([4, 0, 12])).toBeLessThan(rate([4, 0, 0]));
    const c = (id: string, outcome: CaseRecord["outcome"], sig: CaseRecord["signals"], extra: Partial<CaseRecord> = {}): CaseRecord => ({ id, name: id, outcome, onset: outcome === "no_war" ? null : "2020-01-10", signals: sig, ...extra });
    const yes = (lead: number, pub = true) => ({ h: "m_buildup", status: "yes" as const, lead, public_then: pub, source: "https://x" });
    expect(classOf({ outcome: "war", kind: "intrastate" })).toBe("X");
    expect(caseEvidence(c("a", "war", [yes(5)]), 7).m_buildup).toBe("off"); // 7일 전에는 아직 안 보였다
    expect(caseEvidence(c("a", "war", [yes(5, false)])).m_buildup).toBe("off"); // 전쟁 뒤에야 알려진 것
    const t = buildTable([c("a", "war", [yes(5)]), c("b", "war", [yes(3)], { surprise: true }), c("n", "no_war", [{ h: "m_buildup", status: "unknown" }])], [{ id: "m_buildup", cluster: "M", ko: "집결" }]);
    expect(t.cases).toMatchObject({ W: 2, Wsurprise: 1, N: 1 });
    expect(t.hyps[0].w).toEqual([1, 0, 0]);
    expect(t.hyps[0].n).toEqual([0, 0, 1]);
  });
  it("사례집: 가설 33개, 봉인 사례는 들어 있지 않다", () => {
    expect(IDS).toHaveLength(33);
    expect(PRECURSOR_DATA.anchors.some((a) => ["india-pakistan-2025", "thailand-cambodia-2025", "taiwan-2022"].includes(a.id))).toBe(false);
    expect(T.cases.W + T.cases.N).toBeGreaterThan(25);
  });
});

describe("한반도 적용", () => {
  it("자동으로 못 보는 가설은 모두 분석관 확인 방법이 있다", () => {
    for (const id of ALL_IDS) expect(AUTO_IDS.has(id) || !!ANALYST_GUIDE[id], id).toBe(true);
  });
  it("자료가 없으면 못 봄(?) — 꺼짐으로 세지 않는다. 분석관 확인이 채운다", () => {
    const s = koreaStatus([], [], NOW);
    expect(s.f_fx.s).toBe("unk");
    expect(s.i_pretext.s).toBe("unk");
    const c = parseChecks("i_pretext=1:담화에서 '무인기 침투' 주장 반복 g_talks_collapse=0 m_logistics=0.5:전방 유류 이동 보도(미확인)", NOW);
    expect(Object.keys(c.items)).toEqual(["i_pretext", "g_talks_collapse", "m_logistics"]);
    expect(c.items.i_pretext.ev).toMatch(/무인기/);
    const s2 = koreaStatus([], [], NOW, c);
    expect(s2.i_pretext).toMatchObject({ s: "on", by: "analyst" });
    expect(s2.g_talks_collapse.s).toBe("off");
    expect(s2.m_logistics.w).toBe(0.5);
    // 36시간이 지난 확인은 쓰지 않는다
    expect(koreaStatus([], [], NOW + 37 * 3600_000, c).i_pretext.s).toBe("unk");
  });
  it("발사장 인근 열점: 멀거나 약한 것은 세지 않고, 시설 5km 안의 5MW 이상만 약한 신호로 센다", () => {
    const row = (points: { site: string; km: number; frp: number }[]) => [{ id: "thermal.launch_site_hotspots", label: "발사장·시험장 인근 열점", stateLabel: "상승", reading: { value: points.length, state: "elevated", at: NOW, meta: { points } } }] as any;
    expect(autoStatus(row([{ site: "원산 갈마", km: 11.1, frp: 0.25 }]), [], NOW).a_launch_prep.s).toBe("off"); // 11/12 실제 사례
    expect(autoStatus(row([{ site: "동창리", km: 3, frp: 1 }]), [], NOW).a_launch_prep.s).toBe("off");
    expect(autoStatus(row([{ site: "동창리", km: 3, frp: 40 }]), [], NOW).a_launch_prep).toMatchObject({ s: "on", w: 0.5 });
    expect(HOTSPOT).toEqual({ km: 5, frp: 5 });
  });
  it("전략자산 집결: 군용기 수가 평소보다 많은 것만으로는 켜지지 않는다 — 정찰·급유기 5대 이상('이상')일 때만 약하게", () => {
    const row = (id: string, value: number, state: string) => ({ id, label: id, stateLabel: state === "normal" ? "정상" : "상승", reading: { value, state, at: NOW } });
    expect(autoStatus([row("air.mil_airborne", 4, "elevated"), row("air.isr_airborne", 0, "normal")] as any, [], NOW).m_strategic_assets.s).toBe("off"); // 11/12 실제 사례
    expect(autoStatus([row("air.mil_airborne", 9, "anomalous"), row("air.isr_airborne", 3, "elevated")] as any, [], NOW).m_strategic_assets.s).toBe("off");
    expect(autoStatus([row("air.isr_airborne", 5, "anomalous")] as any, [], NOW).m_strategic_assets).toMatchObject({ s: "on", w: 0.5 });
    // 분석관이 실제 집결을 확인하면 온전히 켜진다
    expect(koreaStatus([row("air.isr_airborne", 0, "normal")] as any, [], NOW, parseChecks("m_strategic_assets=1:미 항모 2척 동해 전개", NOW)).m_strategic_assets).toMatchObject({ s: "on", by: "analyst" });
  });
  it("모르는 id·형식은 버린다", () => {
    expect(Object.keys(parseChecks("x_fake=1 hello g_ultimatum=2 t_deadline=0", NOW).items)).toEqual(["t_deadline"]);
  });
  it("판정: 단계는 징조 세기에서 나온다 · 교전(5단계)은 이전 규칙 그대로", () => {
    const legacy = assessWarRisk({ now: NOW, board: [], briefs: [], patterns: [] });
    const p = assessProximity([], [], NOW);
    const w = withProximity(legacy, p);
    expect(w.phase).toBe(p.rubric.phase);
    expect(w.headline).toMatch(/전쟁 전 징조 9개 중 0개/);
    expect(w.clash30d.point).toBe(clashOf(p.rubric.signs, p.rubric.phase, p.quiet.clashPct));
    expect(w.proximity.waiting).toBeGreaterThan(0);
    expect(withProximity({ ...legacy, phase: 5 }, p).phase).toBe(5);
    // 최근 도발은 '참고 신호'라 판정을 바꾸지 않는다 (북한은 해마다 수십 번 쏜다)
    const prov = [{ at: NOW - 3600_000, headline: "북한, 탄도미사일 발사", isProvocation: true, danger: { level: 3, label: "", reason: "" } }] as any;
    const p2 = assessProximity([], prov, NOW);
    expect(p2.rubric.signs).toBe(p.rubric.signs);
    expect(p2.rubric.layers.find((l) => l.id === "other")!.pts).toBe(1);
    expect(checklistText(p).split("\n").length).toBe(2 + ALL_IDS.length);
  });
  it("하루 한 줄: 그날 가장 높았던 상태를 남기고, 날이 바뀌면 평소 빈도에 더한다 (3단계 이상이던 날은 빼고)", () => {
    const quiet = assessProximity([], [], NOW, undefined, parseChecks(IDS.map((i) => `${i}=0`).join(" "), NOW));
    const hot = assessProximity([], [], NOW, undefined, parseChecks(IDS.map((i) => `${i}=${i === "i_pretext" ? 1 : 0}`).join(" "), NOW));
    let r = foldProx(undefined, hot, 2, NOW);
    expect(r.changed).toBe(true);
    expect(r.hist.days[0].s).toHaveLength(33);
    const again = foldProx(r.hist, quiet, 1, NOW + 600_000);
    expect(again.changed).toBe(false); // 낮아진 것은 그날 기록을 바꾸지 않는다
    r = foldProx(r.hist, quiet, 1, NOW + 86400_000);
    expect(r.hist.days).toHaveLength(2);
    expect(r.hist.base.i_pretext).toEqual([1, 1]);
    expect(r.hist.base.g_ultimatum).toEqual([0, 1]);
    const crisis = foldProx(foldProx(undefined, hot, 3, NOW).hist, quiet, 1, NOW + 86400_000);
    expect(crisis.hist.base.i_pretext).toBeUndefined();
    const v = assessProximity([], [], NOW + 86400_000, r.hist, parseChecks(IDS.map((i) => `${i}=0`).join(" "), NOW + 86400_000));
    expect(v.vs.d1).toBeLessThan(0);
    expect(v.series).toHaveLength(2);
  });
});

describe("판정: 전쟁 전 징조 세기 · 조용한 움직임 · 배경 (rubric.ts)", () => {
  const all = (v: "on" | "off") => Object.fromEntries(ALL_IDS.map((id) => [id, { s: v }]));
  const on = (...ids: string[]) => ({ ...all("off"), ...Object.fromEntries(ids.map((k) => [k, { s: "on" as const }])) });
  it("배점이 없다: 모든 항목은 1개로 세고, 징조는 9개, 항목은 겹치지 않는다", () => {
    expect(SIGNS).toHaveLength(9);
    expect(RUBRIC.flatMap((l) => l.groups.flatMap((g) => g.items)).every((i) => i.pts === 1)).toBe(true);
    expect(RUBRIC.find((l) => l.id === "signs")!.groups[0].items.map((i) => i.id).sort()).toEqual([...SIGNS].sort());
    expect(new Set(ALL_IDS).size).toBe(ALL_IDS.length);
    for (const id of IDS) expect(ALL_IDS, id).toContain(id); // 조사한 가설 33개는 모두 어딘가에 있다
    expect(scoreRubric(all("off"))).toMatchObject({ signs: 0, moves: 0, context: 0, phase: 1, index: 0, waiting: 0 });
  });
  it("단계는 켜진 비율(%)의 구간: 10%부터 긴장 · 25%부터 위기 · 50%부터 임박", () => {
    expect(PCT_AT).toEqual({ 2: 10, 3: 25, 4: 50 });
    const some = (n: number) => on(...ALL_IDS.filter((i) => !RUBRIC.find((l) => l.id === "other")!.groups[0].items.some((x) => x.id === i)).slice(0, n));
    expect(TOTAL_ITEMS).toBe(45); // 11/18 세계 매체 속보(배경) 추가 · 11/18 사이버 공격을 참고 신호에서 조용한 움직임으로 올림 — 기준(39)은 그대로라 %는 안 바뀐다
    expect(PCT_BASE).toBe(39); // 고정 — 항목을 늘려도 %가 바뀌지 않게 (11/14 사용자). 이 숫자를 바꾸면 같은 상황의 %가 달라진다
    expect(scoreRubric(some(3))).toMatchObject({ index: 8, phase: 1 });
    expect(scoreRubric(some(4))).toMatchObject({ index: 10, phase: 2 });
    expect(scoreRubric(some(9))).toMatchObject({ index: 23, phase: 2 });
    expect(scoreRubric(some(10))).toMatchObject({ index: 26, phase: 3 });
    expect(scoreRubric(some(20))).toMatchObject({ index: 51, phase: 4 });
    expect(scoreRubric(some(44))).toMatchObject({ index: 100, phase: 4 }); // 100을 넘지 않는다
    for (let n = 0; n <= 44; n++) { const r = scoreRubric(some(n)); expect(r.phase).toBe(r.index >= 50 ? 4 : r.index >= 25 ? 3 : r.index >= 10 ? 2 : 1); }
  });
  it("약함·미확인은 반 개, 못 본 것은 세지 않고 '확인 대기'", () => {
    const r = scoreRubric({ ...all("off"), i_pretext: { s: "on", w: 0.5 }, m_buildup: { s: "on" }, g_ultimatum: undefined });
    expect(r.signs).toBe(1.5);
    expect(r.waiting).toBe(1);
    expect(scoreRubric({}).waiting).toBe(ALL_IDS.length - RUBRIC.find((l) => l.id === "other")!.max);
  });
  it("기습 감지: 뉴스의 징조는 없는데 측정값 셋이 함께 움직이면 '기습 주의'로 표시한다 (알림은 phasealert 가 보낸다)", () => {
    const three = scoreRubric(on("f_capital_flight", "m_airspace", "f_fx"));
    expect(three).toMatchObject({ signs: 0, moves: 3, surprise: true });
    expect(three.reason).toMatch(/기습 주의/);
    expect(scoreRubric(on("f_capital_flight", "m_airspace")).surprise).toBe(false);
    expect(scoreRubric(on("f_capital_flight", "m_airspace", "f_fx", ...SIGNS.slice(0, 3))).surprise).toBe(false);
  });
  it("배경만 켜져 있어도 비율에 들어간다 — 배경 6개면 15%로 긴장 (항목을 43개로 늘려도 그대로)", () => {
    const ctx = ALL_IDS.filter((i) => i.startsWith("s_") || i.startsWith("w_"));
    const r = scoreRubric(on(...ctx.slice(0, 6)));
    expect(r).toMatchObject({ signs: 0, context: 6, index: 15, phase: 2 });
    expect(r.reason).toMatch(/징조와 실제 움직임은 없고, 불안한 배경 6개/);
  });
  it("참고 신호(9개에 못 든 것)는 판정을 바꾸지 않는다", () => {
    const other = RUBRIC.find((l) => l.id === "other")!.groups[0].items.map((i) => i.id);
    expect(scoreRubric(on(...other))).toMatchObject({ signs: 0, moves: 0, phase: 1 });
  });
  it("배경 항목: 확인이 없으면 코드에 적어 둔 값, 분석관 확인은 45일 유효(다른 신호는 36시간)", () => {
    const s0 = koreaStatus([], [], NOW);
    expect(s0.s_talks.s).toBe(BASE_SEED.items.s_talks.v ? "on" : "off");
    expect(s0.w_us_war.s).toBe(BASE_SEED.items.w_us_war.v ? "on" : "off");
    const c = parseChecks("s_talks=0:남북 연락채널 복원 s_tests=1:ICBM 발사 i_pretext=1:주장 반복 w_us_war=0:종전", NOW);
    const later = koreaStatus([], [], NOW + 40 * 86400_000, c);
    expect(later.s_talks.s).toBe("off");
    expect(later.s_tests.s).toBe("on");
    expect(later.w_us_war.s).toBe("off");
    expect(later.i_pretext.s).toBe("unk");
    expect(BASE_TTL).toBeGreaterThan(30 * 86400_000);
  });
  it("과거 기록과 검산: 징조가 많을수록 전쟁이 많았고, 적게 켜지고 난 전쟁은 모두 기습, 우크라이나 전날은 임박", () => {
    const rec = PRECURSOR_DATA.record;
    const share = (b: { cases: number; wars: number }) => b.wars / b.cases;
    expect(share(rec[2])).toBeGreaterThan(share(rec[1]));
    expect(rec[0].wars).toBe(rec[0].surprise);
    expect(rec.reduce((a, b) => a + b.cases, 0)).toBe(T.cases.W + T.cases.N);
    const a = Object.fromEntries(PRECURSOR_DATA.anchors.map((x) => [x.id, x]));
    expect(a["kr-2018-autumn"].signs).toBe(0);
    expect(a["ukraine-2022"]).toMatchObject({ phase: 4 });
    expect(a["ukraine-2022"].signs).toBeGreaterThanOrEqual(7);
    expect(a["kr-2013-04"].signs).toBeLessThan(5);
    expect(clashOf(0, 1, 1.3)).toBe(1.3);
    expect(clashOf(0, 2, 1.3)).toBe(3);
    expect(clashOf(5, 3, 1.3)).toBe(8);
  });
});

describe("세계 정세를 넓게 (11/14)", () => {
  it("한반도 밖의 큰 사건을 제목에서 잡는다 — 동맹국 기반시설의 전국 규모 마비, 새 전쟁 개시. 한반도 기사·훈련·전망은 아니다", async () => {
    const { worldEvent } = await import("../src/core/classify.js");
    expect(worldEvent("美전역 항공기 운항중단 '올스톱' 사태…\"관제통신시스템 장애\"(종합2보)")).toBe("infra"); // 11/14 실제 제목
    expect(worldEvent("美연방항공청, 美 전역 공항에 이례적 운항 중단 지시")).toBe("infra");
    expect(worldEvent("유럽 주요 공항 사이버 공격에 체크인 마비")).toBe("infra");
    expect(worldEvent("러, 발트 3국 침공 개시…나토 긴급회의")).toBe("war");
    expect(worldEvent("미국 전역 정전 대비 훈련 실시")).toBeNull();
    expect(worldEvent("전문가 \"대만 침공 개시 가능성 낮다\"")).toBeNull();
    expect(worldEvent("北, 미국 전역 사정권 ICBM 발사")).toBeNull(); // 한반도 기사는 원래 길로
    expect(worldEvent("인천공항에 비즈니스 항공단지 만든다")).toBeNull();
  });
  it("제목으로 잡은 세계 사건은 배경의 약한 신호(반 개) — 분석관이 확인하면 온전히, 아니라고 하면 내린다(7일 유효)", () => {
    const b = [{ at: NOW - 3600_000, headline: "美전역 항공기 운항중단 '올스톱' 사태", danger: { level: 1, label: "", reason: "" }, isProvocation: false }] as any;
    const s0 = koreaStatus([], b, NOW);
    expect(s0.w_infra).toMatchObject({ s: "on", w: 0.5 });
    expect(s0.w_new_war.s).toBe("off");
    expect(koreaStatus([], b, NOW, parseChecks("w_infra=1:국가 배후 공격으로 확인", NOW)).w_infra).toMatchObject({ s: "on", by: "analyst" });
    expect(koreaStatus([], [], NOW + 8 * 86400_000, parseChecks("w_power_clash=1:격추", NOW)).w_power_clash.s).toBe("off"); // 7일이 지나면 분석관 확인은 끝나고 자동 판단(제목 없음 → 꺼짐)으로 돌아간다 (11/21부터 자동 반 개)
    expect(WORLD_EVENT_IDS.every((i) => ALL_IDS.includes(i))).toBe(true);
    expect(RUBRIC.find((l) => l.id === "context")!.max).toBe(17);
  });
});

describe("출처 링크 (11/14)", () => {
  it("분석관이 근거 뒤에 붙인 기사 주소는 떼어 출처로 둔다 — 근거 글에는 남기지 않는다", () => {
    const c = parseChecks("w_power_clash=1:남중국해에서 미·중 함정 충돌 https://www.yna.co.kr/view/AKR1 https://example.com/a?x=1 g_ultimatum=0", NOW);
    expect(c.items.w_power_clash).toEqual({ v: 1, ev: "남중국해에서 미·중 함정 충돌", src: [{ t: "yna.co.kr", u: "https://www.yna.co.kr/view/AKR1" }, { t: "example.com", u: "https://example.com/a?x=1" }] });
    expect(c.items.g_ultimatum).toEqual({ v: 0 });
    const st = koreaStatus([], [], NOW, c);
    expect(st.w_power_clash.src?.[0].u).toBe("https://www.yna.co.kr/view/AKR1");
  });
  it("코드에 적어 둔 바탕값 중 켜진 것은 모두 기사 링크가 있다", () => {
    for (const [id, x] of Object.entries(BASE_SEED.items)) if (x.v > 0) { expect(x.src?.length, id).toBeGreaterThan(0); for (const [t, u] of x.src!) { expect(t.length).toBeGreaterThan(5); expect(u).toMatch(/^https:\/\//); } }
    const r = scoreRubric(koreaStatus([], [], NOW));
    const lit = r.layers.flatMap((l) => l.groups.flatMap((g) => g.items)).filter((x) => x.s === "on");
    expect(lit.length).toBeGreaterThan(0);
    for (const x of lit) expect(x.src?.length, x.id).toBeGreaterThan(0);
  });
});

describe("세계 사건이 며칠째 그대로 남지 않게 (11/17)", () => {
  const b = (daysAgo: number) => [{ at: NOW - daysAgo * 86400_000, headline: "美전역 항공기 운항중단 '올스톱' 사태", danger: { level: 1, label: "", reason: "" }, isProvocation: false }] as any;
  it("제목만으로 켠 것은 사흘 뒤 꺼진다", () => {
    expect(koreaStatus([], b(2), NOW).w_infra).toMatchObject({ s: "on", w: 0.5 });
    expect(koreaStatus([], b(3.1), NOW).w_infra.s).toBe("off");
  });
  it("분석관이 사고라고 적으면(0) 바로 내려간다 — 다른 자동 항목처럼 '약함'으로 남지 않는다", () => {
    const st = koreaStatus([], b(1), NOW, parseChecks("w_infra=0:관제통신 장애, 당국 사이버 공격 징후 없음", NOW));
    expect(st.w_infra).toMatchObject({ s: "off", by: "analyst" });
    expect(st.w_infra.ev).toMatch(/분석관: 관제통신 장애/);
    expect(ANALYST_GUIDE.w_infra).toMatch(/0 이면 내려간다/);
  });
  it("문제가 이어지면 유지한다 — 새 보도가 계속 나오면 사흘이 지나도, 분석관이 '이어지는 중'이라고 적으면 보도가 없어도", () => {
    const many = [...b(5), ...b(4), ...b(0.5)] as any; // 닷새 전 시작, 반나절 전에도 보도
    expect(koreaStatus([], many, NOW).w_infra).toMatchObject({ s: "on", w: 0.5 });
    expect(koreaStatus([], b(5), NOW, parseChecks("w_infra=0.5:닷새째 지연·결항 이어지는 중", NOW - 3600_000)).w_infra).toMatchObject({ s: "on", w: 0.5, by: "analyst" });
    expect(koreaStatus([], b(5), NOW, parseChecks("w_infra=1:국가 배후 공격으로 확인, 복구 안 됨", NOW - 3600_000)).w_infra).toMatchObject({ s: "on", by: "analyst" });
  });
  it("분석관이 끝났다고 적은 뒤에 새 보도가 오면 다시 켠다 (다음 분석 때 다시 확인)", () => {
    const st = koreaStatus([], b(0.1), NOW, parseChecks("w_infra=0:정상화", NOW - 86400_000));
    expect(st.w_infra).toMatchObject({ s: "on", w: 0.5, by: "auto" });
    expect(ANALYST_GUIDE.w_infra).toMatch(/아직 이어지는가/);
  });
});

describe("영상 '전쟁 직전 신호 7가지'에서 가져온 것 (11/18)", () => {
  const all = (v: "on" | "off") => Object.fromEntries(ALL_IDS.map((id) => [id, { s: v }]));
  const on = (...ids: string[]) => ({ ...all("off"), ...Object.fromEntries(ids.map((k) => [k, { s: "on" as const }])) });
  it("사이버 동시 마비는 참고 신호가 아니라 조용한 움직임으로 센다 — 항목이 늘어도 %의 기준은 그대로", () => {
    const moves = RUBRIC.find((l) => l.id === "moves")!, other = RUBRIC.find((l) => l.id === "other")!;
    expect(moves.max).toBe(19);
    expect(other.max).toBe(10);
    expect(moves.groups.flatMap((g) => g.items.map((x) => x.id))).toContain("m_cyber");
    expect(other.groups[0].items.map((x) => x.id)).not.toContain("m_cyber");
    expect(PCT_BASE).toBe(39);
    expect(scoreRubric(on("m_cyber"))).toMatchObject({ moves: 1, index: 3 });
    expect(ANALYST_GUIDE.m_cyber).toMatch(/일상적인 해킹 시도.*아니다/);
  });
  it("우크라이나 때 침공 며칠 전이었는지를 항목에 붙인다 — 보도로 확인한 넷만", async () => {
    const { UKRAINE_LEAD } = await import("../src/core/rubric.js");
    expect(UKRAINE_LEAD).toMatchObject({ m_cyber: { days: 41 }, m_logistics: { days: 27 }, m_airspace: { days: 12 }, g_evac_order: { days: 12 } });
    expect(Object.keys(UKRAINE_LEAD)).toHaveLength(4);
    const items = scoreRubric(on("m_logistics")).layers.flatMap((l) => l.groups.flatMap((g) => g.items));
    expect(items.find((x) => x.id === "m_logistics")!.lead).toEqual(UKRAINE_LEAD.m_logistics);
    expect(items.find((x) => x.id === "f_fx")!.lead).toBeUndefined();
  });
  it("최근 2주 사이 새로 켜진 것: 2주 전에 꺼져 있다가 지금 켜진 징조·움직임만 — 원래 켜져 있던 것·기록이 없는 것은 아니다", async () => {
    const { freshOf, FRESH_DAYS } = await import("../src/core/proximity.js");
    const { PRECURSOR_DATA } = await import("../src/core/precursor_data.js");
    const H = PRECURSOR_DATA.table.hyps.map((h) => h.id);
    const line = (codes: Record<string, string>) => H.map((id) => codes[id] ?? "0").join("");
    const day = (n: number) => new Date(NOW - n * 86400_000 + 9 * 3600_000).toISOString().slice(0, 10);
    const d = (n: number, codes: Record<string, string>) => ({ d: day(n), s: line(codes), i: 15, c: 3, w: 0.5, ph: 2 });
    const days = [d(20, { g_ultimatum: "2" }), d(12, { m_buildup: "2" }), d(8, { m_buildup: "2" }), d(5, { m_buildup: "2", m_logistics: "1" }), d(2, { m_buildup: "2", m_logistics: "2", m_airspace: "2" }), d(1, { m_buildup: "2", m_logistics: "2", m_airspace: "2", g_intel_warning: "?" })];
    const r = scoreRubric(on("m_buildup", "m_logistics", "m_airspace", "g_ultimatum", "a_fleet", "s_talks"));
    const f = freshOf(r, days as any, NOW);
    expect(FRESH_DAYS).toBe(14);
    expect(f.items.map((x) => x.id).sort()).toEqual(["g_ultimatum", "m_airspace", "m_logistics"]); // m_buildup 은 창의 처음부터 켜져 있었다 · a_fleet 은 기록이 없다 · s_talks 는 배경
    expect(f.items.find((x) => x.id === "m_logistics")!.since).toBe(day(5));
    expect(f.items.find((x) => x.id === "m_airspace")!.since).toBe(day(2));
    expect(f).toMatchObject({ n: 3, known: 5 });
    expect(freshOf(r, [], NOW)).toMatchObject({ n: 0, known: 0 }); // 기록이 없으면 '새로'를 말하지 않는다
  });
  it("2주 사이 5개가 연달아 켜지면 숫자가 25%에 못 미쳐도 최소 위기 — %는 위기 구간 최저값(25%)으로, 켜진 개수 그대로의 %는 이유에 (12/1)", async () => {
    const { FRESH_CRISIS } = await import("../src/core/proximity.js");
    const { PRECURSOR_DATA } = await import("../src/core/precursor_data.js");
    expect(FRESH_CRISIS).toBe(5);
    const H = PRECURSOR_DATA.table.hyps.map((h) => h.id);
    const day = (n: number) => new Date(NOW - n * 86400_000 + 9 * 3600_000).toISOString().slice(0, 10);
    const quiet = { v: 1 as const, days: [10, 7, 4, 1].map((n) => ({ d: day(n), s: H.map(() => "0").join(""), i: 15, c: 3, w: 0.5, ph: 2 })), base: {}, baseUpTo: undefined } as any;
    // 반 개짜리 다섯 — 개수로는 22%(긴장)지만 2주 전에는 모두 꺼져 있었다
    const five = parseChecks("g_ultimatum=0.5:a i_leader_threat=0.5:b i_pretext=0.5:c m_logistics=0.5:d g_attacker_evac=0.5:e", NOW);
    const p = assessProximity([], [], NOW, quiet, five);
    expect(p.fresh).toMatchObject({ n: 5 });
    // 12/1: 단계와 % 가 어긋나지 않게 — 위기면 % 도 위기 구간 최저값(25%), 켜진 수 그대로의 % 는 countIndex 에
    expect(p.index).toBe(25);
    expect(p.rubric.countIndex).toBeLessThan(25);
    expect(p.phase).toBe(3);
    expect(p.rubric.reason).toMatch(/2주 사이 꺼져 있던 신호 5개가 연달아 켜졌어요.*위기로 봐요/);
    // 넷이면 알림만(phasealert FRESH_AT), 단계는 개수대로
    const four = parseChecks("g_ultimatum=0.5:a i_leader_threat=0.5:b i_pretext=0.5:c m_logistics=0.5:d", NOW);
    expect(assessProximity([], [], NOW, quiet, four)).toMatchObject({ phase: 2 });
    // 기록이 없으면(새로 켜진 것인지 모르면) 바닥을 올리지 않는다
    expect(assessProximity([], [], NOW, undefined, five).phase).toBe(2);
  });
  it("무거운 신호는 하나만으로 단계의 바닥을 올린다 — 확인된 것만, %는 그 단계 구간 최저값으로 (12/1)", async () => {
    const { heavyOf, HEAVY } = await import("../src/core/proximity.js");
    expect(HEAVY.map((h) => h.id)).toEqual(["m_mobilization", "g_evac_order", "g_leave_now", "m_airspace"]);
    expect(heavyOf(on("m_alert_level") as any)).toBeUndefined(); // 워치콘 격상 기사 한 건으로 위기가 되지는 않는다
    expect(heavyOf(on("g_evac_order") as any)).toMatchObject({ phase: 3 });
    expect(heavyOf({ ...all("off"), g_evac_order: { s: "on", w: 0.5 } } as any)).toBeUndefined(); // 보도만·미확인은 아니다
    expect(heavyOf(on("g_evac_order", "m_mobilization") as any)).toMatchObject({ phase: 4 });
    expect(heavyOf(on("s_talks", "f_fx", "i_leader_threat") as any)).toBeUndefined(); // 흔한 신호는 묶여야 한다
    // 대사관 철수가 확인되면: 켜진 수는 18%(긴장)지만 위기
    const p = assessProximity([], [], NOW, undefined, parseChecks("g_evac_order=1:미 국무부, 주한 대사관 직원 가족 철수 명령 https://kr.usembassy.gov/x", NOW));
    expect(p.index).toBe(25); // 12/1: 위기면 % 도 위기 구간 최저값
    expect(p.rubric.countIndex).toBeLessThan(25);
    expect(p.phase).toBe(3);
    expect(p.rubric.reason).toMatch(/대사관의 철수·출국 명령이 확인됐어요 — 이 신호 하나만으로 위기으로 봐요|위기로 봐요/);
    expect(assessProximity([], [], NOW, undefined, parseChecks("g_evac_order=0.5:보도만", NOW)).phase).toBe(2);
    expect(assessProximity([], [], NOW, undefined, parseChecks("m_mobilization=1:예비군 동원령 선포", NOW)).phase).toBe(4);
  });
});
