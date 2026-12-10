// 12/9 북한 발사: 운영자 알림 2개는 맞았지만 ① 해상보안청의 '발사 뒤' 경보를 '발사 예고'로 적었고 ② 합참+일본 정부 발표가 '미확인'이 돼 손님 승인 요청이 안 생겼고
// ③ '탄도미사일 발사 → 일본 EEZ 밖'으로 단정했고 ④ "中, 北핵실험 전문가 미국인 지진학자 기소"가 '풍계리 얕은 지진'이 됐다
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { briefEvent } from "../src/core/brief.js";
import { correlate } from "../src/core/correlate.js";
import { classifyText } from "../src/core/classify.js";
import { assessText } from "../src/core/collectors/nga.js";
import { postable } from "../src/core/threads.js";

const ev = JSON.parse(readFileSync(new URL("./fixtures/launch_20261209.json", import.meta.url), "utf8"));
const media = ev.evt_1nwuxuv.signals;
const jcg = ev.evt_yegvuq.signals;

describe("12/9 북한 발사", () => {
  it("해상보안청의 0541(발사)·0542(낙하한 듯)는 '쏜 뒤'의 안내다 — 예고가 아니다", () => {
    const a1 = assessText(jcg.find((s: any) => s.title.includes("0541")).summary, "ミサイル発射");
    const a2 = assessText(jcg.find((s: any) => s.title.includes("0542")).summary, "ミサイル発射");
    expect(a1.after).toBe("launched");
    expect(a2.after).toBe("landed");
  });
  it("합참 인용 + 일본 정부 인용이면 같은 언론사로 와도 확인된 발사 → 손님 알림 대상", () => {
    const [e] = correlate(media).filter((x) => x.categories.includes("missile"));
    expect(e.status).not.toBe("UNVERIFIED");
    expect(postable({ ...e, evidence: media }).ok).toBe(true);
  });
  it("보도된 그대로: 무기는 '추정', 낙하는 '듯'이라 '추정'", () => {
    const [e] = correlate(media).filter((x) => x.categories.includes("missile"));
    const b = briefEvent(e, media);
    expect(b.headline).toBe("북한, 탄도미사일 추정 발사 → 동해 · 일본 EEZ 밖 추정");
  });
  it("지진학자 기소 기사는 핵실험 사건이 아니다", () => {
    expect(classifyText("中, 北핵실험 전문가 미국인 지진학자 기소…트럼프 요구 거부")?.category).not.toBe("nuclear_test");
    expect(classifyText("[속보] 북한, 풍계리서 7차 핵실험 강행")?.category).toBe("nuclear_test");
  });
});

describe("운영자가 고른 사건으로 승인 요청 (12/9)", () => {
  it("요청만 만들고 손님에게는 안 간다 · 같은 날 두 번 만들지 않는다", async () => {
    const { MemoryStore } = await import("../src/core/store.js");
    const { requestEventApproval, loadApprovals } = await import("../src/core/phasealert.js");
    const store = new MemoryStore();
    const calls: any[] = [];
    const f = (async (_u: string, init: any) => { calls.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
    const env2 = { BARK_KEY: "k", DASHBOARD_URL: "https://kew.example" } as any;
    const w = { phase: 2, phaseLabel: "긴장", clash30d: { low: 2, high: 4, point: 3 }, usual: { clash: 1.3 }, phaseReasons: [], tripwires: [] } as any;
    const e = { ...ev.evt_1nwuxuv, evidence: media };
    const now = Date.UTC(2026, 11, 9, 8, 30);
    const r = await requestEventApproval(store, env2, w, e, now, f);
    expect(r.ok).toBe(true);
    expect(r.approval!.title).toBe("북한, 탄도미사일 추정 발사 → 동해 · 일본 EEZ 밖 추정 · 단계는 그대로 2단계");
    expect(calls).toHaveLength(1);
    expect(calls[0].title).toMatch(/^👤 나에게만 · 🔔 승인 요청 · 손님 알림: /);
    expect((await requestEventApproval(store, env2, w, e, now + 60_000, f)).ok).toBe(false);
    expect((await loadApprovals(store)).filter((a) => a.status === "pending")).toHaveLength(1);
  });
});
