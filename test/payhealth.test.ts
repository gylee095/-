// 12/16: 페이앱 통보 형식이 바뀌어 결제 시도 7건이 모두 막혔는데, 손님 댓글로 알았다 — 이제 운영자가 바로 안다
import { describe, expect, it } from "vitest";
import { MemoryStore } from "../src/core/store.js";
import { payHealthOf, recordReject, stuckAlertDue, payProblemPush } from "../src/core/payhealth.js";

const H = 3600_000, NOW = Date.parse("2026-12-16T23:10:00+09:00");
const order = (min: number, status = "created", x: object = {}) => ({ orderId: `k${min}`, claim: "c", amount: 4900, status, createdAt: NOW - min * 60_000, devices: [], ...x }) as any;

describe("결제가 막히면 바로 안다", () => {
  it("12/16 그날: 끝나지 않은 주문 7건·성공 0건 → 문제", () => {
    const orders = [285, 283, 280, 279, 279, 171, 6].map((m) => order(m)); // 18:24~23:04
    const h = payHealthOf(orders, [{ at: NOW - 6 * 60_000, reason: "통보 시각이 범위를 벗어남" }], NOW);
    expect(h).toMatchObject({ problem: true, rejects24h: 1, stuck24h: 6, paid24h: 0 }); // 방금 만든 주문(6분)은 아직 진행 중으로 본다... 15분 안
    expect(h.line).toMatch(/결제통보 거절 1건 \(통보 시각이 범위를 벗어남 1\).*끝나지 않은 주문 6건 · 그 사이 성공한 결제 없음/);
  });
  it("평소: 한두 명이 결제창을 열고 그만둔 것은 문제가 아니다 · 성공한 결제 앞의 것은 세지 않는다 · 본인 주문은 빼고", () => {
    expect(payHealthOf([order(300), order(200)], [], NOW).problem).toBe(false);
    expect(payHealthOf([order(300), order(290), order(280), order(100, "paid", { paidAt: NOW - 99 * 60_000 })], [], NOW).problem).toBe(false);
    expect(payHealthOf([order(300, "created", { own: true }), order(290, "created", { own: true }), order(280, "created", { own: true })], [], NOW).problem).toBe(false);
  });
  it("거절 알림은 같은 사유면 한 시간에 한 번 · 끝나지 않은 주문 알림은 여섯 시간에 한 번", async () => {
    const store = new MemoryStore();
    expect((await recordReject(store, "통보 시각이 범위를 벗어남", NOW)).notify).toBe(true);
    expect((await recordReject(store, "통보 시각이 범위를 벗어남", NOW + 10 * 60_000)).notify).toBe(false);
    expect((await recordReject(store, "해시 불일치", NOW + 11 * 60_000)).notify).toBe(true);
    expect((await recordReject(store, "통보 시각이 범위를 벗어남", NOW + 61 * 60_000)).count24h).toBe(4);
    const h = payHealthOf([285, 283, 280].map((m) => order(m)), [], NOW);
    expect(await stuckAlertDue(store, h, NOW)).toBe(true);
    expect(await stuckAlertDue(store, h, NOW + 2 * H)).toBe(false);
    expect(await stuckAlertDue(store, h, NOW + 7 * H)).toBe(true);
  });
  it("알림 문구: 운영자에게 무엇을 하라는지", () => {
    const m = payProblemPush("페이앱 결제통보 거절: 해시 불일치", { line: "최근 24시간 거절 2건" }, "https://k.example");
    expect(m.title).toBe("💳 결제 막힘 — 페이앱 결제통보 거절: 해시 불일치");
    expect(m.body).toMatch(/결제 막혔대/);
  });
});
