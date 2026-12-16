// 결제가 막히면 바로 안다 (2026-12-16 사용자: "오늘은 댓글로 사용자가 적어 줘서 알았다 — 적어도 나에게 알려 주기만 해도 고칠 수 있다")
// 그날 페이앱 결제통보에서 시각·해시 칸이 빠져 결제 시도 7건이 모두 '고객사 응답 실패 70080'이었는데, 우리는 몰랐다.
// ① 결제통보를 거절하면 그 사유를 쌓고, 같은 사유는 한 시간에 한 번 운영자에게만 알린다
// ② 결제를 시작했는데 끝나지 않은 주문이 하루 3건 이상이고 그 사이 성공한 결제가 없으면(거절이 아닌 다른 이유로 막혀도) 운영자에게 알린다 — 여섯 시간에 한 번
// ③ 운영자 대시보드 맨 위에 '결제 문제' 줄을 띄운다 (손님 화면에는 보이지 않는다)
import type { Order } from "./billing.js";
import type { Store } from "./store.js";

export const PAY_REJECTS_KEY = "billing:rejects";
export const PAY_ALERTED_KEY = "billing:health_alerted";
const H = 3600_000;
export const STUCK_AT = 3;
export const STUCK_MIN_AGE_MS = 15 * 60_000;

export interface PayReject { at: number; reason: string }
export interface PayHealth { problem: boolean; rejects24h: number; reasons: Record<string, number>; stuck24h: number; paid24h: number; line?: string }

const loadJson = async <T>(store: Pick<Store, "getKv">, key: string, fallback: T): Promise<T> => { try { const raw = await store.getKv(key); return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; } };

/** 거절을 기록하고, 운영자에게 알릴 차례인지 돌려준다 (같은 사유는 한 시간에 한 번) */
export async function recordReject(store: Pick<Store, "getKv" | "setKv">, reason: string, now: number): Promise<{ notify: boolean; count24h: number }> {
  const list = (await loadJson<PayReject[]>(store, PAY_REJECTS_KEY, [])).filter((r) => now - r.at < 7 * 24 * H);
  list.push({ at: now, reason });
  await store.setKv(PAY_REJECTS_KEY, JSON.stringify(list.slice(-100)));
  const alerted = await loadJson<Record<string, number>>(store, PAY_ALERTED_KEY, {});
  const key = `reject:${reason}`;
  const notify = !(alerted[key] && now - alerted[key] < H);
  if (notify) { alerted[key] = now; await store.setKv(PAY_ALERTED_KEY, JSON.stringify(alerted)); }
  return { notify, count24h: list.filter((r) => now - r.at < 24 * H).length };
}

/** 지금 결제가 괜찮은가. 운영자 본인 주문은 빼고 센다 */
export function payHealthOf(orders: Order[], rejects: PayReject[], now: number): PayHealth {
  const recent = orders.filter((o) => !o.own && now - o.createdAt < 24 * H);
  const paid = recent.filter((o) => o.paidAt !== undefined && (o.status === "paid" || o.status === "refunded"));
  const lastPaid = Math.max(0, ...paid.map((o) => o.paidAt ?? 0));
  // 결제창을 열고 끝내지 않은 주문 — 마지막 성공 결제 뒤의 것만 (그 전 것은 그냥 그만둔 손님일 수 있다)
  const stuck = recent.filter((o) => o.status === "created" && now - o.createdAt > STUCK_MIN_AGE_MS && o.createdAt > lastPaid);
  const r24 = rejects.filter((r) => now - r.at < 24 * H);
  const reasons: Record<string, number> = {};
  for (const r of r24) reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
  const problem = r24.length > 0 || stuck.length >= STUCK_AT;
  const why = r24.length ? `결제통보 거절 ${r24.length}건 (${Object.entries(reasons).map(([k, n]) => `${k} ${n}`).join(", ")})` : "";
  const line = problem ? [why, stuck.length ? `결제를 시작하고 끝나지 않은 주문 ${stuck.length}건${paid.length ? "" : " · 그 사이 성공한 결제 없음"}` : ""].filter(Boolean).join(" · ") : undefined;
  return { problem, rejects24h: r24.length, reasons, stuck24h: stuck.length, paid24h: paid.length, ...(line ? { line } : {}) };
}

export async function loadPayHealth(store: Pick<Store, "getKv">, orders: Order[], now: number): Promise<PayHealth> {
  return payHealthOf(orders, await loadJson<PayReject[]>(store, PAY_REJECTS_KEY, []), now);
}

/** 끝나지 않은 주문이 쌓였으면 운영자에게 알릴 차례인지 (여섯 시간에 한 번) */
export async function stuckAlertDue(store: Pick<Store, "getKv" | "setKv">, h: PayHealth, now: number): Promise<boolean> {
  if (h.stuck24h < STUCK_AT) return false;
  const alerted = await loadJson<Record<string, number>>(store, PAY_ALERTED_KEY, {});
  if (alerted.stuck && now - alerted.stuck < 6 * H) return false;
  alerted.stuck = now;
  await store.setKv(PAY_ALERTED_KEY, JSON.stringify(alerted));
  return true;
}

export const payProblemPush = (title: string, h: { line?: string }, dashboardUrl?: string) => ({
  title: `💳 결제 막힘 — ${title}`.slice(0, 120),
  body: [`손님 결제가 진행되지 않고 있을 수 있어요. Claude 에게 "결제 막혔대"라고 알려 주세요.`, h.line ?? "", dashboardUrl ? `대시보드 : ${dashboardUrl}/ops` : ""].filter(Boolean).join("\n"),
  priority: 4,
  ...(dashboardUrl ? { url: `${dashboardUrl}/ops` } : {}),
});
