// 고객 리포트 (2026-11-05): 결제한 사람은 대시보드를 아무 때나 보지 않는다. 단계가 바뀐 순간의 판정을 '리포트'로 얼려 두고,
// 그 알림이 날짜별로 알림함에 쌓인다. 결제 직후에는 '가입 시점 리포트' 한 장을 바로 준다(빈 화면 방지).
// 이유(사용자): 아무 때나 열어 보게 하면 "별로네"가 쌓여 환불로 간다. 4,900원이 "괜찮네"로 느껴지려면 울릴 때 확실한 한 장이 낫다.
import { updateJson, type KvStore, type Store } from "./store.js";
import { fmtRiskPct, type WarRisk } from "./warrisk.js";

export const REPORTS_KEY = "reports:list";
export const CURRENT_KEY = "reports:current";
export const MAX_REPORTS = 500;

const NAMES = ["", "평온", "긴장", "위기", "임박", "교전"] as const;

/** 단계마다 지금 할 일 — 운영자 대시보드의 '지금 할 일'과 같은 문장 */
export const PHASE_TODO: Record<number, string> = {
  1: "평소대로 지내면 됩니다.",
  2: "평소대로 지내면 됩니다. 시간이 날 때 가까운 대피소 위치만 확인해 두세요.",
  3: "비상용품(물·약·손전등·보조배터리)과 가족 연락 방법을 확인하고, 재난문자 수신을 켜 두세요.",
  4: "정부·지자체 안내를 따르고 대피소와 이동 경로를 확인하세요.",
  5: "재난문자·민방위 경보에 따라 바로 대피하세요.",
};

export interface Band { low: number; high: number; point: number }

export interface Report {
  id: string;
  at: number;
  /** change: 단계가 바뀌어 알린 것 · snapshot: 결제 시점의 현재 상황 */
  kind: "change" | "snapshot" | "demo";
  phase: number;
  phaseLabel: string;
  from?: number;
  direction?: "up" | "down";
  /** 알림함 목록 한 줄 — 무엇이 바뀌었나 */
  headline: string;
  /** 운영자 승인 전 (12/1) — 손님 알림함에 보이지 않는다. 승인하면 지운다 */
  held?: boolean;
  clash: Band;
  war: Band;
  usualClash: number;
  vsUsual: number;
  /** 사람이 읽는 확률 문장 (확률 표기 정본 fmtRiskPct) */
  odds: string;
  why: string[];
  domains: { label: string; levelLabel: string; drivers: string[] }[];
  watch: string[];
  restraints: string[];
  todo: string;
}

export type ReportSummary = Pick<Report, "id" | "at" | "kind" | "phase" | "phaseLabel" | "headline" | "direction">;

type RiskLike = Pick<WarRisk, "phase" | "phaseLabel" | "phaseReasons" | "clash30d" | "war30d" | "usual" | "vsUsual" | "domains" | "tripwires" | "restraints">;

const round1 = (x: number) => Math.round(x * 10) / 10;
const band = (b: Band): Band => ({ low: round1(b.low), high: round1(b.high), point: round1(b.point) });

/** "앞으로 30일 안 국지 충돌 약 15% (평소 약 2%의 8배) · 전면전 약 1% 미만" */
export function oddsText(w: Pick<RiskLike, "clash30d" | "war30d" | "usual" | "vsUsual">): string {
  const r = w.vsUsual ?? w.clash30d.point / w.usual.clash;
  const vs = r < 1.15 ? "평소 수준" : `평소 약 ${fmtRiskPct(w.usual.clash)}의 ${r < 10 ? +r.toFixed(1) : Math.round(r)}배`;
  return `앞으로 30일 안 국지 충돌 약 ${fmtRiskPct(w.clash30d.point)} (${vs}) · 전면전 약 ${fmtRiskPct(w.war30d.point)}`;
}

/** 판정 하나를 리포트로 얼린다 (나중에 규칙이 바뀌어도 그날 받은 내용은 그대로) */
export function reportFromRisk(w0: RiskLike, now: number, kind: Report["kind"], from?: number): Report {
  const w = { ...w0, war30d: w0.war30d ?? { low: 0, high: 0, point: 0 }, domains: w0.domains ?? [], tripwires: w0.tripwires ?? [], restraints: w0.restraints ?? [], phaseReasons: w0.phaseReasons ?? [], vsUsual: w0.vsUsual ?? w0.clash30d.point / w0.usual.clash };
  const direction = from !== undefined && from !== w.phase ? (w.phase > from ? "up" : "down") : undefined;
  const name = `${w.phase}단계 ${w.phaseLabel}`;
  const headline =
    kind === "snapshot"
      ? `가입 시점 상황: ${name}`
      : direction
        ? `${direction === "up" ? "⬆ 나빠짐" : "⬇ 좋아짐"}: ${from}단계 ${NAMES[from!] ?? ""} → ${name}`
        : `● 변화 없음: ${name}`;
  return {
    id: "",
    at: now,
    kind,
    phase: w.phase,
    phaseLabel: w.phaseLabel,
    from,
    direction,
    headline,
    clash: band(w.clash30d),
    war: band(w.war30d),
    usualClash: round1(w.usual.clash),
    vsUsual: Math.round(w.vsUsual * 10) / 10,
    odds: oddsText(w),
    why: w.phaseReasons.slice(0, 4),
    domains: w.domains.filter((d) => d.level > 0 && d.drivers.length).slice(0, 6).map((d) => ({ label: d.label, levelLabel: d.levelLabel, drivers: d.drivers.slice(0, 2).map((x) => x.split(" — ")[0]) })),
    watch: w.tripwires.slice(0, 3),
    restraints: w.restraints.slice(0, 3),
    todo: PHASE_TODO[w.phase] ?? PHASE_TODO[1],
  };
}

/** 내용이 같은지 (같은 상황을 두 장 만들지 않으려고) — 시각·번호를 뺀 핵심 */
const contentKey = (r: Report) => JSON.stringify([r.kind, r.phase, r.from, r.clash.point, r.why]);

const newId = (now: number) => `r_${now.toString(36)}_${Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("")}`;

export async function loadReports(store: Pick<Store, "getKv">): Promise<Report[]> {
  const raw = await store.getKv(REPORTS_KEY);
  return raw ? (JSON.parse(raw) as Report[]) : [];
}

/** 리포트 목록을 고칠 때는 늘 이 길로 (12/17 점검): 목록을 통째로 덮어써, 결제 순간의 쓰기가 '승인 전 숨김'을 되돌릴 수 있었다 */
const mutateReports = <R>(store: KvStore, fn: (list: Report[]) => { next?: Report[]; result: R }) => updateJson<Report[], R>(store, REPORTS_KEY, () => [], fn);

/** 목록에 한 장 더한다. 그때 화면(full)이 있으면 목록보다 먼저 저장한다 — 목록에 보이는데 화면이 없는 순간이 없게 */
async function appendReport(store: KvStore, r: Report, full?: Record<string, unknown>): Promise<Report> {
  const saved = { ...r, id: newId(r.at) };
  if (full) await saveFull(store, saved.id, full);
  return mutateReports(store, (list) => ({ next: [...list, saved].slice(-MAX_REPORTS), result: saved }));
}

// ── 대시보드 전체를 얼린다 (11/5): 리포트 목록 한 줄(요약)과 별개로, 그 순간의 대시보드 상태 전체를 따로 저장한다.
//    고객은 리포트를 열면 처음부터 보던 대시보드를 그 시각 그대로 본다. 운영자 전용(알림 기록·사용량·저장소·알림 상태)은 뺀다.
export const FULL_PREFIX = "report:full:";
const OPERATOR_ONLY = ["alerts", "usage", "storage", "phaseNotify", "setup", "deepBudget", "payHealth"];

/** buildState 결과에서 운영자 전용을 뺀 사본 */
export function freezeState(st: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(st)) if (!OPERATOR_ONLY.includes(k)) out[k] = v;
  return out;
}

export async function saveFull(store: Pick<Store, "setKv">, id: string, full: Record<string, unknown>): Promise<void> {
  await store.setKv(FULL_PREFIX + id, JSON.stringify(full));
}

export async function loadFull(store: Pick<Store, "getKv">, id: string): Promise<Record<string, unknown> | undefined> {
  const raw = await store.getKv(FULL_PREFIX + id);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
}

/** 5분마다: 지금 판정을 '현재 상황'으로 덮어 둔다 (결제 순간 첫 리포트를 무거운 계산 없이 꺼내려고) */
export async function saveCurrent(store: Pick<Store, "setKv">, w: RiskLike, now: number): Promise<void> {
  await store.setKv(CURRENT_KEY, JSON.stringify(reportFromRisk(w, now, "snapshot")));
}

/**
 * 단계 알림을 보낼 때: 그 순간의 리포트를 남긴다. 보내기가 실패해 다음 주기에 다시 보내도(최대 세 번) 같은 변화는 한 장만.
 */
export async function addChangeReport(store: KvStore, w: RiskLike, from: number, now: number, full?: Record<string, unknown>, opts?: { held?: boolean }): Promise<Report> {
  // 손님 알림용 리포트는 처음부터 숨긴 채(held) 만든다 (12/17 점검): 전에는 보이게 만든 뒤 따로 숨겨, 그 사이·숨기기 실패 때 승인 전 리포트가 손님 알림함에 보일 수 있었다.
  // 숨긴 채 만드는 리포트는 다른 리포트를 다시 쓰지 않는다 — 이미 손님에게 간 리포트를 다시 숨기는 일이 없게
  if (opts?.held) return appendReport(store, { ...reportFromRisk(w, now, "change", from), held: true }, full);
  const list = await loadReports(store);
  const last = [...list].reverse().find((r) => r.kind === "change");
  if (last && !last.held && last.from === from && last.phase === w.phase && now - last.at < 60 * 60_000) return last;
  return appendReport(store, reportFromRisk(w, now, "change", from), full);
}

/**
 * 단계는 그대로인데 손님에게 알릴 일이 있을 때(큰 사건 · 눈에 띄는 상승 · 가라앉음)의 리포트 — 목록 한 줄은 알림 제목 그대로.
 * 같은 제목이 한 시간 안에 이미 있으면 그것을 쓴다(보내기 재시도).
 */
export async function addNoteReport(store: KvStore, w: RiskLike, now: number, headline: string, direction: "up" | "down", full?: Record<string, unknown>, opts?: { held?: boolean }): Promise<Report> {
  if (opts?.held) return appendReport(store, { ...reportFromRisk(w, now, "change", w.phase), headline, direction, held: true }, full);
  const list = await loadReports(store);
  const last = [...list].reverse().find((r) => r.kind === "change" && r.headline === headline);
  if (last && !last.held && now - last.at < 60 * 60_000) return last;
  return appendReport(store, { ...reportFromRisk(w, now, "change", w.phase), headline, direction }, full);
}

/**
 * 결제 순간의 첫 리포트: 5분마다 덮어 둔 현재 상황을 한 장으로 남긴다. 직전 가입 리포트와 내용이 같으면 그것을 같이 쓴다.
 * 현재 상황이 아직 없으면(배포 직후 몇 분) undefined — 알림함은 "곧 첫 리포트가 들어옵니다"를 보여 준다.
 */
export async function snapshotForPurchase(store: KvStore, now: number, full?: Record<string, unknown>): Promise<Report | undefined> {
  const raw = await store.getKv(CURRENT_KEY);
  if (!raw) return undefined;
  const cur = { ...(JSON.parse(raw) as Report), at: now };
  // 결제할 때마다 그 순간의 리포트를 따로 남긴다. 예전에는 내용이 같으면 앞 사람의 가입 리포트를 같이 썼는데,
  // 그러면 22:14 결제에 21:43 화면이 붙는다(11/5 실제). 저장은 한 장 약 150KB — 무료 저장소 5GB 에 넉넉하다
  return appendReport(store, cur, full);
}

/** 이 구매자가 볼 수 있는 리포트: 결제 시점 리포트 + 결제 뒤에 생긴 단계 변화 리포트 (최신이 위) */
export function visibleReports(all: Report[], paidAt: number, startReportId?: string, extraIds: string[] = []): Report[] {
  return all.filter((r) => !r.held && (r.id === startReportId || extraIds.includes(r.id) || (r.kind === "change" && r.at >= paidAt))).sort((a, b) => b.at - a.at);
}

/** 운영자가 직접 보내는 테스트 알림의 리포트: 지금의 대시보드 전체. 제목 첫 글자부터 테스트임이 보이게 한다 */
export async function addTestReport(store: KvStore, w: RiskLike, now: number, full?: Record<string, unknown>, opts?: { held?: boolean }): Promise<Report> {
  const base = reportFromRisk(w, now, "change", w.phase);
  return appendReport(store, { ...base, headline: `🧪 테스트 알림 — 지금 상황: ${w.phase}단계 ${w.phaseLabel}`, ...(opts?.held ? { held: true } : {}) }, full);
}

/** 운영자 화면 확인용 예시 리포트: 지금의 대시보드 전체로, 날짜를 하루씩 앞당겨 n장. 붙인 주문에서만 보인다 (kind "demo") */
export async function addDemoReports(store: KvStore, w: RiskLike, full: Record<string, unknown>, n: number, now: number): Promise<Report[]> {
  const out: Report[] = [];
  for (let i = 0; i < n; i++) {
    const at = now - (i + 1) * 86400_000;
    const base = reportFromRisk(w, at, "change", w.phase);
    out.push(await appendReport(store, { ...base, kind: "demo", headline: `🧪 예시 알림 ${i + 1} — 목록·화면 확인용 (내용은 ${new Date(now + 9 * 3600_000).toISOString().slice(5, 10).replace("-", "/")} 상황)` }, full));
  }
  return out;
}

export const summarize = (r: Report): ReportSummary => ({ id: r.id, at: r.at, kind: r.kind, phase: r.phase, phaseLabel: r.phaseLabel, headline: r.headline, direction: r.direction });


/** 보류 리포트를 손님에게 보이게 하거나(승인) 계속 숨긴다(거절) */
export async function setReportHeld(store: KvStore, id: string, held: boolean): Promise<boolean> {
  return mutateReports(store, (list) => {
    const i = list.findIndex((x) => x.id === id);
    if (i < 0) return { result: false };
    if (!!list[i].held === held) return { result: true };
    const next = list.slice();
    const { held: _h, ...rest } = list[i];
    next[i] = held ? { ...rest, held: true } : rest;
    return { next, result: true };
  });
}


/** 승인 대기 중인 보류 리포트를 지금 상태로 다시 얼린다 (12/1: 오류를 고친 뒤 보낼 화면이 고치기 전 그대로였다). 손님에게 아직 안 간 것만 */
export async function refreezeHeld(store: KvStore, id: string, w: RiskLike, now: number, headline: string, full?: Record<string, unknown>, direction?: "up" | "down"): Promise<boolean> {
  const done = await mutateReports(store, (list) => {
    const i = list.findIndex((x) => x.id === id);
    if (i < 0 || !list[i].held) return { result: false };
    const old = list[i];
    const next = list.slice();
    next[i] = { ...reportFromRisk(w, now, old.kind, old.from), id: old.id, headline, direction: direction ?? old.direction, held: true };
    return { next, result: true };
  });
  if (done && full) await saveFull(store, id, full);
  return done;
}
