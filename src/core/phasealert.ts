// 손님 알림 (2026-11-12 사용자: 너무 자주도 너무 드물게도 안 된다 · 11/17 넷으로 넓힘: "지금 기준은 몇 년에 한 번만 울린다 — 그 전에는 못 받는다"):
//   ① 단계가 바뀔 때  ② 같은 긴장 단계 안에서 실제 징조·조용한 움직임이 나타날 때
//   ③ 큰 사건(북한 발사·포격·핵실험)이 확인됐을 때 — 단계가 그대로여도 '그대로'라고 알린다 (하루 한 번)
//   ④ 앱의 % 가 아침 판정보다 눈에 띄게 올라 30분 이어질 때 (배경만 늘어난 것은 제외 — 스레드 홍보와 같은 기준)
//   마무리 원칙 (11/17 사용자: "올라갔다고 알렸으면 내려갔을 때도 알려야 한다 — 안 알려 주면 계속 불안해야 한다"):
//   ①·②·④ 는 가라앉아 6시간 이어지면 '가라앉았어요'를 조용한 알림으로 한 번 보낸다(하루 한도와 상관없이). ③ 은 그 순간에 끝나는 일이라 알림 안에 '단계는 그대로'를 넣는다.
//   (주간 요약은 넣었다가 같은 날 껐다 — DIGEST_ON)
// 아래는 11/3 에 '단계가 바뀔 때만'으로 정한 이유 — 지금도 유효하다:
// 알림은 '전쟁 위험 단계가 실제로 바뀌었을 때'만 (2026-11-03)
// 그동안 휴대폰으로 간 것은 거의 심층 분석 보고서였다(10/31~11/3 다섯 번, 모두 '2단계·국지 충돌 4~5%'로 같은 결론) —
// '사람들의 불안 경계'처럼 오래 이어지는 상태가 24시간마다 심층 분석을 다시 깨웠고, 실행마다 알림을 보냈다.
// 확률 숫자(약 4%)는 영역 압력에 따라 하루에도 3.4 → 3.6 → 3.8 처럼 조금씩 흔들리고, 반올림 경계(3.5%)에서 3%↔4%로 깜빡이므로 알림 기준으로 쓰지 않는다.
// 단계는 드물게 바뀌고 바뀌면 범위가 크게 뛴다(2단계 2~4% → 3단계 8~25%).
// 실제 사건(발사 속보·민방위 경보·철수 권고)은 단계와 상관없이 지금처럼 바로 알린다 (policy.ts).
// ── 12/17 점검 뒤 바뀐 뼈대 ──
// ① 기억(risk:phase_notify)은 '손님이 실제로 들은 것'만 적는다. 승인 요청을 낸 것만으로는 단계·징조·상승·하루 횟수가 바뀌지 않고, [손님에게 보내기]로 실제로 나간 뒤에만 바뀐다.
//    전에는 요청을 낼 때 바꿔, [보내지 않기]를 눌러도 시스템은 그 단계를 믿었다 — 손님이 본 적 없는 '3단계'에서 '좋아짐' 요청이 나오고, 그 단계가 오늘의 판정·새 손님 첫 리포트가 됐다.
// ② 손님에게 가는 길은 decideApproval 하나뿐이다 (테스트·정정도 승인 요청으로 간다). 보내기 전에 '보내는 중'으로 먼저 표시해 두 번 눌러도 한 번만 나간다.
// ③ 요청은 낡으면 닫힌다: 계산값이 그 단계를 벗어나면 바로, 아니면 하루 뒤. 운영자가 못 보면 15분·1시간·3시간 뒤 다시 알린다.
import { buildEvent, foldOverlapping } from "./correlate.js";
import { briefEvent } from "./brief.js";
import { MOVES_AT, RUBRIC_VERSION, SIGNS_AT } from "./rubric.js";
import { refreezeHeld, setReportHeld, addChangeReport, addNoteReport, addTestReport } from "./reports.js";
import { OFFICIAL_KEY, OFFICIAL_PREV_KEY, applyOfficial, makeOfficial, type Official } from "./official.js";
import { postable, riseOf, RISE_HOLD_MS } from "./threads.js";
import type { CrisisEvent } from "./types.js";
import type { Phase, WarRisk } from "./warrisk.js";
import { fmtRiskPct } from "./warrisk.js";
import { updateJson, type Store } from "./store.js";
import { sendPush, type PushEnv, type PushResult } from "./notify.js";
import { pushBody, situationFromRecords } from "./pushtext.js";

/** 올라간 단계는 이만큼 이어져야 알린다 (5분 주기 두 번 — 한 번 튄 값으로 울리지 않게). 사건 자체는 사건 알림이 바로 간다 */
export const UP_CONFIRM_CHECKS = 2;
/** 내려간 단계는 이만큼 이어져야 알린다 (오르내림 반복 방지) */
export const DOWN_HOLD_MS = 6 * 3600_000;
/** 하루 최대 알림 수 (안전장치) — 위기(3단계) 이상으로 오르는 알림은 이 한도와 상관없이 보낸다. 손님에게 실제로 보낸 것과 승인을 기다리는 것을 함께 센다 */
export const PHASE_ALERTS_PER_DAY = 3;
/** '긴장 안에서 실제 징조가 나타남'·'눈에 띄는 상승'은 한 번 물어본 뒤 이만큼 간격을 둔다 (켜졌다 꺼졌다 할 때 되풀이하지 않게) */
export const SUB_GAP_MS = 12 * 3600_000;
/** 주간 요약은 꺼 둔다 (11/12 사용자: 엄청 정확한 것도 아닌데 매주 알림이 오면 귀찮고 신빙성만 떨어져 환불하고 싶어질 수 있다) — 코드는 남겨 두고 이 값으로만 켠다 */
export const DIGEST_ON = false;
/** 주간 요약(꺼져 있음): 월요일 오전 9시(한국 시간). 변화가 없어도 '살아 있다'는 것과 지난주 대비를 알린다. 직전 24시간 안에 다른 알림이 갔으면 건너뛴다 */
export const DIGEST_DOW = 1, DIGEST_HOUR = 9;

export interface PhaseNotifyState {
  /** 손님이 마지막으로 들은 단계 (처음에는 처음 본 단계). 승인 요청만으로는 바뀌지 않는다 — 손님에게 실제로 보낸 뒤에만 */
  phase: Phase;
  at: number;
  /** 계산값이 손님이 아는 단계와 달라 확인 중인 단계 */
  pending?: { phase: Phase; since: number; seen: number };
  /** 이 단계로 바뀌었다는 승인 요청을 이미 냈다 — 대기 중이거나 운영자가 보내지 않기로 했다. 계산값이 이 단계에 머무는 동안은 다시 묻지 않는다 */
  asked?: { phase: Phase; at: number; id: string };
  /** 한국 날짜 → 그날 손님에게 실제로 보낸 알림 수 */
  sent?: Record<string, number>;
  /** 2단계(긴장) 안에서 '실제 징조·움직임이 나타났다'고 손님에게 알렸나 (배경만으로 긴장일 때와 구분 — 11/12) */
  sub?: boolean;
  subSeen?: number;
  /** ② 를 마지막으로 물어본(또는 보낸) 시각 — 12시간 간격 */
  subAt?: number;
  /** 마지막으로 손님에게 알림을 보낸 시각 · 주간 요약을 보낸 주(그 주 월요일 날짜) */
  lastSentAt?: number;
  digest?: string;
  /** ② 를 알린 뒤 징조가 사라진 것을 처음 본 시각 — 6시간 이어지면 '가라앉았어요' */
  subOff?: number;
  /** ④ 눈에 띄는 상승: 오른 것을 처음 본 시각 · 손님에게 알린 뒤에는 그때의 기준(아침 %)과 시각 · 가라앉은 것을 처음 본 시각 · 마지막으로 물어본 시각 */
  riseSeen?: number;
  rise?: { base: number; at: number };
  riseOff?: number;
  riseAskAt?: number;
  /** ③ 큰 사건: 날짜(한국), 그날 승인 요청을 낸 사건 id, 그날 손님에게 실제로 보낸 수 */
  evDay?: string;
  evIds?: string[];
  evSent?: number;
}
/** ④ 를 알린 뒤 이만큼 지나도 가라앉지 않으면 그 수준을 새 평소로 보고 기억을 지운다 (다음 상승을 다시 알릴 수 있게) */
export const RISE_FORGET_MS = 7 * 86400_000;
/** ④ 의 '가라앉음': 알릴 때의 기준(아침 %)에서 이 안으로 돌아오면 */
export const RISE_BACK_PTS = 2;
/** ③ 큰 사건 알림은 하루에 이만큼 (보낸 것 + 승인을 기다리는 것) */
export const EVENT_ALERTS_PER_DAY = 1;

/** 손님에게 실제로 보냈을 때 기억에 반영할 것 — 승인 요청에 함께 적어 두었다가 decideApproval 이 보낸 뒤에 적용한다 */
export type Effect =
  | { kind: "phase"; phase: Phase; from: Phase; sub: boolean }
  | { kind: "sub"; on: boolean }
  | { kind: "rise"; on: boolean; base?: number; /** 마무리 요청이 닫혔을 때 되돌릴 '알린 시각' */ since?: number }
  | { kind: "event"; eventId: string; headline?: string; unconfirmed?: boolean }
  | { kind: "digest" }
  | { kind: "test" }
  | { kind: "note" };

type Judged = Pick<WarRisk, "phase" | "phaseLabel" | "clash30d" | "usual" | "phaseReasons" | "tripwires"> & { vsUsual?: number; proximity?: WarRisk["proximity"] };
/** 긴장(2단계)이 배경 때문만이 아니라 실제 징조(3개 이상)나 조용한 움직임(3개 이상) 때문인가 */
/** 2주 사이 새로 켜진 징조·움직임이 이만큼이면 (지금 켜진 수가 3개에 못 미쳐도) 실제 징조가 나타난 것으로 본다 — 전쟁 직전은 빠르게 연달아 켜진다 (11/18) */
export const FRESH_AT = 3;
export const realSigns = (w: Judged) => { const r = w.proximity?.rubric; return !!r && (r.signs >= SIGNS_AT[2] || r.moves >= MOVES_AT.watch || (w.proximity?.fresh?.n ?? 0) >= FRESH_AT); };

export interface PhaseMessage {
  title: string;
  body: string;
  priority: number;
  direction: "up" | "down";
  /** 단계가 바뀐 것이 아닌 알림(②③④와 마무리)은 리포트 목록에 이 제목 그대로 남긴다 */
  note?: boolean;
}
export interface Decision { state: PhaseNotifyState; message?: PhaseMessage; effect?: Effect }

const NAMES = ["", "평온", "긴장", "위기", "임박", "교전"] as const;
const kstDay = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
/** 오늘 한도를 다 썼나 — 손님에게 실제로 보낸 수 + 승인을 기다리는 수(open) */
const capped = (s: PhaseNotifyState, now: number, open = 0) => (s.sent?.[kstDay(now)] ?? 0) + open >= PHASE_ALERTS_PER_DAY;

type DecideOpts = { dashboardUrl?: string; clashAgo?: number; agoAt?: number; agoLabel?: string; /** 오늘 승인을 기다리는 손님 알림 수 */ open?: number; /** 새로 낼 승인 요청의 id */ askId?: string };

/**
 * 지금 계산값(w)과 '손님이 아는 것'(prev)을 견주어 물어볼 것이 있는지 정한다. 돌려주는 state 는 '물어봤다'는 표시까지만 담는다 —
 * 손님이 아는 단계(phase)·알린 징조(sub)·하루 횟수(sent)는 여기서 바꾸지 않고, 실제로 보낸 뒤 applyEffect 가 바꾼다.
 */
export function decidePhaseAlert(prev: PhaseNotifyState | undefined, w: Judged, now: number, opts?: DecideOpts): Decision {
  // 처음: 지금 단계를 기억만 한다 (배포하자마자 '바뀜' 알림이 나가지 않게)
  if (!prev) return { state: { phase: w.phase, at: now } };
  const base: PhaseNotifyState = { ...prev, sent: { ...(prev.sent ?? {}) } };
  const sub = realSigns(w);
  const full = capped(prev, now, opts?.open);
  if (w.phase === prev.phase) {
    // 계산값이 손님이 아는 단계와 같다 — 확인 대기와 '이미 물어봄' 표시를 지운다 (기다리던 요청은 sweepApprovals 가 닫는다)
    const { pending: _p, asked: _a, ...rest } = base;
    // 같은 2단계 안에서: 배경만으로 긴장이다가 실제 징조·움직임이 나타나면 한 번 묻는다 (두 번 확인, 12시간 간격). 한도에 걸리면 기다린다
    if (w.phase === 2 && sub && !prev.sub) {
      const seen = (prev.subSeen ?? 0) + 1;
      if (seen < UP_CONFIRM_CHECKS || (prev.subAt !== undefined && now - prev.subAt < SUB_GAP_MS) || full) return { state: { ...rest, subSeen: seen } };
      return { state: { ...rest, subSeen: undefined, subAt: now }, message: subMessage(w, opts), effect: { kind: "sub", on: true } };
    }
    // 마무리: ② 를 손님에게 알린 뒤 징조가 사라져 6시간 이어지면 한 번 묻는다 (하루 한도와 상관없이 — 안심시키는 소식이 막히면 안 된다)
    if (w.phase === 2 && prev.sub && !sub) {
      const since = prev.subOff ?? now;
      if (now - since < DOWN_HOLD_MS) return { state: { ...rest, subOff: since, subSeen: undefined } };
      return { state: { ...rest, sub: false, subOff: undefined, subSeen: undefined }, message: calmMessage(w, "실제 징조가 가라앉았어요", "앞서 알려 드린 징조·움직임이 6시간 넘게 보이지 않아요.", opts), effect: { kind: "sub", on: false } };
    }
    return { state: { ...rest, sub: w.phase === 2 ? !!prev.sub && sub : sub, subSeen: undefined, subOff: undefined } };
  }
  const up = w.phase > prev.phase;
  // 이미 이 단계로 물어봤다(대기 중이거나 보내지 않기로 함): 계산값이 그대로인 동안 다시 묻지 않는다
  if (prev.asked && prev.asked.phase === w.phase) { const { pending: _p, ...rest } = base; return { state: rest }; }
  // 다른 단계로 물어본 것이 있었다면 계산값이 그 단계를 벗어난 것이다 — 표시를 지운다 (그 요청은 sweepApprovals 가 '상황이 바뀜'으로 닫는다)
  const { asked: _a, ...kept } = base;
  const pending = prev.pending && prev.pending.phase === w.phase ? { ...prev.pending, seen: prev.pending.seen + 1 } : { phase: w.phase, since: now, seen: 1 };
  const confirmed = up ? pending.seen >= UP_CONFIRM_CHECKS : now - pending.since >= DOWN_HOLD_MS;
  if (!confirmed) return { state: { ...kept, pending } };
  // 하루 한도 — 위기(3단계) 이상으로 오르는 것은 한도와 상관없이 묻는다. 한도에 걸리면 손님이 아는 단계를 그대로 두고 기다린다
  if (full && !(up && w.phase >= 3)) return { state: { ...kept, pending } };
  const { pending: _p, ...rest } = kept;
  return { state: { ...rest, asked: { phase: w.phase, at: now, id: opts?.askId ?? "" } }, message: phaseMessage(prev.phase, w, up, opts), effect: { kind: "phase", phase: w.phase, from: prev.phase, sub } };
}

/** 손님에게 실제로 보낸 뒤: 그 알림이 뜻하는 것을 기억에 반영한다 (하루 횟수·마지막으로 보낸 시각도 여기서만 센다) */
export function applyEffect(s: PhaseNotifyState, e: Effect | undefined, now: number): PhaseNotifyState {
  const day = kstDay(now);
  const sent = Object.fromEntries(Object.entries(s.sent ?? {}).filter(([d]) => d >= kstDay(now - 7 * 86400_000)));
  const counted = (n: PhaseNotifyState): PhaseNotifyState => ({ ...n, sent: { ...sent, [day]: (sent[day] ?? 0) + 1 }, lastSentAt: now });
  switch (e?.kind) {
    case "phase": {
      const { pending: _p, asked: _a, subSeen: _s, subOff: _o, ...rest } = s;
      return counted({ ...rest, phase: e.phase, at: now, sub: e.sub });
    }
    case "sub":
      // 마무리(가라앉음)는 하루 한도에 세지 않는다
      return e.on ? counted({ ...s, sub: true, subAt: now, subSeen: undefined, subOff: undefined }) : { ...s, sub: false, subOff: undefined, lastSentAt: now };
    case "rise":
      return e.on ? counted({ ...s, rise: { base: e.base ?? 0, at: now }, riseSeen: undefined, riseOff: undefined }) : { ...s, rise: undefined, riseOff: undefined, lastSentAt: now };
    case "event":
      return { ...s, evDay: day, evIds: s.evDay === day ? s.evIds : [], evSent: (s.evDay === day ? s.evSent ?? 0 : 0) + 1, lastSentAt: now };
    case "digest":
      return { ...s, lastSentAt: now };
    default:
      return s; // 테스트·정정은 기억을 바꾸지 않는다
  }
}

const counts = (w: Judged) => { const r = w.proximity?.rubric; return r ? `전쟁 전 징조 9개 중 ${r.signs}개 · 조용한 움직임 ${r.moves}개 · 불안한 배경 ${r.context}개` : `30일 안 국지 충돌 약 ${fmtRiskPct(w.clash30d.point)}`; };
const pctOf = (w: Judged) => (w.proximity ? ` ${w.proximity.index}%` : "");

/** 같은 긴장 단계 안에서 실제 징조·움직임이 나타났을 때 */
export function subMessage(w: Judged, opts?: { dashboardUrl?: string }): PhaseMessage {
  const r = w.proximity!.rubric;
  const fr = w.proximity!.fresh;
  const fast = r.signs < SIGNS_AT[2] && r.moves < MOVES_AT.watch && fr && fr.n >= FRESH_AT;
  const what = fast ? `최근 2주 사이 꺼져 있던 신호 ${fr!.n}개가 새로 켜졌어요: ${fr!.items.slice(0, 3).map((x) => x.ko).join(", ")}.` : r.surprise ? `뉴스의 징조는 적은데 사람·돈·군의 측정값 ${r.moves}개가 함께 움직였어요 (기습 주의).` : `전쟁 전 징조가 9개 중 ${r.signs}개로 늘었어요.`;
  return { title: `2단계 긴장${pctOf(w)} · 실제 징조가 나타남`, body: [what, counts(w), opts?.dashboardUrl ? `대시보드 : ${opts.dashboardUrl}` : ""].filter(Boolean).join("\n"), priority: 3, direction: "up", note: true };
}

/** 마무리 알림: 조용하게(우선순위 2) — 무엇이 가라앉았는지와 지금 숫자 */
export function calmMessage(w: Judged, what: string, why: string, opts?: { dashboardUrl?: string }): PhaseMessage {
  return { title: `${w.phase}단계 ${w.phaseLabel}${pctOf(w)} · ${what}`, body: [why, counts(w), opts?.dashboardUrl ? `대시보드 : ${opts.dashboardUrl}` : ""].filter(Boolean).join("\n"), priority: 2, direction: "down", note: true };
}

type Prox = NonNullable<WarRisk["proximity"]>;
/** ④ 의 알림 문구 (decideRise 와 '다시 만들기'가 같이 쓴다) */
export function riseMessage(w: Judged, base: number, added: string[], opts?: { dashboardUrl?: string }): PhaseMessage {
  const names = added.slice(0, 2).map((k) => `'${k.split(" (")[0]}'`).join(", ") + (added.length > 2 ? ` 등 ${added.length}개` : "");
  return { title: `${w.phase}단계 ${w.phaseLabel} ${w.proximity!.index}% · 오늘 아침 ${base}%에서 올랐어요`, body: [`${names} 항목이 새로 켜졌어요. 단계는 그대로 ${w.phase}단계예요.`, counts(w), "가라앉으면 다시 알려 드려요.", opts?.dashboardUrl ? `대시보드 : ${opts.dashboardUrl}` : ""].filter(Boolean).join("\n"), priority: 3, direction: "up", note: true };
}
/**
 * ④ 눈에 띄는 상승과 그 마무리. 단계 알림·징조 알림이 이번에 나가지 않을 때만 부른다.
 * 오름: 지금 % 가 아침 판정보다 5%p 넘게 높고 징조·움직임이 새로 켜져(잡음 제외) 30분 이어짐. 가라앉음: 손님에게 알릴 때의 기준 + 2%p 안으로 돌아와 6시간 이어짐.
 * openUp: 승인을 기다리는 다른 '나빠짐' 알림이 있다 — 같은 일을 두 번 묻지 않는다.
 */
export function decideRise(prev: PhaseNotifyState, w: Judged, morning: Prox | undefined, now: number, opts?: { dashboardUrl?: string; open?: number; openUp?: boolean }): Decision {
  const idx = w.proximity?.index;
  if (idx === undefined) return { state: prev };
  if (prev.rise) {
    if (now - prev.rise.at > RISE_FORGET_MS) return { state: { ...prev, rise: undefined, riseOff: undefined } };
    if (idx > prev.rise.base + RISE_BACK_PTS) return { state: { ...prev, riseOff: undefined } };
    const since = prev.riseOff ?? now;
    if (now - since < DOWN_HOLD_MS) return { state: { ...prev, riseOff: since } };
    return { state: { ...prev, rise: undefined, riseOff: undefined, riseSeen: undefined }, message: calmMessage(w, "평소 수준으로 돌아왔어요", `앞서 올랐다고 알려 드린 숫자가 ${idx}%로 내려와 6시간 넘게 이어졌어요.`, opts), effect: { kind: "rise", on: false, base: prev.rise.base, since: prev.rise.at } };
  }
  const r = riseOf(w.proximity, morning);
  if (!r.up) return { state: prev.riseSeen === undefined ? prev : { ...prev, riseSeen: undefined } };
  const since = prev.riseSeen ?? now;
  const hold: Decision = { state: { ...prev, riseSeen: since } };
  if (now - since < RISE_HOLD_MS) return hold;
  // 방금(6시간 안) 손님에게 다른 알림이 갔거나, 승인을 기다리는 '나빠짐' 알림이 있거나, 물어본 지 12시간이 안 됐으면 같은 일을 두 번 묻지 않는다
  if (prev.lastSentAt !== undefined && now - prev.lastSentAt < DOWN_HOLD_MS) return hold;
  if (opts?.openUp || (prev.riseAskAt !== undefined && now - prev.riseAskAt < SUB_GAP_MS)) return hold;
  if (capped(prev, now, opts?.open)) return hold;
  const base = morning!.rubric?.index ?? morning!.index;
  return { state: { ...prev, riseSeen: since, riseAskAt: now }, message: riseMessage(w, base, r.added, opts), effect: { kind: "rise", on: true, base } };
}

/** ③ 의 알림 문구. told: 손님이 아는 단계 · rising: 더 높은 단계를 확인 중이거나 승인을 기다리는 중 */
export function eventMessage(w: Judged, headline: string, unconfirmed: boolean, told: Phase, rising: boolean, opts?: { dashboardUrl?: string }): PhaseMessage {
  const line = rising ? `전쟁 위험 단계를 다시 확인하는 중이에요 — 바뀌면 바로 알려 드려요.` : `전쟁 위험 단계는 그대로 ${told}단계 ${NAMES[told]}예요.`;
  return {
    title: `${headline}${unconfirmed ? " (속보·확인 중)" : ""} · ${rising ? "단계 확인 중" : `단계는 그대로 ${told}단계`}`,
    body: [line, counts(w), opts?.dashboardUrl ? `대시보드 : ${opts.dashboardUrl}` : ""].filter(Boolean).join("\n"),
    priority: 3, direction: "up", note: true,
  };
}
const risingOf = (s: PhaseNotifyState) => (!!s.pending && s.pending.phase > s.phase) || (!!s.asked && s.asked.phase > s.phase);

/**
 * ③ 큰 사건: 운영자 사건 알림이 나간 북한 발사·포격·핵실험 가운데 하나 (훈련·정정·미확인 제외 — 스레드에 올리는 것과 같은 기준). 하루 한 번.
 * '하루 한 번'은 손님에게 보낸 것과 승인을 기다리는 것만 센다 — 잘못 잡힌 사건을 [보내지 않기]로 닫은 날에도 진짜 사건은 다시 묻는다. 같은 사건은 두 번 묻지 않는다.
 */
export function decideEvent(prev: PhaseNotifyState, w: Judged, report: { alerts: { eventId: string; kind: string; sent: boolean }[]; events: CrisisEvent[] }, now: number, opts?: { dashboardUrl?: string; openEvents?: number }): Decision & { eventId?: string } {
  const sentIds = new Set(report.alerts.filter((a) => a.sent && (a.kind === "new" || a.kind === "upgrade")).map((a) => a.eventId));
  const day = kstDay(now), asked = prev.evDay === day ? prev.evIds ?? [] : [], sentToday = prev.evDay === day ? prev.evSent ?? 0 : 0;
  if (!sentIds.size || sentToday + (opts?.openEvents ?? 0) >= EVENT_ALERTS_PER_DAY) return { state: prev };
  const pick = report.events.filter((e) => sentIds.has(e.id) && !asked.includes(e.id)).map((e) => ({ e, p: postable(e) })).filter((x) => x.p.ok).sort((a, b) => b.e.severity - a.e.severity)[0];
  if (!pick) return { state: prev };
  // 단계가 막 오르는 중이면(확인 대기·승인 대기) 단계 알림이 따로 간다 — 여기서는 '확인 중'이라고만 적는다. 아니면 손님이 아는 단계를 적는다
  const message = eventMessage(w, pick.p.headline ?? "", !!pick.p.unconfirmed, prev.phase, risingOf(prev), opts);
  return { state: { ...prev, evDay: day, evIds: [...asked, pick.e.id], evSent: sentToday }, message, eventId: pick.e.id, effect: { kind: "event", eventId: pick.e.id, headline: pick.p.headline, unconfirmed: !!pick.p.unconfirmed } };
}

/** 주간 요약: 변화가 없어도 한 번 */
export function digestMessage(w: Judged, opts?: { dashboardUrl?: string }): PhaseMessage {
  const d7 = w.proximity?.vs.d7;
  const vs = d7 === undefined ? "지난주 기록은 아직 없어요." : d7 === 0 ? "지난주와 같아요." : `지난주보다 ${Math.abs(d7)}%p ${d7 > 0 ? "높아졌어요" : "낮아졌어요"}.`;
  return { title: `주간 요약 · ${w.phase}단계 ${w.phaseLabel}${pctOf(w)}`, body: [vs, counts(w), opts?.dashboardUrl ? `대시보드 : ${opts.dashboardUrl}` : ""].filter(Boolean).join("\n"), priority: 2, direction: "down" };
}

/** 이번 주 월요일(한국 날짜) — 주간 요약을 보낼 때가 됐으면 그 날짜 */
export function digestDue(state: PhaseNotifyState, now: number, on: boolean = DIGEST_ON): string | undefined {
  if (!on) return undefined;
  const k = new Date(now + 9 * 3600_000);
  if (k.getUTCDay() !== DIGEST_DOW || k.getUTCHours() < DIGEST_HOUR) return undefined;
  const monday = k.toISOString().slice(0, 10);
  return state.digest === monday ? undefined : monday;
}

export function phaseMessage(from: Phase, w: Judged, up: boolean, opts?: { dashboardUrl?: string; clashAgo?: number; agoAt?: number; agoLabel?: string }): PhaseMessage {
  const ratio = w.vsUsual ?? w.clash30d.point / w.usual.clash;
  const times = ratio < 1.15 ? "평소 수준" : `평소의 ${ratio < 10 ? (Math.abs(ratio - Math.round(ratio)) < 0.05 ? Math.round(ratio) : ratio.toFixed(1)) : Math.round(ratio)}배`;
  // 제목은 중요한 것부터: 지금 단계 · 이전 → 지금 확률 · 방향 (예: "3단계 위기 (3.8% → 15%) 나빠짐 · 2단계 긴장에서")
  const pct1 = (x: number) => (x >= 10 ? Math.round(x) : +x.toFixed(1)) + "%";
  const nums = opts?.clashAgo !== undefined ? `${pct1(opts.clashAgo)} → ${pct1(w.clash30d.point)}` : `약 ${fmtRiskPct(w.clash30d.point)}`;
  // 화면과 같은 숫자를 쓴다 (12/1 사용자: '2단계 긴장 (3% → 3%)'는 화면의 15% 와 달라 헷갈렸다 — 30일 충돌 확률이 아니라 화면의 % 를 제목에)
  const title = w.proximity ? `${w.phase}단계 ${w.phaseLabel}${pctOf(w)} ${up ? "나빠짐" : "좋아짐"} · ${from}단계 ${NAMES[from]}에서` : `${w.phase}단계 ${w.phaseLabel} (${nums}) ${up ? "나빠짐" : "좋아짐"} · ${from}단계 ${NAMES[from]}에서`;
  const what = w.phaseReasons.length ? w.phaseReasons[0] : up ? "전쟁 위험 단계가 올라갔습니다." : "6시간 넘게 낮은 단계가 이어졌습니다.";
  const extra = [
    `평소 약 ${fmtRiskPct(w.usual.clash)}의 ${times.replace("평소의 ", "")}`,
    up && w.tripwires.length ? `다음에 볼 것: ${w.tripwires[0]}` : "",
  ];
  const body = pushBody({ label: `${w.phase}단계 ${w.phaseLabel}`, clash: w.clash30d.point, clashAgo: opts?.clashAgo, agoAt: opts?.agoAt, agoLabel: opts?.agoLabel, phase: w.phase, phaseAgo: from }, what, opts?.dashboardUrl, extra);
  return { title, body, priority: up ? (w.phase >= 4 ? 5 : w.phase >= 3 ? 4 : 3) : 2, direction: up ? "up" : "down" };
}

export const PHASE_STATE_KEY = "risk:phase_notify";
type Stored = PhaseNotifyState & { rule?: number };
type AlertEnv = PushEnv & { DASHBOARD_URL?: string };

/** 기억을 고칠 때는 늘 이 길로 — 5분 판정과 운영자의 승인·정정이 서로 덮어쓰지 않게 */
const mutateState = <R>(store: Store, fn: (cur: Stored | undefined) => { next?: Stored; result: R }) =>
  updateJson<Stored | undefined, R>(store, PHASE_STATE_KEY, () => undefined, fn);
/** 5분 판정의 쓰기: 읽은 뒤로 아무도 안 바꿨을 때만 쓴다. 바뀌었으면 false — 이번 바퀴는 물러나고 다음 5분에 새 기억으로 다시 판단한다 */
async function commitState(store: Store, raw: string | undefined, next: Stored): Promise<boolean> {
  const s = JSON.stringify(next);
  if (s === raw) return true;
  return store.casKv(PHASE_STATE_KEY, raw, s);
}

// ── 손님 알림 승인 (2026-12-01 사용자: "앞으로는 알림 보내기 전에 나한테 허락받고. 운영자 쪽에 보내도 될지 알림이 오면 허락 버튼 누르면 보내지게") ──
// 12/1 소방청 산불 '국가동원령'이 전쟁 동원령으로 읽혀 손님에게 '4단계 임박'이 바로 나갔다. 이제 손님 알림은 ① 리포트를 숨긴 채 얼려 두고
// ② 운영자에게 '보낼까요?' 알림을 보내고 ③ 운영자 알림 목록의 [손님에게 보내기]를 눌러야 손님에게 간다. [보내지 않기]면 끝.
export const APPROVALS_KEY = "alert:approvals";
/** 요청은 이만큼 지나면 닫힌다 — 하루 전 문구를 그대로 보내는 일이 없게. 상황이 그대로면 새 숫자로 다시 묻는다 */
export const APPROVAL_TTL_MS = 24 * 3600_000;
/** 운영자가 처리하지 않으면 이만큼 지날 때마다 다시 알린다 (가라앉았다는 조용한 소식은 마지막 한 번만) */
export const REMIND_AFTER_MS = [15 * 60_000, 60 * 60_000, 3 * 3600_000];
/** '보내는 중'이 이만큼 이어지면 끊긴 것으로 보고 다시 누를 수 있게 한다 */
export const SENDING_STALE_MS = 3 * 60_000;
export interface Delivery { paid: { sent: number; failed: number }; owner: { sent: number; failed: number }; skipped: number }
export interface Approval {
  id: string; at: number; title: string; body: string; priority: number; url?: string; reportId?: string; eventId: string;
  /** pending 대기 · sending 보내는 중 · sent 손님에게 보냄 · rejected 보내지 않기로 함 · expired 낡아서 닫힘 */
  status: "pending" | "sending" | "sent" | "rejected" | "expired";
  decidedAt?: number; ok?: boolean;
  /** 손님에게 보낸 뒤 기억(risk:phase_notify)에 반영할 것 */
  effect?: Effect;
  /** 닫힌 까닭 (expired) · 마지막 보내기 실패 */
  why?: string; lastError?: string;
  /** 운영자에게 승인 요청 알림이 실제로 간 시각 · 다시 알린 횟수 · 지금 상태로 다시 만든 시각 */
  notifiedAt?: number; reminders?: number; rebuiltAt?: number;
  /** 누가 처리했나 — app: 운영자 앱의 버튼, api: 그 밖의 호출 */
  by?: string;
  /** 손님 기기 몇 대에 갔나 */
  delivery?: Delivery;
  claimAt?: number; committed?: boolean; stuckTold?: boolean;
}
const STATUS_KO: Record<Approval["status"], string> = { pending: "대기", sending: "보내는 중", sent: "보냄", rejected: "보내지 않음", expired: "닫힘" };
export const loadApprovals = async (store: Pick<Store, "getKv">): Promise<Approval[]> => { try { return JSON.parse((await store.getKv(APPROVALS_KEY)) ?? "[]") as Approval[]; } catch { return []; } };
/** 승인 목록을 고칠 때는 늘 이 길로 — 보내는 사이 생긴 새 요청이나 다른 결정이 덮여 사라지지 않게 */
const mutateApprovals = <R>(store: Store, fn: (list: Approval[]) => { next?: Approval[]; result: R }) => updateJson<Approval[], R>(store, APPROVALS_KEY, () => [], fn);
const patchApproval = (store: Store, id: string, p: Partial<Approval>) => mutateApprovals<Approval | undefined>(store, (list) => {
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return { result: undefined };
  const next = list.slice();
  next[i] = { ...list[i], ...p };
  return { next, result: next[i] };
});
/** 같은 1/1000초에 두 요청이 생겨도 겹치지 않는 번호 */
export const newApprovalId = (now: number) => `ap_${now.toString(36)}_${Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("")}`;
/** 요청의 종류 — 효과가 없는 옛 요청은 번호 앞머리로 짐작한다 */
export const familyOf = (a: Pick<Approval, "effect" | "eventId">): Effect["kind"] => a.effect?.kind ?? (a.eventId.startsWith("phase:") ? "phase" : a.eventId.startsWith("cust:") ? "event" : "note");
const isOpen = (a: Approval) => a.status === "pending" || a.status === "sending";
/** 하루 한도에 세는 요청: 단계 변화 · 징조가 나타남 · 눈에 띄는 상승 (마무리·사건·테스트는 세지 않는다) */
const countsToCap = (a: Approval) => !!a.effect && (a.effect.kind === "phase" || ((a.effect.kind === "sub" || a.effect.kind === "rise") && a.effect.on));
const ageKo = (ms: number) => (ms < 3600_000 ? `${Math.max(1, Math.round(ms / 60_000))}분` : `${Math.round(ms / 3600_000)}시간`);
const opsUrl = (env: AlertEnv) => (env.DASHBOARD_URL ? `${env.DASHBOARD_URL}/ops/app` : undefined);

/** 요청을 목록에 올린다. 같은 종류의 옛 대기 요청은 닫는다 — 두 장이 함께 떠 옛 것을 보내는 일이 없게 (사건은 같은 사건만, 테스트·정정은 닫지 않는다) */
async function fileApproval(store: Store, a: Omit<Approval, "at" | "status">, now: number): Promise<Approval> {
  const rec: Approval = { ...a, at: now, status: "pending" };
  const fam = familyOf(rec);
  return mutateApprovals(store, (list) => {
    const same = (x: Approval) => x.status === "pending" && familyOf(x) === fam && (fam === "phase" || fam === "sub" || fam === "rise" || fam === "digest" || (fam === "event" && x.eventId === rec.eventId));
    const next = list.map((x) => (same(x) ? { ...x, status: "expired" as const, decidedAt: now, why: "새 요청으로 바뀌었어요" } : x));
    next.push(rec);
    // 처리 전인 것은 모두, 처리된 것은 최근 60건만 남긴다
    const closed = new Set(next.filter((x) => !isOpen(x)).slice(-60));
    return { next: next.filter((x) => isOpen(x) || closed.has(x)), result: rec };
  });
}

/** 운영자에게 '보낼까요?' 알림. 요청의 급함은 알림 자체를 따른다 — 임박·교전(5)은 무음도 뚫는 소리로, 가라앉았다는 소식(2 이하)은 조용히 */
async function askOwner(store: Store, env: AlertEnv, a: Approval, now: number, fetchImpl: typeof fetch, opts?: { remind?: boolean; note?: string }): Promise<PushResult[]> {
  const title = opts?.remind ? `🔔 승인 대기 ${ageKo(now - a.at)}째 · 손님 알림: ${a.title}` : `🔔 승인 요청 · 손님 알림: ${a.title}`;
  const body = ["손님에게 아직 안 갔어요. 운영자 알림 목록에서 [손님에게 보내기]를 눌러야 갑니다.", opts?.note ?? "", a.body].filter(Boolean).join("\n");
  return sendPush(env, { audience: "owner", title: title.slice(0, 120), body: body.slice(0, 900), priority: a.priority <= 2 ? 3 : Math.max(4, a.priority), url: opsUrl(env), tag: `kew-approve-${a.id}` }, fetchImpl, store);
}

/** 리포트를 숨긴 채 만들어 둔 뒤: 승인 요청을 올리고 운영자에게 알린다. 운영자 알림이 실패해도 요청은 남는다 — 다음 5분에 다시 알린다 (sweepApprovals) */
async function requestApproval(store: Store, env: AlertEnv, a: Omit<Approval, "at" | "status">, now: number, fetchImpl: typeof fetch, note?: string): Promise<{ approval: Approval; res: PushResult[] }> {
  const approval = await fileApproval(store, a, now);
  const res = await askOwner(store, env, approval, now, fetchImpl, { note }).catch((e) => [{ channel: "error", ok: false, error: String((e as Error)?.message ?? e).slice(0, 160) }] as PushResult[]);
  if (res.some((r) => r.ok)) await patchApproval(store, approval.id, { notifiedAt: now }).catch(() => undefined);
  const error = res.filter((r) => !r.ok).map((r) => `${r.channel}: ${r.error}`).join("; ") || undefined;
  // 알림 기록에는 '요청'으로 남긴다 — 손님에게 나간 것처럼 보이지 않게 (12/17 점검)
  await store.logAlert({ eventId: `request:${a.eventId}`, sentAt: now, status: "CONFIRMED", severity: 40, title: `승인 요청(손님에게 아직 안 감): ${a.title}`, body: a.body, channel: res.map((r) => r.channel).join(","), ok: res.some((r) => r.ok), ...(error ? { error } : {}) }).catch(() => undefined);
  return { approval, res };
}

/**
 * 5분마다: 기다리는 요청을 돌본다.
 *  · 단계 요청인데 계산값이 그 단계를 벗어났으면(기억의 '물어봄' 표시가 이 요청이 아니면) 닫는다 — 2단계로 돌아온 뒤에 '3단계 나빠짐'을 보내는 일이 없게
 *  · 하루가 지나면 닫는다. 그 표시도 지워, 상황이 그대로면 새 숫자로 다시 묻게 한다
 *  · 운영자 알림이 아직 못 갔으면 다시 보내고, 처리가 늦으면 15분·1시간·3시간 뒤 다시 알린다
 *  · '보내는 중'에서 끊긴 것이 있으면 운영자에게 알린다
 */
export async function sweepApprovals(store: Store, env: AlertEnv, state: PhaseNotifyState | undefined, now: number, fetchImpl: typeof fetch = fetch, w?: Judged): Promise<{ expired: string[]; reminded: string[] }> {
  const list = await loadApprovals(store);
  const patch = new Map<string, Partial<Approval>>();
  const expired: string[] = [], reminded: string[] = [];
  // 마무리('가라앉았어요') 요청은 물어볼 때 기억에서 '알린 징조·상승'을 미리 지운다. 그 요청이 손님에게 가지 못하고 닫히면(다시 나빠짐 · 하루 지남) 되돌려 놓는다 — 손님은 아직 '나타났다'고만 알고 있다
  const calmBack = (a: Approval): string | undefined => {
    const e = a.effect;
    if (!w || !e) return undefined;
    if (e.kind === "sub" && !e.on && w.phase === 2 && realSigns(w)) return "징조가 다시 나타났어요";
    if (e.kind === "rise" && !e.on && e.base !== undefined && w.proximity && w.proximity.index > e.base + RISE_BACK_PTS) return "숫자가 다시 올랐어요";
    return undefined;
  };
  const isCalm = (a: Approval) => (a.effect?.kind === "sub" || a.effect?.kind === "rise") && !a.effect.on;
  for (const a of list) {
    if (a.status === "sending") {
      if (a.claimAt !== undefined && now - a.claimAt > SENDING_STALE_MS && !a.stuckTold) {
        await sendPush(env, { audience: "owner", title: `⚠️ 손님 알림을 보내다 끊겼어요: ${a.title}`.slice(0, 120), body: "일부 손님에게만 갔을 수 있어요. 운영자 알림 목록에서 [다시 보내기]를 누르면 모두에게 다시 보내요 — 이미 받은 폰은 같은 알림이 새로 고쳐질 뿐이에요.", priority: 4, url: opsUrl(env), tag: `kew-approve-${a.id}` }, fetchImpl, store).catch(() => []);
        patch.set(a.id, { stuckTold: true });
      }
      continue;
    }
    if (a.status !== "pending") continue;
    if (a.effect?.kind === "phase" && state && state.asked?.id !== a.id) { patch.set(a.id, { status: "expired", decidedAt: now, why: "상황이 바뀌었어요 — 계산값이 이 단계를 벗어났어요" }); expired.push(a.id); continue; }
    const back = calmBack(a);
    if (back) { patch.set(a.id, { status: "expired", decidedAt: now, why: `상황이 바뀌었어요 — ${back}` }); expired.push(a.id); continue; }
    if (now - a.at >= APPROVAL_TTL_MS) { patch.set(a.id, { status: "expired", decidedAt: now, why: "하루 동안 처리되지 않았어요" }); expired.push(a.id); continue; }
    const first = a.notifiedAt === undefined;
    const want = a.priority <= 2 ? (now - a.at >= REMIND_AFTER_MS[REMIND_AFTER_MS.length - 1] ? 1 : 0) : REMIND_AFTER_MS.filter((ms) => now - a.at >= ms).length;
    if (first || (a.reminders ?? 0) < want) {
      const res = await askOwner(store, env, a, now, fetchImpl, { remind: !first }).catch(() => [] as PushResult[]);
      if (res.some((r) => r.ok)) { patch.set(a.id, first ? { notifiedAt: now } : { reminders: want }); reminded.push(a.id); }
    }
  }
  let closed: Approval[] = [];
  if (patch.size)
    closed = await mutateApprovals<Approval[]>(store, (cur) => {
      // 그 사이 운영자가 처리한 것은 건드리지 않는다: 닫기는 아직 대기인 것만, 표시는 처리 전인 것만
      const done: Approval[] = [];
      const next = cur.map((x) => { const p = patch.get(x.id); if (!p || !(p.status ? x.status === "pending" : isOpen(x))) return x; if (p.status) done.push(x); return { ...x, ...p }; });
      return { next, result: done };
    });
  // 닫힌 마무리 요청: 손님은 아직 '징조가 나타났다'·'올랐다'고 알고 있다 — 기억을 되돌려 다음에 가라앉으면 다시 묻게 한다
  for (const a of closed.filter(isCalm)) {
    const e = a.effect!;
    await mutateState(store, (cur) => {
      if (!cur) return { result: undefined };
      if (e.kind === "sub") return cur.sub ? { result: undefined } : { next: { ...cur, sub: true, subOff: undefined }, result: undefined };
      if (e.kind === "rise" && e.base !== undefined) return cur.rise ? { result: undefined } : { next: { ...cur, rise: { base: e.base, at: e.since ?? a.at }, riseOff: undefined }, result: undefined };
      return { result: undefined };
    }).catch(() => undefined);
  }
  // '물어봄' 표시의 주인이 하루가 지나 닫혔거나, 표시만 있고 요청이 만들어지지 못했으면 표시를 지운다 — 상황이 그대로면 다음 판정에서 새로 묻는다
  if (state?.asked) {
    const askedId = state.asked.id;
    const mine = list.find((x) => x.id === askedId);
    const timedOut = !!mine && mine.status === "pending" && now - mine.at >= APPROVAL_TTL_MS;
    const orphan = !mine && now - state.asked.at > 2 * 60_000 && now - state.asked.at < 3600_000;
    if (timedOut || orphan)
      await mutateState(store, (cur) => {
        if (!cur || cur.asked?.id !== askedId) return { result: undefined };
        const { asked: _a, ...rest } = cur;
        return { next: rest, result: undefined };
      }).catch(() => undefined);
  }
  return { expired, reminded };
}

/** 단계 알림의 리포트는 '보낼 단계'가 화면에 보이게 얼린다 (12/17 점검: 화면의 판정은 손님에게 보낸 뒤에야 바뀌므로, 그대로 얼리면 제목은 3단계인데 화면은 2단계였다) */
async function withProposedPhase(store: Pick<Store, "getKv">, full: Record<string, unknown> | undefined, w: WarRisk, now: number): Promise<Record<string, unknown> | undefined> {
  if (!full) return full;
  const raw = await store.getKv(OFFICIAL_KEY).catch(() => undefined);
  const prevRaw = raw ? undefined : await store.getKv(OFFICIAL_PREV_KEY).catch(() => undefined);
  const before = raw ? (JSON.parse(raw) as Official) : prevRaw ? (JSON.parse(prevRaw) as Official) : undefined;
  return { ...full, warRisk: applyOfficial(w, makeOfficial(w, now, "phase"), before) };
}
const linkBody = (env: AlertEnv, body: string, url?: string) => (url && env.DASHBOARD_URL ? body.replace(`대시보드 : ${env.DASHBOARD_URL}`, `리포트 : ${url}`) : body);
const reportUrl = (env: AlertEnv, id?: string) => (env.DASHBOARD_URL ? (id ? `${env.DASHBOARD_URL}/me?r=${id}` : `${env.DASHBOARD_URL}/me`) : undefined);

/** 5분마다: 계산값이 손님이 아는 것과 달라졌으면 승인 요청을 만든다 (손님에게는 운영자가 보내기를 눌러야 간다). 기다리는 요청도 여기서 돌본다 */
export async function notifyPhaseChange(
  store: Store,
  env: AlertEnv,
  w: WarRisk,
  now: number,
  fetchImpl: typeof fetch = fetch,
  /** 그 순간의 대시보드 전체 (고객 리포트로 얼린다) */
  full?: Record<string, unknown>,
): Promise<{ requested?: PhaseMessage; ok?: boolean; state: PhaseNotifyState; approval?: Approval }> {
  const raw = await store.getKv(PHASE_STATE_KEY);
  const prev = raw ? (JSON.parse(raw) as Stored) : undefined;
  const open = (await loadApprovals(store)).filter(isOpen);
  const today = kstDay(now);
  const openToday = open.filter((a) => countsToCap(a) && kstDay(a.at) === today).length;
  const id = newApprovalId(now);
  const ago = await situationFromRecords(store as Store, now, "").catch(() => undefined);
  let { state, message, effect } = decidePhaseAlert(prev, w, now, { dashboardUrl: env.DASHBOARD_URL, clashAgo: ago?.clashAgo, agoAt: ago?.agoAt, agoLabel: ago?.agoLabel, open: openToday, askId: id });
  // ④ 눈에 띄는 상승과 그 마무리 — 단계·징조 알림이 이번에 없고, 계산값이 손님이 아는 단계와 같을 때만 (단계를 확인 중이거나 물어본 중이면 그쪽이 먼저다)
  if (!message && !state.pending && !state.asked && w.phase === state.phase) {
    const offRaw = await store.getKv(OFFICIAL_KEY).catch(() => undefined);
    const morning = offRaw ? (JSON.parse(offRaw) as { proximity?: Prox }).proximity : undefined;
    const r = decideRise(state, w, morning, now, { dashboardUrl: env.DASHBOARD_URL, open: openToday, openUp: open.some((a) => a.priority >= 3 && familyOf(a) !== "test" && familyOf(a) !== "note") });
    state = r.state; message = r.message; effect = r.effect;
  }
  // 주간 요약 (꺼져 있음 — DIGEST_ON): 월요일 오전 9시에 한 번. 직전 24시간 안에 다른 알림이 갔으면 이번 주는 건너뛴다
  const monday = !message ? digestDue(state, now) : undefined;
  if (monday) {
    state = { ...state, digest: monday };
    if (!(state.lastSentAt !== undefined && now - state.lastSentAt < 24 * 3600_000)) { message = digestMessage(w, { dashboardUrl: env.DASHBOARD_URL }); effect = { kind: "digest" }; }
  }
  // 기억을 먼저 적는다. 그 사이 운영자가 승인·정정으로 기억을 바꿨으면 이번 바퀴는 물러난다 — 요청도 만들지 않고 다음 5분에 새 기억으로 다시 판단한다
  if (!(await commitState(store, raw, { ...state, rule: RUBRIC_VERSION }))) return { state: prev ?? state };
  await sweepApprovals(store, env, state, now, fetchImpl, w).catch(() => undefined);
  if (!message || !effect) return { state };
  // 고객은 알림이 올 때만 리포트를 받는다 (11/5): 그 순간의 판정을 숨긴 채 얼려 두고, 운영자가 보내기를 누르면 보인다
  const frozen = effect.kind === "phase" ? await withProposedPhase(store, full, w, now).catch(() => full) : full;
  const report = await (message.note ? addNoteReport(store, w, now, message.title, message.direction, frozen, { held: true }) : addChangeReport(store, w, prev?.phase ?? w.phase, now, frozen, { held: true })).catch(() => undefined);
  const url = reportUrl(env, report?.id);
  // 판정 규칙이 바뀐 직후의 요청에는 그 사실을 운영자에게만 적어 준다 — 전에는 규칙이 바뀌면 새 단계를 말없이 받아들였는데, 그러면 손님이 아는 단계와 어긋난 채 남는다
  const note = prev && prev.rule !== undefined && prev.rule !== RUBRIC_VERSION ? "(판정 규칙이 방금 바뀌었어요 — 실제 변화가 아니라 규칙 때문일 수 있어요.)" : undefined;
  const eventId = effect.kind === "phase" ? `phase:${effect.phase}` : effect.kind === "sub" || effect.kind === "rise" ? `${effect.kind}:${effect.on ? "on" : "off"}` : effect.kind;
  const { approval, res } = await requestApproval(store, env, { id, title: message.title, body: linkBody(env, message.body, url), priority: message.priority, url, reportId: report?.id, eventId, effect }, now, fetchImpl, note);
  return { requested: message, ok: res.some((r) => r.ok), state, approval };
}

// ── 손님 알림 ③ 후보 줄 (12/17 점검) ──
// 운영자 사건 알림은 대개 1분·15분 주기에서 나가는데, 손님 알림 판단은 5분 주기의 '이번 바퀴 알림'만 봤다 — 그래서 12/10·12/16 실제 발사 때 승인 요청이 생기지 않았다.
// 이제 어느 주기에서 나갔든 줄에 세워 두고 5분 판정이 한 시간 동안 꺼내 본다 (처음에는 미확인이라 못 올린 사건이 확인되면 그때 올라간다).
export const EVENT_QUEUE_KEY = "alert:event_queue";
export const EVENT_QUEUE_MS = 60 * 60_000;
type AlertLite = { eventId: string; kind: string; sent: boolean };
type QueuedEvent = { id: string; at: number };
/** 이번 바퀴에 운영자에게 나간 새 사건·격상 알림을 줄에 세운다 (모든 주기에서 부른다) */
export async function queueEventAlerts(store: Store, alerts: AlertLite[], now: number): Promise<number> {
  const fresh = [...new Set(alerts.filter((x) => x.sent && (x.kind === "new" || x.kind === "upgrade")).map((x) => x.eventId))];
  if (!fresh.length) return 0;
  await updateJson<QueuedEvent[], void>(store, EVENT_QUEUE_KEY, () => [], (q) => ({ next: [...q.filter((e) => now - e.at < EVENT_QUEUE_MS && !fresh.includes(e.id)), ...fresh.map((id) => ({ id, at: now }))].slice(-30), result: undefined }));
  return fresh.length;
}
/** 5분 판정이 볼 것: 이번 바퀴의 알림·사건에, 줄에 서 있는 사건(한 시간 안)을 '알림이 나간 사건'으로 더한다. 이번 바퀴 묶음에 없는 사건은 저장된 것에서 찾아 온다 */
export async function withQueuedEvents(store: Pick<Store, "getKv" | "getEvents">, report: { alerts: AlertLite[]; events: CrisisEvent[] }, now: number): Promise<{ alerts: AlertLite[]; events: CrisisEvent[] }> {
  const raw = await store.getKv(EVENT_QUEUE_KEY).catch(() => undefined);
  let queued: QueuedEvent[] = [];
  try { queued = (raw ? (JSON.parse(raw) as QueuedEvent[]) : []).filter((e) => now - e.at < EVENT_QUEUE_MS); } catch { queued = []; }
  if (!queued.length) return report;
  const have = new Set(report.events.map((e) => e.id));
  const missing = queued.filter((e) => !have.has(e.id)).map((e) => e.id);
  const more = missing.length ? foldOverlapping(await store.getEvents(now - 72 * 3600_000)).filter((e) => missing.includes(e.id)) : [];
  return {
    alerts: [...report.alerts, ...queued.filter((e) => !report.alerts.some((a) => a.eventId === e.id && a.sent)).map((e) => ({ eventId: e.id, kind: "new", sent: true }))],
    events: [...report.events, ...more],
  };
}

/** ③ 큰 사건: 감시 한 바퀴 뒤, 단계 알림 다음에 부른다. 같은 사건은 한 번만 묻는다 */
export async function notifyCustomerEvent(
  store: Store,
  env: AlertEnv,
  w: WarRisk,
  report: { alerts: { eventId: string; kind: string; sent: boolean }[]; events: CrisisEvent[] },
  now: number,
  fetchImpl: typeof fetch = fetch,
  full?: Record<string, unknown>,
): Promise<{ requested?: PhaseMessage; ok?: boolean; approval?: Approval }> {
  if (!report.alerts.some((a) => a.sent)) return {};
  const raw = await store.getKv(PHASE_STATE_KEY);
  if (!raw) return {};
  const prev = JSON.parse(raw) as Stored;
  // 방금(10분 안) 손님에게 알림이 갔거나 더 높은 단계로 승인을 요청했으면 같은 일로 두 번 묻지 않는다
  if (prev.lastSentAt !== undefined && now - prev.lastSentAt < 10 * 60_000) return {};
  if (prev.asked && prev.asked.phase > prev.phase && now - prev.asked.at < 10 * 60_000) return {};
  const openEvents = (await loadApprovals(store)).filter((a) => isOpen(a) && familyOf(a) === "event").length;
  const d = decideEvent(prev, w, report, now, { dashboardUrl: env.DASHBOARD_URL, openEvents });
  if (!d.message || !d.effect) return {};
  if (!(await commitState(store, raw, { ...d.state, rule: prev.rule }))) return {};
  const rep = await addNoteReport(store, w, now, d.message.title, "up", full, { held: true }).catch(() => undefined);
  const url = reportUrl(env, rep?.id);
  const { approval, res } = await requestApproval(store, env, { id: newApprovalId(now), title: d.message.title, body: linkBody(env, d.message.body, url), priority: d.message.priority, url, reportId: rep?.id, eventId: `cust:${d.eventId}`, effect: d.effect }, now, fetchImpl);
  return { requested: d.message, ok: res.some((r) => r.ok), approval };
}

/**
 * 운영자가 시키는 손님용 테스트 알림 (11/12 사용자: "지금 것을 알림 보내면서 테스트로") — 실제 알림과 같은 길을 탄다: 리포트를 숨긴 채 얼리고 → 승인 요청 → [손님에게 보내기].
 * 전에는 이 길만 승인 없이 바로 손님에게 나갔다(12/17 점검). 제목과 본문 첫 줄부터 테스트임을 밝힌다. 기억(risk:phase_notify)은 건드리지 않는다.
 */
export async function requestTestAlert(store: Store, env: AlertEnv, w: WarRisk, now: number, fetchImpl: typeof fetch = fetch, full?: Record<string, unknown>): Promise<{ reportId: string; approval: Approval; asked: boolean }> {
  const report = await addTestReport(store, w, now, full, { held: true });
  const url = reportUrl(env, report.id);
  const body = [`🧪 테스트 알림 — 실제 변화 아님`, `지금 상황: ${w.phase}단계 ${w.phaseLabel}${pctOf(w)}`, counts(w), url ? `리포트 : ${url}` : ""].filter(Boolean).join("\n");
  const { approval, res } = await requestApproval(store, env, { id: newApprovalId(now), title: `🧪 테스트 — ${w.phase}단계 ${w.phaseLabel}${pctOf(w)}`, body, priority: 2, url, reportId: report.id, eventId: `test:${now}`, effect: { kind: "test" } }, now, fetchImpl);
  return { reportId: report.id, approval, asked: res.some((r) => r.ok) };
}

/**
 * 잘못 나간 단계 알림의 정정 (12/1: 소방청의 산불 '국가동원령'이 전쟁 동원령으로 읽혀 손님에게 '4단계 임박'이 나갔다).
 * ① 기억의 '손님이 아는 단계'를 지금의 계산값으로 맞춘다 — 그대로 두면 몇 시간 뒤 '4단계 → 2단계로 내려갔어요'가 실제 진정처럼 요청된다
 * ② send 이면 정정 문구로 승인 요청을 만든다. 손님에게는 운영자가 [손님에게 보내기]를 눌러야 간다 (전에는 여기서 바로 나갔다 — 12/17 점검)
 */
export async function correctPhaseAlert(
  store: Store, env: AlertEnv, w: WarRisk, now: number,
  msg: { title: string; body: string; send: boolean }, fetchImpl: typeof fetch = fetch, full?: Record<string, unknown>,
): Promise<{ reset: { from?: number; to: number }; requested?: boolean; approval?: Approval }> {
  const from = await mutateState<number | undefined>(store, (cur) => {
    const { pending: _p, asked: _a, subSeen: _s, subOff: _o, ...rest } = cur ?? ({} as Stored);
    return { next: { ...rest, phase: w.phase, at: now, rule: RUBRIC_VERSION, sub: false }, result: cur?.phase };
  });
  if (!msg.send) return { reset: { from, to: w.phase } };
  const report = await addNoteReport(store, w, now, msg.title, "down", full, { held: true }).catch(() => undefined);
  const url = reportUrl(env, report?.id);
  const { approval } = await requestApproval(store, env, { id: newApprovalId(now), title: msg.title, body: msg.body, priority: 4, url, reportId: report?.id, eventId: `phase-correction:${now}`, effect: { kind: "note" } }, now, fetchImpl);
  return { reset: { from, to: w.phase }, requested: true, approval };
}

/** 효과가 적히지 않은 옛 요청(12/17 이전)을 보냈을 때 기억에 반영할 것 */
const legacyEffect = (a: Approval, cur: PhaseNotifyState): Effect => {
  const n = Number(/^phase:(\d)$/.exec(a.eventId)?.[1] ?? NaN);
  if (n >= 1 && n <= 5) return { kind: "phase", phase: n as Phase, from: cur.phase, sub: !!cur.sub };
  return a.eventId.startsWith("cust:") ? { kind: "event", eventId: a.eventId.slice(5) } : { kind: "note" };
};

/**
 * 운영자가 승인(send) 또는 거절한다 — 손님에게 알림이 나가는 길은 여기 하나뿐이다.
 * 보내기: ① 먼저 '보내는 중'으로 차지한다(두 번 눌러도, 두 기기에서 눌러도 한 번만) ② 낡았거나 상황이 바뀐 요청은 보내지 않고 닫는다
 * ③ 숨겨 둔 리포트를 보이고 손님에게 보낸다 ④ 보낸 뒤에야 기억(손님이 아는 단계·하루 횟수)을 바꾼다 ⑤ 손님 기기 몇 대에 갔는지 적는다.
 * 손님 기기에 한 대도 못 갔으면 다시 대기로 돌린다. by: 누가 눌렀나 (app = 운영자 앱의 버튼)
 */
export async function decideApproval(store: Store, env: AlertEnv, id: string, send: boolean, now: number, fetchImpl: typeof fetch = fetch, by = "api"): Promise<{ ok: boolean; error?: string; approval?: Approval }> {
  const stRaw = await store.getKv(PHASE_STATE_KEY);
  const st = stRaw ? (JSON.parse(stRaw) as Stored) : undefined;
  const claim = await mutateApprovals<{ error?: string; approval?: Approval; go?: Approval }>(store, (list) => {
    const i = list.findIndex((x) => x.id === id);
    if (i < 0) return { result: { error: "없는 요청" } };
    const a = list[i];
    const stale = a.status === "sending" && now - (a.claimAt ?? 0) > SENDING_STALE_MS;
    if (a.status !== "pending" && !stale) return { result: { error: a.status === "sending" ? "지금 보내는 중이에요 — 잠시 뒤 목록을 다시 열어 주세요" : `이미 처리됨 (${STATUS_KO[a.status]})`, approval: a } };
    const put = (p: Partial<Approval>) => { const next = list.slice(); next[i] = { ...a, ...p }; return next; };
    if (!send) { const next = put({ status: "rejected", decidedAt: now, by }); return { next, result: { approval: next[i] } }; }
    if (!stale && now - a.at >= APPROVAL_TTL_MS) { const next = put({ status: "expired", decidedAt: now, why: "하루 동안 처리되지 않았어요" }); return { next, result: { error: "요청한 지 하루가 지나 보내지 않았어요. 상황이 그대로면 새 요청이 다시 와요.", approval: next[i] } }; }
    if (!stale && a.effect?.kind === "phase" && st && st.asked?.id !== a.id) { const next = put({ status: "expired", decidedAt: now, why: "상황이 바뀌었어요 — 계산값이 이 단계를 벗어났어요" }); return { next, result: { error: "그 사이 상황이 바뀌어 이 알림은 맞지 않아요. 보내지 않았어요.", approval: next[i] } }; }
    const next = put({ status: "sending", claimAt: now, by, stuckTold: undefined });
    return { next, result: { go: next[i] } };
  });
  if (claim.error) return { ok: false, error: claim.error, approval: claim.approval };
  const outside = by !== "app";
  if (!send) {
    const a = claim.approval!;
    await store.logAlert({ eventId: `decision:${a.eventId}`, sentAt: now, status: "CONFIRMED", severity: 0, title: `보내지 않음: ${a.title}`, body: a.body, channel: by, ok: true }).catch(() => undefined);
    // 운영자 앱의 버튼이 아닌 곳에서 처리됐으면 운영자에게 알린다 — 누가 대신 눌렀는지 모르고 지나가지 않게 (12/17 점검: 12/9~14 의 '보내지 않음' 네 건은 누가 처리했는지 기록이 없었다)
    if (outside) await sendPush(env, { audience: "owner", title: `손님 알림이 앱 밖에서 '보내지 않음'으로 처리됐어요`, body: `${a.title}\n운영자 앱의 버튼이 아니라 다른 곳(API 호출)에서 처리됐어요. 직접 한 것이 아니면 Claude 에게 알려 주세요. 목록에서 [다시 대기로]를 누르면 되돌릴 수 있어요.`, priority: 4, url: opsUrl(env), tag: `kew-approve-${a.id}` }, fetchImpl, store).catch(() => []);
    return { ok: true, approval: a };
  }
  const a = claim.go!;
  const back = async (error: string, delivery?: Delivery) => {
    if (a.reportId) await setReportHeld(store, a.reportId, true).catch(() => false);
    const approval = await patchApproval(store, id, { status: "pending", claimAt: undefined, lastError: error, ...(delivery ? { delivery } : {}) }).catch(() => undefined);
    return { ok: false, error, approval };
  };
  let res: PushResult[];
  try {
    if (a.reportId) await setReportHeld(store, a.reportId, false);
    // 요청마다 다른 묶음 이름: 다른 알림을 덮지 않고, 끊겨서 다시 보내도 같은 알림이 새로 고쳐질 뿐 두 번 쌓이지 않는다
    res = await sendPush(env, { audience: "all", title: a.title, body: a.body, priority: a.priority, url: a.url, tag: `kew-a-${a.id}` }, fetchImpl, store);
  } catch (e) {
    return back(`보내는 중 오류: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
  }
  const web = res.find((r) => r.channel === "webpush")?.web;
  const delivery: Delivery = { paid: web?.by.paid ?? { sent: 0, failed: 0 }, owner: web?.by.owner ?? { sent: 0, failed: 0 }, skipped: web?.skipped ?? 0 };
  const paidTotal = delivery.paid.sent + delivery.paid.failed;
  // '보냈다'는 손님 기기에 갔다는 뜻이다 — 운영자 자신의 채널만 성공한 것은 보낸 것이 아니다. 손님 기기가 아직 없으면 채널 하나라도 성공해야 한다
  if (paidTotal > 0 ? delivery.paid.sent === 0 : !res.some((r) => r.ok)) return back(paidTotal > 0 ? `손님 기기 ${paidTotal}대에 모두 보내지 못했어요 — 잠시 뒤 다시 눌러 주세요` : "보내지 못했어요 — 잠시 뒤 다시 눌러 주세요", delivery);
  // 보낸 뒤에야 기억을 바꾼다: 손님이 아는 단계·알린 징조·하루 횟수. (끊겼다 다시 보낸 경우 두 번 세지 않는다)
  if (!a.committed) await mutateState(store, (cur) => (cur ? { next: { ...applyEffect(cur, a.effect ?? legacyEffect(a, cur), now), rule: cur.rule }, result: undefined } : { result: undefined })).catch(() => undefined);
  const done = (await patchApproval(store, id, { status: "sent", decidedAt: now, ok: true, delivery, committed: true, lastError: undefined }).catch(() => undefined)) ?? { ...a, status: "sent" as const, decidedAt: now, ok: true, delivery };
  await store.logAlert({ eventId: `approved:${a.eventId}`, sentAt: now, status: "CONFIRMED", severity: 40, title: a.title, body: a.body, channel: res.map((r) => r.channel).join(","), ok: true }).catch(() => undefined);
  const missed = delivery.paid.failed + delivery.skipped;
  if (missed) await sendPush(env, { audience: "owner", title: `손님 기기 ${paidTotal + delivery.skipped}대 중 ${missed}대에는 못 갔어요`, body: `${a.title}\n${delivery.paid.sent}대에는 갔어요.${delivery.skipped ? ` 한 번에 보낼 수 있는 수를 넘어 ${delivery.skipped}대는 보내지 못했어요 — Claude 에게 알려 주세요.` : " 못 간 기기는 알림이 꺼졌거나 잠깐 연결이 안 된 폰이에요."}`, priority: 3, url: opsUrl(env), tag: `kew-approve-${a.id}` }, fetchImpl, store).catch(() => []);
  if (outside) await sendPush(env, { audience: "owner", title: `손님 알림이 앱 밖에서 '보냄'으로 처리됐어요`, body: `${a.title}\n운영자 앱의 버튼이 아니라 다른 곳(API 호출)에서 손님에게 보냈어요. 직접 한 것이 아니면 바로 Claude 에게 알려 주세요.`, priority: 5, url: opsUrl(env), tag: `kew-approve-out-${a.id}` }, fetchImpl, store).catch(() => []);
  return { ok: true, approval: done };
}

/**
 * 승인 대기 알림을 지금 상태로 다시 만든다 (12/1 사용자: "고쳐진 걸 보내고 싶다"): 제목·본문·리포트를 모두 지금 판정으로 다시 쓴다.
 * 지금은 보낼 것이 없으면(계산값이 손님이 아는 단계와 같아짐 · 징조가 사라짐 · 더는 오르지 않음) 만들지 않고 그렇게 알려 준다 — 제목과 화면이 어긋난 채 남지 않게 (12/17 점검).
 */
export async function refreshApproval(store: Store, env: AlertEnv, id: string, w: WarRisk, now: number, full?: Record<string, unknown>): Promise<{ ok: boolean; error?: string; approval?: Approval }> {
  const a = (await loadApprovals(store)).find((x) => x.id === id);
  if (!a) return { ok: false, error: "없는 요청" };
  if (a.status !== "pending") return { ok: false, error: "이미 처리된 요청" };
  const stRaw = await store.getKv(PHASE_STATE_KEY);
  const st = stRaw ? (JSON.parse(stRaw) as Stored) : undefined;
  const fam = familyOf(a), opts = { dashboardUrl: env.DASHBOARD_URL };
  let m: PhaseMessage | undefined, effect = a.effect, frozen = full;
  if (fam === "phase") {
    const told = st?.phase ?? (a.effect?.kind === "phase" ? a.effect.from : w.phase);
    if (told === w.phase) return { ok: false, error: `지금 계산값이 손님이 아는 단계(${told}단계)와 같아요 — 보낼 것이 없어요. [보내지 않기]로 닫아 주세요.` };
    const ago = await situationFromRecords(store, now, "").catch(() => undefined);
    m = phaseMessage(told, w, w.phase > told, { ...opts, clashAgo: ago?.clashAgo, agoAt: ago?.agoAt, agoLabel: ago?.agoLabel });
    effect = { kind: "phase", phase: w.phase, from: told, sub: realSigns(w) };
    frozen = await withProposedPhase(store, full, w, now).catch(() => full);
  } else if (a.effect?.kind === "sub" && a.effect.on) {
    if (!realSigns(w) || w.phase !== 2) return { ok: false, error: "지금은 앞서 본 실제 징조가 보이지 않아요 — 보낼 것이 없어요. [보내지 않기]로 닫아 주세요." };
    m = subMessage(w, opts);
  } else if (a.effect?.kind === "rise" && a.effect.on) {
    const offRaw = await store.getKv(OFFICIAL_KEY).catch(() => undefined);
    const morning = offRaw ? (JSON.parse(offRaw) as { proximity?: Prox }).proximity : undefined;
    const r = riseOf(w.proximity, morning);
    if (!r.up || !morning) return { ok: false, error: "지금은 아침보다 눈에 띄게 오른 상태가 아니에요 — 보낼 것이 없어요. [보내지 않기]로 닫아 주세요." };
    const base = morning.rubric?.index ?? morning.index;
    m = riseMessage(w, base, r.added, opts);
    effect = { kind: "rise", on: true, base };
  } else if (a.effect?.kind === "event" && a.effect.headline && st) {
    m = eventMessage(w, a.effect.headline, !!a.effect.unconfirmed, st.phase, risingOf(st), opts);
  }
  // 그 밖(가라앉음·테스트·정정·옛 요청)은 문구는 그대로 두고 화면만 지금으로 다시 얼린다
  const title = m?.title ?? a.title;
  const body = m ? linkBody(env, m.body, a.url) : a.body;
  if (a.reportId) await refreezeHeld(store, a.reportId, w, now, title, frozen, m?.direction);
  // 단계 요청은 기억의 '물어봄' 표시도 새 단계로 옮긴다 (이 요청이 계속 그 표시의 주인이게)
  if (effect?.kind === "phase") {
    const target = effect.phase;
    await mutateState(store, (cur) => (cur ? { next: { ...cur, pending: undefined, asked: { phase: target, at: cur.asked?.id === id ? cur.asked.at : now, id } }, result: undefined } : { result: undefined }));
  }
  const approval = await mutateApprovals<Approval | undefined>(store, (list) => {
    const i = list.findIndex((x) => x.id === id);
    if (i < 0 || list[i].status !== "pending") return { result: undefined };
    const next = list.slice();
    next[i] = { ...list[i], title, body, priority: m?.priority ?? list[i].priority, effect, eventId: effect?.kind === "phase" ? `phase:${effect.phase}` : list[i].eventId, rebuiltAt: now };
    return { next, result: next[i] };
  });
  return approval ? { ok: true, approval } : { ok: false, error: "그 사이 처리된 요청" };
}

/** '보내지 않음'으로 처리된 요청을 다시 승인 대기로 되돌린다. 손님에게 보낸 것·낡아서 닫힌 것은 되돌리지 않는다 */
export async function reopenApproval(store: Store, id: string, now: number = Date.now()): Promise<{ ok: boolean; error?: string; approval?: Approval }> {
  const stRaw = await store.getKv(PHASE_STATE_KEY);
  const st = stRaw ? (JSON.parse(stRaw) as Stored) : undefined;
  return mutateApprovals<{ ok: boolean; error?: string; approval?: Approval }>(store, (list) => {
    const i = list.findIndex((x) => x.id === id);
    if (i < 0) return { result: { ok: false, error: "없는 요청" } };
    const a = list[i];
    if (a.status === "sent" || a.status === "sending") return { result: { ok: false, error: "이미 손님에게 보낸 알림" } };
    if (a.status === "pending") return { result: { ok: true, approval: a } };
    if (a.status === "expired") return { result: { ok: false, error: `닫힌 요청이에요 (${a.why ?? "낡음"}) — 상황이 그대로면 새 요청이 와요` } };
    if (now - a.at >= APPROVAL_TTL_MS) return { result: { ok: false, error: "요청한 지 하루가 지나 되돌릴 수 없어요" } };
    if (a.effect?.kind === "phase" && st && st.asked?.id !== a.id) return { result: { ok: false, error: "그 사이 상황이 바뀌어 되돌릴 수 없어요" } };
    const next = list.slice();
    const { decidedAt: _d, by: _b, ...rest } = a;
    next[i] = { ...rest, status: "pending" };
    return { next, result: { ok: true, approval: next[i] } };
  });
}

/**
 * 운영자가 고른 사건으로 손님 알림 승인 요청을 만든다 (12/9 사용자: 미확인으로 분류돼 자동 요청이 안 생긴 실제 발사를 손님에게 알리려고).
 * 사건의 근거는 지금 규칙으로 다시 묶어 확인 여부·제목을 다시 계산한다. 손님에게는 승인 전까지 가지 않는다.
 */
export async function requestEventApproval(store: Store, env: AlertEnv, w: WarRisk, e: CrisisEvent, now: number, fetchImpl: typeof fetch = fetch, full?: Record<string, unknown>): Promise<{ ok: boolean; error?: string; approval?: Approval }> {
  const ev = buildEvent(e.group, e.evidence ?? []);
  const p = postable({ ...ev, id: e.id, evidence: e.evidence });
  if (!briefEvent(ev, e.evidence ?? []).isProvocation) return { ok: false, error: "북한의 실제 발사·사격으로 보이지 않는 사건" };
  const day = kstDay(now);
  // 오늘 이 사건으로 이미 물어봤는지 보고, 아니면 물어봤다고 먼저 적는다 (두 번 눌러도 한 번만)
  const st = await mutateState<{ dup: boolean; state: Stored }>(store, (cur) => {
    const base = cur ?? ({ phase: w.phase, at: now } as Stored);
    const ids = base.evDay === day ? base.evIds ?? [] : [];
    if (ids.includes(e.id)) return { result: { dup: true, state: base } };
    const next: Stored = { ...base, evDay: day, evIds: [...ids, e.id], evSent: base.evDay === day ? base.evSent ?? 0 : 0 };
    return { next, result: { dup: false, state: next } };
  });
  if (st.dup) return { ok: false, error: "이 사건은 오늘 이미 손님 알림으로 다뤘어요" };
  const m = eventMessage(w, p.headline, p.unconfirmed, st.state.phase, risingOf(st.state), { dashboardUrl: env.DASHBOARD_URL });
  const report = await addNoteReport(store, w, now, m.title, "up", full, { held: true }).catch(() => undefined);
  const url = reportUrl(env, report?.id);
  const { approval } = await requestApproval(store, env, { id: newApprovalId(now), title: m.title, body: linkBody(env, m.body, url), priority: 3, url, reportId: report?.id, eventId: `cust:${e.id}`, effect: { kind: "event", eventId: e.id, headline: p.headline, unconfirmed: p.unconfirmed } }, now, fetchImpl);
  return { ok: true, approval };
}
