// 손님 알림 승인 장치 (2026-12-17 전체 점검 뒤 다시 짠 뼈대) — "손님에게는 운영자가 [손님에게 보내기]를 눌러야만 간다"가
// 버튼을 두 번 눌러도, 두 기기에서 눌러도, 보내는 사이 다른 일이 일어나도, 하루가 지나도 지켜지는지 본다.
// 손님 기기는 가짜 푸시 주소(test/helpers/worker.ts)로 흉내 내고, 그 주소로 나간 요청 수로 '손님에게 갔는지'를 센다.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryStore } from "../src/core/store.js";
import { addSub } from "../src/core/webpush.js";
import {
  APPROVALS_KEY, APPROVAL_TTL_MS, EVENT_QUEUE_KEY, EVENT_QUEUE_MS, PHASE_STATE_KEY, SENDING_STALE_MS,
  correctPhaseAlert, decideApproval, loadApprovals, newApprovalId, notifyCustomerEvent, notifyPhaseChange, queueEventAlerts,
  refreshApproval, reopenApproval, requestTestAlert, sweepApprovals, withQueuedEvents, type Approval,
} from "../src/core/phasealert.js";
import { loadReports, visibleReports } from "../src/core/reports.js";
import { OFFICIAL_KEY, updateOfficial, type Official } from "../src/core/official.js";
import { RUBRIC_VERSION } from "../src/core/rubric.js";
import type { WarRisk } from "../src/core/warrisk.js";
import { fakeDevice, fakeNet, makeWorker } from "./helpers/worker.js";

afterEach(() => vi.unstubAllGlobals());

const T0 = Date.UTC(2026, 11, 17, 3, 0, 0); // 12/17 12:00 KST
const MIN = 60_000, H = 3600_000;
const env = { BARK_KEY: "k", DASHBOARD_URL: "https://koreasiren.com" } as any;
const risk = (phase: 1 | 2 | 3 | 4 | 5, point = phase >= 3 ? 15 : 3.6) =>
  ({ phase, phaseLabel: ["", "평온", "긴장", "위기", "임박", "교전"][phase], headline: "h", clash30d: { low: 2, high: 4, point }, war30d: { low: 0.08, high: 0.2, point: 0.18 }, usual: { clash: 1.8, war: 0.09 }, gauge: { now: 0.3, usual: 0.08 }, vsUsual: point / 1.8, domains: [], restraints: [], phaseReasons: [`${phase}단계 이유`], tripwires: [] }) as unknown as WarRisk;
const stateOf = async (store: MemoryStore) => JSON.parse((await store.getKv(PHASE_STATE_KEY)) ?? "null");
/** 운영자 채널(Bark)로 나간 알림의 제목들 */
const ownerTitles = (net: ReturnType<typeof fakeNet>) => net.to("https://api.day.app/").map((c) => JSON.parse(c.body as string).title as string);

/** 손님 기기 n대가 붙은 저장소 + '2단계에서 3단계로' 승인 요청 하나 */
async function asked(n = 1, opts: { reply?: (url: string) => Response | undefined } = {}) {
  const store = new MemoryStore();
  const devs = await Promise.all(Array.from({ length: n }, (_, i) => fakeDevice(`customer-${i + 1}`)));
  for (const d of devs) await addSub(store, d.sub, "paid", T0 - H);
  const net = fakeNet(opts.reply);
  await store.setKv(PHASE_STATE_KEY, JSON.stringify({ phase: 2, at: T0 - H, rule: RUBRIC_VERSION, pending: { phase: 3, since: T0, seen: 1 } }));
  const r = await notifyPhaseChange(store, env, risk(3), T0 + 5 * MIN, net.fn, { marker: "그때 화면" });
  expect(r.approval?.status).toBe("pending");
  const toCustomers = () => devs.flatMap((d) => net.to(d.sub.endpoint));
  return { store, devs, net, ap: r.approval!, toCustomers };
}

describe("승인 요청만으로는 아무것도 바뀌지 않는다", () => {
  it("요청이 생겨도 손님 기기로는 0건이고, 손님이 아는 단계·알림함·오늘의 판정이 그대로다. [보내지 않기] 뒤에도 그대로다", async () => {
    const { store, net, ap, toCustomers } = await asked();
    await updateOfficial(store, risk(2), T0 - 2 * H); // 오늘 아침 판정: 2단계
    expect(toCustomers()).toHaveLength(0);
    expect(ownerTitles(net)).toHaveLength(1);
    expect(ownerTitles(net)[0]).toMatch(/^👤 나에게만 · 🔔 승인 요청 · 손님 알림: 3단계 위기/);
    expect(await stateOf(store)).toMatchObject({ phase: 2, asked: { phase: 3, id: ap.id } });
    expect(visibleReports(await loadReports(store), 0)).toHaveLength(0);
    // 숨겨 둔 리포트는 '보낼 단계'(3단계)로 얼려 둔다 — 제목은 3단계인데 화면은 2단계인 일이 없게
    const held = (await loadReports(store)).find((x) => x.id === ap.reportId)!;
    expect(held).toMatchObject({ held: true, phase: 3, from: 2 });
    // 다음 날 아침 8시: 계산값이 3단계여도 손님이 아는 단계(2)와 다르면 오늘의 판정은 2단계 그대로
    const next8 = Date.UTC(2026, 11, 17, 23, 5);
    expect(await updateOfficial(store, risk(3), next8)).toBe("daily");
    expect((JSON.parse((await store.getKv(OFFICIAL_KEY))!) as Official).phase).toBe(2);
    // [보내지 않기]
    expect((await decideApproval(store, env, ap.id, false, T0 + 10 * MIN, net.fn, "app")).approval?.status).toBe("rejected");
    expect(toCustomers()).toHaveLength(0);
    const st = await stateOf(store);
    expect(st.phase).toBe(2);
    expect(st.sent).toEqual({});
    expect(st.lastSentAt).toBeUndefined();
    expect((JSON.parse((await store.getKv(OFFICIAL_KEY))!) as Official).phase).toBe(2);
  });

  it("[보내지 않기] 뒤 계산값이 2단계로 돌아와 6시간이 지나도 '좋아짐' 요청이 생기지 않는다 — 손님은 3단계를 들은 적이 없다", async () => {
    const { store, net, ap, toCustomers } = await asked();
    await decideApproval(store, env, ap.id, false, T0 + 10 * MIN, net.fn, "app");
    for (const t of [15 * MIN, 2 * H, 6 * H + 20 * MIN, 9 * H]) {
      const r = await notifyPhaseChange(store, env, risk(2), T0 + t, net.fn);
      expect(r.requested).toBeUndefined();
    }
    expect((await loadApprovals(store)).map((a) => a.status)).toEqual(["rejected"]);
    expect(toCustomers()).toHaveLength(0);
    expect((await stateOf(store)).phase).toBe(2);
  });

  it("[손님에게 보내기] 뒤에야 손님이 아는 단계·하루 횟수가 바뀌고, 오늘의 판정도 그때 3단계가 된다", async () => {
    const { store, devs, net, ap, toCustomers } = await asked();
    await updateOfficial(store, risk(2), T0 - 2 * H);
    const r = await decideApproval(store, env, ap.id, true, T0 + 10 * MIN, net.fn, "app");
    expect(r.ok).toBe(true);
    expect(toCustomers()).toHaveLength(1);
    const got = await devs[0].decrypt(toCustomers()[0].body as Uint8Array);
    expect(got.title).toBe(ap.title);
    expect(got.tag).toBe(`kew-a-${ap.id}`);
    expect(r.approval).toMatchObject({ status: "sent", by: "app", delivery: { paid: { sent: 1, failed: 0 }, skipped: 0 } });
    expect(await stateOf(store)).toMatchObject({ phase: 3, lastSentAt: T0 + 10 * MIN, sent: { "2026-12-17": 1 } });
    expect((await stateOf(store)).asked).toBeUndefined();
    expect(visibleReports(await loadReports(store), 0).map((x) => x.id)).toEqual([ap.reportId]);
    expect(await updateOfficial(store, risk(3), T0 + 15 * MIN)).toBe("phase");
    expect((JSON.parse((await store.getKv(OFFICIAL_KEY))!) as Official).phase).toBe(3);
  });
});

describe("한 번만 나간다", () => {
  it("[손님에게 보내기]를 동시에 두 번 눌러도(두 기기에서 눌러도) 손님에게는 한 번만 가고, 하루 횟수도 한 번만 센다", async () => {
    const { store, net, ap, toCustomers } = await asked(2);
    const rs = await Promise.all([
      decideApproval(store, env, ap.id, true, T0 + 10 * MIN, net.fn, "app"),
      decideApproval(store, env, ap.id, true, T0 + 10 * MIN, net.fn, "app"),
      decideApproval(store, env, ap.id, true, T0 + 10 * MIN + 500, net.fn, "app"),
    ]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.filter((r) => !r.ok).every((r) => /보내는 중|이미 처리됨/.test(r.error ?? ""))).toBe(true);
    expect(toCustomers()).toHaveLength(2); // 기기 2대 × 1번
    expect((await stateOf(store)).sent).toEqual({ "2026-12-17": 1 });
    expect((await decideApproval(store, env, ap.id, true, T0 + 20 * MIN, net.fn, "app")).ok).toBe(false);
    expect((await decideApproval(store, env, ap.id, false, T0 + 20 * MIN, net.fn, "app")).ok).toBe(false); // 보낸 것을 '보내지 않음'으로 바꿀 수 없다
    expect(toCustomers()).toHaveLength(2);
  });

  it("[보내기]와 [보내지 않기]가 동시에 오면 하나만 이긴다 — 거절이 이겼으면 손님에게 0건", async () => {
    const { store, net, ap, toCustomers } = await asked();
    const [no, yes] = await Promise.all([
      decideApproval(store, env, ap.id, false, T0 + 10 * MIN, net.fn, "app"),
      decideApproval(store, env, ap.id, true, T0 + 10 * MIN, net.fn, "app"),
    ]);
    expect(Number(no.ok) + Number(yes.ok)).toBe(1);
    const [a] = await loadApprovals(store);
    expect(toCustomers()).toHaveLength(a.status === "sent" ? 1 : 0);
    expect((await stateOf(store)).phase).toBe(a.status === "sent" ? 3 : 2);
  });

  it("보내는 사이에 생긴 새 승인 요청이 덮여 사라지지 않는다", async () => {
    const store = new MemoryStore();
    const dev = await fakeDevice("customer-1");
    await addSub(store, dev.sub, "paid", T0 - H);
    await store.setKv(PHASE_STATE_KEY, JSON.stringify({ phase: 2, at: T0 - H, rule: RUBRIC_VERSION, pending: { phase: 3, since: T0, seen: 1 } }));
    const quiet = fakeNet();
    const first = (await notifyPhaseChange(store, env, risk(3), T0 + 5 * MIN, quiet.fn)).approval!;
    let made: Approval | undefined;
    // 손님 기기로 나가는 바로 그 순간에 다른 요청(테스트 알림)이 하나 생긴다
    const net = fakeNet((url) => { if (url === dev.sub.endpoint && !made) void requestTestAlert(store, env, risk(3), T0 + 10 * MIN, quiet.fn).then((x) => { made = x.approval; }); return undefined; });
    expect((await decideApproval(store, env, first.id, true, T0 + 10 * MIN, net.fn, "app")).ok).toBe(true);
    await vi.waitFor(() => expect(made).toBeDefined());
    const list = await loadApprovals(store);
    expect(list.map((a) => [a.id, a.status]).sort()).toEqual([[first.id, "sent"], [made!.id, "pending"]].sort());
  });

  it("요청 번호는 같은 1/1000초에 만들어도 겹치지 않는다", () => {
    expect(new Set(Array.from({ length: 500 }, () => newApprovalId(T0))).size).toBe(500);
  });
});

describe("낡은 요청은 나가지 않는다", () => {
  it("계산값이 그 단계를 벗어나면 대기 중인 단계 요청은 닫힌다 — 2단계로 돌아온 뒤에 '3단계 나빠짐'을 보낼 수 없다", async () => {
    const { store, net, ap, toCustomers } = await asked();
    await notifyPhaseChange(store, env, risk(2), T0 + 10 * MIN, net.fn);
    const [a] = await loadApprovals(store);
    expect(a).toMatchObject({ status: "expired", why: expect.stringContaining("상황이 바뀌었어요") });
    const r = await decideApproval(store, env, ap.id, true, T0 + 11 * MIN, net.fn, "app");
    expect(r.ok).toBe(false);
    expect(toCustomers()).toHaveLength(0);
    expect((await reopenApproval(store, ap.id, T0 + 12 * MIN)).ok).toBe(false);
    expect((await stateOf(store)).phase).toBe(2);
  });

  it("5분 판정이 닫기 전에 눌러도 막힌다: 보내기 직전에 '아직 이 요청이 유효한가'를 다시 본다", async () => {
    const { store, net, ap, toCustomers } = await asked();
    // 기억에서 '물어봄' 표시만 사라진 상태 (계산값이 방금 2단계로 돌아옴 — 목록은 아직 대기)
    const st = await stateOf(store);
    delete st.asked;
    await store.setKv(PHASE_STATE_KEY, JSON.stringify(st));
    const r = await decideApproval(store, env, ap.id, true, T0 + 6 * MIN, net.fn, "app");
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("상황이 바뀌어") });
    expect(r.approval?.status).toBe("expired");
    expect(toCustomers()).toHaveLength(0);
  });

  it("하루가 지나면 닫히고 눌러도 나가지 않는다. 상황이 그대로면 새 숫자로 다시 묻는다", async () => {
    const { store, net, ap, toCustomers } = await asked();
    // 5분 판정 없이 바로 눌러도 막힌다
    const late = await decideApproval(store, env, ap.id, true, T0 + 5 * MIN + APPROVAL_TTL_MS, net.fn, "app");
    expect(late).toMatchObject({ ok: false, error: expect.stringContaining("하루가 지나") });
    expect(toCustomers()).toHaveLength(0);
    // 다른 저장소에서: 5분 판정이 닫고, '물어봄' 표시를 지워 다음 판정에서 새로 묻는다
    const b = await asked();
    const t = T0 + 5 * MIN + APPROVAL_TTL_MS;
    await notifyPhaseChange(b.store, env, risk(3), t, b.net.fn);
    expect((await loadApprovals(b.store))[0]).toMatchObject({ status: "expired", why: "하루 동안 처리되지 않았어요" });
    expect((await stateOf(b.store)).asked).toBeUndefined();
    await notifyPhaseChange(b.store, env, risk(3), t + 5 * MIN, b.net.fn);
    const again = await notifyPhaseChange(b.store, env, risk(3), t + 10 * MIN, b.net.fn);
    expect(again.requested?.direction).toBe("up");
    expect((await loadApprovals(b.store)).map((a) => a.status)).toEqual(["expired", "pending"]);
    expect(b.toCustomers()).toHaveLength(0);
  });

  it("같은 종류의 새 요청이 생기면 옛 대기 요청은 닫힌다 — 목록에 두 장이 떠서 옛 것을 보내는 일이 없다", async () => {
    const { store, net } = await asked();
    await notifyPhaseChange(store, env, risk(4), T0 + 10 * MIN, net.fn);
    const r = await notifyPhaseChange(store, env, risk(4), T0 + 15 * MIN, net.fn);
    expect(r.requested?.title).toMatch(/^4단계 임박 .* 나빠짐 · 2단계 긴장에서$/);
    const list = await loadApprovals(store);
    expect(list.map((a) => a.status)).toEqual(["expired", "pending"]);
    expect(list[1].effect).toMatchObject({ kind: "phase", phase: 4, from: 2 });
  });

  it("'가라앉았어요' 요청이 손님에게 가기 전에 징조가 다시 나타나면 닫고, '알렸다'는 기억을 되돌린다 — 나중에 진짜로 가라앉으면 다시 묻는다", async () => {
    const store = new MemoryStore();
    const net = fakeNet();
    const prox = (signs: number) => ({ index: 20, vs: { days: 0 }, rubric: { signs, moves: 0, context: 6, surprise: false } }) as any;
    const calm = { ...risk(2), proximity: prox(0) } as WarRisk, signs = { ...risk(2), proximity: prox(3) } as WarRisk;
    // 손님은 '실제 징조가 나타남'을 들었고(sub), 징조가 사라진 지 6시간이 됐다
    await store.setKv(PHASE_STATE_KEY, JSON.stringify({ phase: 2, at: T0 - 24 * H, rule: RUBRIC_VERSION, sub: true, subAt: T0 - 20 * H, subOff: T0 - 6 * H - MIN }));
    const off = await notifyPhaseChange(store, env, calm, T0, net.fn);
    expect(off.requested?.title).toMatch(/가라앉았어요/);
    expect((await stateOf(store)).sub).toBe(false);
    // 운영자가 누르기 전에 징조가 다시 나타남
    await notifyPhaseChange(store, env, signs, T0 + 30 * MIN, net.fn);
    expect((await loadApprovals(store))[0]).toMatchObject({ status: "expired", why: expect.stringContaining("징조가 다시 나타났어요") });
    expect((await stateOf(store)).sub).toBe(true);
    expect((await decideApproval(store, env, off.approval!.id, true, T0 + 31 * MIN, net.fn, "app")).ok).toBe(false);
    // 하루 동안 아무도 처리하지 않은 마무리 요청도 같은 식으로 되돌린다 — 손님이 '나타났다'만 듣고 끝나지 않게
    const store2 = new MemoryStore();
    await store2.setKv(PHASE_STATE_KEY, JSON.stringify({ phase: 2, at: T0 - 24 * H, rule: RUBRIC_VERSION, sub: true, subAt: T0 - 20 * H, subOff: T0 - 6 * H - MIN }));
    await notifyPhaseChange(store2, env, calm, T0, net.fn);
    await notifyPhaseChange(store2, env, calm, T0 + APPROVAL_TTL_MS, net.fn);
    expect((await loadApprovals(store2))[0].status).toBe("expired");
    expect((await stateOf(store2)).sub).toBe(true);
  });

  it("'지금 상태로 다시 만들기': 계산값이 손님이 아는 단계와 같아졌으면 만들지 않고 그렇게 알려 준다", async () => {
    const { store, ap } = await asked();
    const r = await refreshApproval(store, env, ap.id, risk(2), T0 + 20 * MIN, { marker: "새 화면" });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("보낼 것이 없어요") });
    const up = await refreshApproval(store, env, ap.id, risk(4), T0 + 20 * MIN, { marker: "새 화면" });
    expect(up.approval).toMatchObject({ status: "pending", effect: { kind: "phase", phase: 4, from: 2 }, eventId: "phase:4" });
    expect(await stateOf(store)).toMatchObject({ phase: 2, asked: { phase: 4, id: ap.id } });
  });
});

describe("운영자가 놓치지 않게", () => {
  const seed = (p: Partial<Approval>): Approval => ({ id: "ap_seed", at: T0, title: "3단계 위기 25% 나빠짐 · 2단계 긴장에서", body: "본문", priority: 4, eventId: "phase:3", status: "pending", effect: { kind: "phase", phase: 3, from: 2, sub: false }, notifiedAt: T0, ...p });
  const st = { phase: 2 as const, at: T0, asked: { phase: 3 as const, at: T0, id: "ap_seed" } };

  it("처리하지 않으면 15분·1시간·3시간 뒤 다시 알린다 (그 사이에는 되풀이하지 않는다)", async () => {
    const store = new MemoryStore();
    await store.setKv(APPROVALS_KEY, JSON.stringify([seed({})]));
    const net = fakeNet();
    const sent: number[] = [];
    for (const m of [10, 16, 20, 40, 61, 90, 181, 240, 600]) {
      const before = ownerTitles(net).length;
      await sweepApprovals(store, env, st, T0 + m * MIN, net.fn);
      if (ownerTitles(net).length > before) sent.push(m);
    }
    expect(sent).toEqual([16, 61, 181]);
    expect(ownerTitles(net)[0]).toBe("👤 나에게만 · 🔔 승인 대기 16분째 · 손님 알림: 3단계 위기 25% 나빠짐 · 2단계 긴장에서");
    // 요청의 급함은 알림 자체를 따른다: 3단계 이상은 잠금화면에 바로(timeSensitive), 임박·교전은 무음도 뚫는다(critical)
    expect(JSON.parse(net.to("https://api.day.app/")[0].body as string).level).toBe("timeSensitive");
    const store5 = new MemoryStore();
    await store5.setKv(APPROVALS_KEY, JSON.stringify([seed({ priority: 5 })]));
    const net5 = fakeNet();
    await sweepApprovals(store5, env, st, T0 + 16 * MIN, net5.fn);
    expect(JSON.parse(net5.to("https://api.day.app/")[0].body as string).level).toBe("critical");
  });

  it("가라앉았다는 조용한 소식은 3시간 뒤 한 번만 다시 알린다", async () => {
    const store = new MemoryStore();
    await store.setKv(APPROVALS_KEY, JSON.stringify([seed({ priority: 2, eventId: "sub:off", effect: { kind: "sub", on: false } })]));
    const net = fakeNet();
    const sent: number[] = [];
    for (const m of [16, 61, 181, 300, 900]) {
      const before = ownerTitles(net).length;
      await sweepApprovals(store, env, { phase: 2, at: T0 }, T0 + m * MIN, net.fn);
      if (ownerTitles(net).length > before) sent.push(m);
    }
    expect(sent).toEqual([181]);
    expect(JSON.parse(net.to("https://api.day.app/")[0].body as string).level).toBe("active");
  });

  it("'보내는 중'에서 끊기면 운영자에게 한 번 알리고, 다시 누르면 보낸다 — 기억은 두 번 바뀌지 않는다", async () => {
    const store = new MemoryStore();
    const dev = await fakeDevice("customer-1");
    await addSub(store, dev.sub, "paid", T0 - H);
    // 손님에게 나가고 기억까지 바꾼 뒤(committed) '보냄'으로 적기 전에 끊긴 상태
    await store.setKv(PHASE_STATE_KEY, JSON.stringify({ phase: 3, at: T0, rule: RUBRIC_VERSION, sent: { "2026-12-17": 1 }, lastSentAt: T0 }));
    await store.setKv(APPROVALS_KEY, JSON.stringify([seed({ status: "sending", claimAt: T0, committed: true })]));
    const net = fakeNet();
    // 방금 누른 것이면 '보내는 중'이라고 답한다
    expect((await decideApproval(store, env, "ap_seed", true, T0 + MIN, net.fn, "app")).error).toMatch(/보내는 중/);
    await sweepApprovals(store, env, { phase: 3, at: T0 }, T0 + SENDING_STALE_MS + MIN, net.fn);
    await sweepApprovals(store, env, { phase: 3, at: T0 }, T0 + SENDING_STALE_MS + 6 * MIN, net.fn);
    expect(ownerTitles(net).filter((t) => t.includes("보내다 끊겼어요"))).toHaveLength(1);
    const r = await decideApproval(store, env, "ap_seed", true, T0 + SENDING_STALE_MS + 7 * MIN, net.fn, "app");
    expect(r.ok).toBe(true);
    expect(net.to(dev.sub.endpoint)).toHaveLength(1);
    expect((await stateOf(store)).sent).toEqual({ "2026-12-17": 1 });
  });

  it("앱의 버튼이 아닌 곳에서 처리되면 운영자에게 알린다 (누가 대신 눌렀는지 모르고 지나가지 않게). 앱의 버튼이면 알리지 않는다", async () => {
    const a = await asked();
    await decideApproval(a.store, env, a.ap.id, true, T0 + 10 * MIN, a.net.fn); // by 기본값 = api
    expect(ownerTitles(a.net).some((t) => t.includes("앱 밖에서 '보냄'으로 처리됐어요"))).toBe(true);
    expect((await loadApprovals(a.store))[0].by).toBe("api");
    const b = await asked();
    await decideApproval(b.store, env, b.ap.id, false, T0 + 10 * MIN, b.net.fn);
    expect(ownerTitles(b.net).some((t) => t.includes("앱 밖에서 '보내지 않음'으로 처리됐어요"))).toBe(true);
    const c = await asked();
    await decideApproval(c.store, env, c.ap.id, true, T0 + 10 * MIN, c.net.fn, "app");
    expect(ownerTitles(c.net).some((t) => t.includes("앱 밖에서"))).toBe(false);
  });
});

describe("'보냈다'는 손님 기기에 갔다는 뜻이다", () => {
  it("손님 기기에 한 대도 못 갔으면 '보냄'이 아니다 — 다시 대기로 돌아가고, 리포트는 다시 숨기고, 기억도 그대로다. 다시 누르면 간다", async () => {
    let down = true;
    const a = await asked(2, { reply: (url) => (down && url.startsWith("https://push.example/") ? new Response("busy", { status: 503 }) : undefined) });
    const r = await decideApproval(a.store, env, a.ap.id, true, T0 + 10 * MIN, a.net.fn, "app");
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("손님 기기 2대에 모두 보내지 못했어요") });
    expect(r.approval).toMatchObject({ status: "pending", lastError: expect.stringContaining("보내지 못했어요") });
    expect(visibleReports(await loadReports(a.store), 0)).toHaveLength(0);
    expect((await stateOf(a.store)).phase).toBe(2);
    down = false;
    expect((await decideApproval(a.store, env, a.ap.id, true, T0 + 12 * MIN, a.net.fn, "app")).ok).toBe(true);
    expect((await stateOf(a.store)).phase).toBe(3);
  });

  it("몇 대에 갔는지 적고, 일부만 갔으면 운영자에게 알린다", async () => {
    const a = await asked(3, { reply: (url) => (url.endsWith("/customer-2") ? new Response("gone", { status: 410 }) : undefined) });
    const r = await decideApproval(a.store, env, a.ap.id, true, T0 + 10 * MIN, a.net.fn, "app");
    expect(r.ok).toBe(true);
    expect(r.approval?.delivery).toEqual({ paid: { sent: 2, failed: 1 }, owner: { sent: 0, failed: 0 }, skipped: 0 });
    expect(ownerTitles(a.net).some((t) => t.includes("손님 기기 3대 중 1대에는 못 갔어요"))).toBe(true);
  });
});

describe("테스트 알림·정정도 같은 문을 지난다 (전에는 이 둘만 승인 없이 바로 손님에게 나갔다)", () => {
  it("테스트 알림: 요청만 생기고 손님에게 0건. 운영자가 보내기를 눌러야 '🧪 테스트'로 가고, 기억은 바뀌지 않는다", async () => {
    const store = new MemoryStore();
    const dev = await fakeDevice("customer-1");
    await addSub(store, dev.sub, "paid", T0 - H);
    await store.setKv(PHASE_STATE_KEY, JSON.stringify({ phase: 2, at: T0 - H, rule: RUBRIC_VERSION }));
    const net = fakeNet();
    const t = await requestTestAlert(store, env, risk(2), T0, net.fn, { marker: "x" });
    expect(t.approval).toMatchObject({ status: "pending", effect: { kind: "test" } });
    expect(net.to(dev.sub.endpoint)).toHaveLength(0);
    expect(visibleReports(await loadReports(store), 0)).toHaveLength(0);
    expect((await decideApproval(store, env, t.approval.id, true, T0 + MIN, net.fn, "app")).ok).toBe(true);
    const got = await dev.decrypt(net.to(dev.sub.endpoint)[0].body as Uint8Array);
    expect(got.title).toMatch(/^🧪 테스트 — 2단계 긴장/);
    expect(got.body.split("\n")[0]).toBe("🧪 테스트 알림 — 실제 변화 아님");
    const st = await stateOf(store);
    expect(st).toMatchObject({ phase: 2 });
    expect(st.sent).toBeUndefined();
    expect(st.lastSentAt).toBeUndefined();
  });

  it("정정: 기억의 단계는 바로 맞추지만, 정정 문구는 승인 요청으로만 간다", async () => {
    const store = new MemoryStore();
    const dev = await fakeDevice("customer-1");
    await addSub(store, dev.sub, "paid", T0 - H);
    await store.setKv(PHASE_STATE_KEY, JSON.stringify({ phase: 4, at: T0 - H, rule: RUBRIC_VERSION }));
    const net = fakeNet();
    const r = await correctPhaseAlert(store, env, risk(2), T0, { title: "정정: 2단계 긴장이에요", body: "앞선 알림은 잘못 읽은 것이었어요.", send: true }, net.fn);
    expect(r).toMatchObject({ reset: { from: 4, to: 2 }, requested: true });
    expect(r.approval?.status).toBe("pending");
    expect(net.to(dev.sub.endpoint)).toHaveLength(0);
    expect((await stateOf(store)).phase).toBe(2);
  });

  it("운영자 길(/api/ops/test-alert)로 불러도 손님 기기로는 0건이고, 승인 길에서 앱 표시(x-kew-client)를 붙여 보내야 간다", async () => {
    const w = await makeWorker({ BARK_KEY: "k" });
    const dev = await fakeDevice("customer-1");
    await addSub(w.store, dev.sub, "paid", Date.now() - H);
    w.net.calls.length = 0;
    const r = await w.call("POST", "/api/ops/test-alert", { auth: true, body: {} });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ requested: true, sentToCustomers: false });
    expect(w.net.to(dev.sub.endpoint)).toHaveLength(0);
    const list = await w.call("GET", "/api/ops/approvals", { auth: true });
    expect(list.json.items).toHaveLength(1);
    expect(list.json.items[0]).toMatchObject({ status: "pending", id: r.json.approval });
    // 로그인 없이는 승인 길을 쓸 수 없다
    expect((await w.call("POST", "/api/ops/approvals", { body: { id: r.json.approval, send: true } })).status).toBe(401);
    expect(w.net.to(dev.sub.endpoint)).toHaveLength(0);
    const ok = await w.call("POST", "/api/ops/approvals", { auth: true, headers: { "x-kew-client": "ops-app" }, body: { id: r.json.approval, send: true } });
    expect(ok.status).toBe(200);
    expect(ok.json.approval).toMatchObject({ status: "sent", by: "app" });
    expect(w.net.to(dev.sub.endpoint)).toHaveLength(1);
  });
});

describe("③ 큰 사건: 어느 주기에서 나간 운영자 알림이든 손님 알림 후보가 된다 (12/10·12/16 실제 발사 때 요청이 생기지 않았다)", () => {
  const ev = (id: string, o: Record<string, unknown> = {}) => ({ id, group: "missile", categories: ["missile_launch"], status: "CONFIRMED", basis: "official", severity: 80, firstDetectedTime: T0, lastUpdatedTime: T0, signalIds: ["s"], title: "북한, 동해상으로 탄도미사일 발사", evidence: [{ id: "s", source: "jcs", sourceKind: "official", category: "missile_launch", title: "합참 \"북한, 동해상으로 탄도미사일 발사\"", detectedTime: T0, severity: 80 }], ...o }) as any;

  it("1분 주기에서 나간 알림을 줄에 세우면, 다음 5분 판정(그 바퀴에는 알림이 없어도)이 꺼내 승인 요청을 만든다. 한 시간이 지나면 버린다", async () => {
    const store = new MemoryStore();
    await store.setKv(PHASE_STATE_KEY, JSON.stringify({ phase: 2, at: T0 - H, rule: RUBRIC_VERSION }));
    await store.putEvents([ev("e1")]);
    expect(await queueEventAlerts(store, [{ eventId: "e1", kind: "new", sent: true }, { eventId: "e9", kind: "new", sent: false }, { eventId: "e8", kind: "correction", sent: true }], T0)).toBe(1);
    expect(JSON.parse((await store.getKv(EVENT_QUEUE_KEY))!)).toEqual([{ id: "e1", at: T0 }]);
    // 5분 판정: 이번 바퀴에는 새 알림도, 이 사건도 묶음에 없다
    const merged = await withQueuedEvents(store, { alerts: [], events: [] }, T0 + 3 * MIN);
    expect(merged.alerts).toEqual([{ eventId: "e1", kind: "new", sent: true }]);
    expect(merged.events.map((e) => e.id)).toEqual(["e1"]);
    const net = fakeNet();
    const r = await notifyCustomerEvent(store, env, risk(2), merged, T0 + 3 * MIN, net.fn);
    expect(r.requested?.title).toMatch(/발사.* · 단계는 그대로 2단계$/);
    expect(r.approval).toMatchObject({ status: "pending", eventId: "cust:e1" });
    // 같은 사건은 다시 묻지 않는다
    expect((await notifyCustomerEvent(store, env, risk(2), await withQueuedEvents(store, { alerts: [], events: [] }, T0 + 8 * MIN), T0 + 8 * MIN, net.fn)).requested).toBeUndefined();
    // 한 시간 뒤에는 줄에서 빠진다
    expect((await withQueuedEvents(store, { alerts: [], events: [] }, T0 + EVENT_QUEUE_MS + MIN)).alerts).toEqual([]);
  });

  it("잘못 잡힌 사건을 [보내지 않기]로 닫은 날에도 다른 진짜 사건은 다시 묻는다. 손님에게 보낸 날은 하루 한 번", async () => {
    const store = new MemoryStore();
    const dev = await fakeDevice("customer-1");
    await addSub(store, dev.sub, "paid", T0 - H);
    await store.setKv(PHASE_STATE_KEY, JSON.stringify({ phase: 2, at: T0 - H, rule: RUBRIC_VERSION }));
    const net = fakeNet();
    const rep = (id: string) => ({ events: [ev(id)], alerts: [{ eventId: id, kind: "new", sent: true }] });
    const a = await notifyCustomerEvent(store, env, risk(2), rep("e1"), T0, net.fn);
    // 대기 중에는 다른 사건으로 또 묻지 않는다
    expect((await notifyCustomerEvent(store, env, risk(2), rep("e2"), T0 + 5 * MIN, net.fn)).requested).toBeUndefined();
    await decideApproval(store, env, a.approval!.id, false, T0 + 10 * MIN, net.fn, "app");
    const b = await notifyCustomerEvent(store, env, risk(2), rep("e2"), T0 + 15 * MIN, net.fn);
    expect(b.requested).toBeDefined();
    expect((await decideApproval(store, env, b.approval!.id, true, T0 + 20 * MIN, net.fn, "app")).ok).toBe(true);
    expect(net.to(dev.sub.endpoint)).toHaveLength(1);
    expect(await stateOf(store)).toMatchObject({ evSent: 1, lastSentAt: T0 + 20 * MIN, phase: 2 });
    // 보낸 날에는 더 묻지 않는다
    expect((await notifyCustomerEvent(store, env, risk(2), rep("e3"), T0 + 2 * H, net.fn)).requested).toBeUndefined();
  });
});
