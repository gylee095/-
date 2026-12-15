// 12/9·12/10 발사 하나가 대시보드 '이전 주요 소식'에 5~8번(다른 번호로) 보이던 것 (docs/INDICATORS.md 0.45)
// 사흘 묶음 창에서 가장 이른 기사가 빠질 때마다 남은 기사들이 새 번호의 사건이 됐다 — 그날 실제로 저장된 사건으로 확인한다
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EVENT_MEMBERS_KEY, correlate, foldOverlapping, keepEventIds } from "../src/core/correlate.js";
import { LOOKBACK_MS, runCycle } from "../src/core/pipeline.js";
import { MemoryStore } from "../src/core/store.js";
import { decideAlerts } from "../src/core/policy.js";
import { briefEvent, mergeFollowUps } from "../src/core/brief.js";
import type { CrisisEvent, Signal } from "../src/core/types.js";

const fx = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8"));
const launch = fx("launch_20261209.json");
const realert = fx("realert_20261212.json");
// 12/9 16:39 처음 저장된 사건(evt_1nwuxuv)과 12/12 다시 묶여 새 번호로 저장된 사건(evt_1p1n5yw) — 같은 발사
const stored = (e: { signals: Signal[] } & CrisisEvent): CrisisEvent => {
  const { signals, ...rest } = e;
  return { ...rest, evidence: signals };
};
const original = stored(launch.evt_1nwuxuv);
const reformed = stored(realert.evt_1p1n5yw);
const jcg = stored(launch.evt_yegvuq);
const allSignals: Signal[] = [...new Map([...original.evidence!, ...reformed.evidence!].map((s) => [s.id, s])).values()].sort((a, b) => a.detectedTime - b.detectedTime);

describe("저장된 중복: 화면에서는 한 사건 (0.45)", () => {
  it("12/9 발사 — 저장된 두 번호(evt_1nwuxuv·evt_1p1n5yw)가 한 사건으로 접힌다 · 처음 번호와 처음 알림 시각이 남는다", () => {
    const out = foldOverlapping([reformed, original, jcg]);
    const strikes = out.filter((e) => e.group === "strike");
    expect(strikes).toHaveLength(1);
    expect(strikes[0].id).toBe("evt_1nwuxuv");
    expect(strikes[0].alertedTime).toBe(original.alertedTime);
    expect(strikes[0].firstDetectedTime).toBe(original.firstDetectedTime);
    // 두 사건의 기사를 모두 근거로 갖는다
    expect(new Set(strikes[0].signalIds)).toEqual(new Set(allSignals.map((s) => s.id)));
    expect(strikes[0].evidence).toHaveLength(allSignals.length);
    // 해상보안청 경보는 겹치는 기사가 없다 — 따로 남는다
    expect(out.find((e) => e.id === "evt_yegvuq")).toBeDefined();
    // 화면의 제목도 하나
    const briefs = foldOverlapping([reformed, original]).map((e) => briefEvent(e, e.evidence!).headline);
    expect(briefs).toHaveLength(1);
  });
  it("겹치지 않는 사건은 그대로 둔다", () => {
    const a = { ...original, id: "evt_a", signalIds: ["x1", "x2"], evidence: undefined };
    const b = { ...original, id: "evt_b", signalIds: ["y1"], evidence: undefined };
    expect(foldOverlapping([a, b]).map((e) => e.id).sort()).toEqual(["evt_a", "evt_b"]);
  });
  it("mergeFollowUps 와 함께 써도 (state.ts 순서) 발사는 하나", () => {
    const enriched = foldOverlapping([reformed, original]).map((e) => ({ ...e, signals: e.evidence!, brief: briefEvent(e, e.evidence!) }));
    expect(mergeFollowUps(enriched)).toHaveLength(1);
  });
});

describe("본 서버에 실제로 저장된 사건 13개 (12/15 /api/state 30일)", () => {
  // 화면 '이전 주요 소식'에 "북한, 탄도미사일 여러 발 발사 → 동해 · 일본 EEZ 밖"이 13번 보였다 — 12/9 발사 8개 번호, 12/10 발사 5개 번호
  const dupes: Record<string, CrisisEvent> = fx("dupes_20261215.json");
  const all = Object.values(dupes);
  it("12/9 발사는 하나(evt_1nwuxuv), 12/10 발사는 하나(evt_171wf38)", () => {
    const out = foldOverlapping(all);
    expect(out.map((e) => e.id).sort()).toEqual(["evt_171wf38", "evt_1nwuxuv"]);
    const day9 = out.find((e) => e.id === "evt_1nwuxuv")!;
    expect(day9.signalIds).toHaveLength(15);
    // 처음 알림 시각은 12/9 의 것 (12/12 다시 묶인 사건의 알림 시각이 아니라)
    expect(day9.alertedTime).toBe(dupes.evt_1nwuxuv.alertedTime);
    // 화면 제목도 둘
    const enriched = out.map((e) => ({ ...e, signals: e.evidence!, brief: briefEvent(e, e.evidence!) }));
    expect(mergeFollowUps(enriched).map((e) => e.brief.headline)).toHaveLength(2);
  });
  it("저장 순서와 상관없이 같은 결과", () => {
    const a = foldOverlapping(all).map((e) => e.id).sort();
    const b = foldOverlapping([...all].reverse()).map((e) => e.id).sort();
    expect(b).toEqual(a);
  });
});

describe("묶음이 바뀌어도 사건 번호를 잇는다 (0.45 근본 수정)", () => {
  it("가장 이른 기사가 창 밖으로 빠져도 같은 번호 — 고치기 전에는 새 번호였다", () => {
    const [first] = correlate(allSignals);
    const kept0 = keepEventIds([first], {});
    const id = kept0.events[0].id;
    // 고치기 전: 첫 기사가 빠지면 번호가 바뀐다
    const [natural] = correlate(allSignals.slice(1));
    expect(natural.id).not.toBe(id);
    let members = kept0.members;
    for (let k = 1; k < allSignals.length - 1; k++) {
      const r = keepEventIds(correlate(allSignals.slice(k)), members);
      expect(r.events).toHaveLength(1);
      expect(r.events[0].id).toBe(id);
      expect(r.aging.has(id)).toBe(true); // 새 기사 없이 빠지는 중 — 저장된 온전한 기록을 덮어쓰지 않는다
      members = r.members;
    }
  });
  it("같은 시각에 따로 생긴 두 사건은 서로 번호를 빼앗지 않는다", () => {
    const other: Signal = { ...allSignals[0], id: "rss_breaking:other1", category: "nuclear_test", title: "다른 사건" };
    const other2: Signal = { ...other, id: "rss_breaking:other2", title: "다른 사건 후속" };
    const r0 = keepEventIds(correlate([...allSignals, other, other2]), {});
    const ids0 = r0.events.map((e) => e.id).sort();
    const r1 = keepEventIds(correlate([...allSignals.slice(1), other2]), r0.members);
    expect(r1.events.map((e) => e.id).sort()).toEqual(ids0);
  });

  it("실제 주기로 돌려 보면: 12/9 부터 12/13 까지 저장된 발사 사건은 하나뿐이고, 사흘 뒤 다시 알리지 않는다", async () => {
    const store = new MemoryStore();
    const start = Date.parse("2026-12-09T16:40:00+09:00");
    const end = Date.parse("2026-12-13T00:00:00+09:00");
    const alerts: string[] = [];
    for (let now = start; now <= end; now += 20 * 60_000) {
      const arrived = allSignals.filter((s) => s.detectedTime <= now);
      const r = await runCycle({}, store, { now, dryRun: true, collect: async () => [{ source: "rss_breaking", ok: true, rawCount: arrived.length, signals: arrived, fetchedAt: now }] as never });
      alerts.push(...r.alerts.map((a) => a.eventId));
    }
    const launches = (await store.getEvents(0)).filter((e) => e.group === "strike");
    expect(launches.map((e) => e.id)).toEqual([launches[0].id]);
    // 저장된 기록은 기사가 창 밖으로 빠져도 온전하다 (모든 기사)
    expect(launches[0].signalIds).toHaveLength(allSignals.length);
    expect(new Set(alerts).size).toBeLessThanOrEqual(1);
    const kv = JSON.parse((await store.getKv(EVENT_MEMBERS_KEY)) ?? "{}");
    // 모든 기사가 창 밖으로 나가면 기억에서도 지운다
    expect(Object.keys(kv)).toHaveLength(0);
    expect(end - allSignals[allSignals.length - 1].detectedTime).toBeGreaterThan(LOOKBACK_MS);
  });

  it("번호를 이었으니 알림 기록이 그대로 걸린다 — '이미 알림 발송된 사건'", () => {
    const [first] = correlate(allSignals);
    const k0 = keepEventIds([first], {});
    const later = keepEventIds(correlate(allSignals.slice(3)), k0.members).events[0];
    const hist = [{ eventId: k0.events[0].id, sentAt: Date.parse("2026-12-09T16:39:00+09:00"), status: first.status, severity: first.severity, title: "t", body: "b", channel: "c", ok: true }];
    const d = decideAlerts([later], hist, Date.parse("2026-12-12T16:40:00+09:00"));
    expect(d.send).toHaveLength(0);
    expect(d.suppressed[0].reason).toBe("이미 알림 발송된 사건");
  });
});
