// 12/12·12/13: 12/9·12/10 발사가 사흘 뒤 '새 사건'으로 다시 알림 / 12/14: '하남시 변환소…중단' 기사 한 건이 '항공사 운항 중단'으로 읽혀 위기 단계
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decideAlerts } from "../src/core/policy.js";
import { matchTripwire } from "../src/core/tripwires.js";
import { briefEvent } from "../src/core/brief.js";
import { assessProximity, heavyOf } from "../src/core/proximity.js";

const ev = JSON.parse(readFileSync(new URL("./fixtures/realert_20261212.json", import.meta.url), "utf8"));
const rebuilt = { ...ev.evt_1p1n5yw, evidence: ev.evt_1p1n5yw.signals };

describe("지난 사건을 새 사건으로 다시 알리지 않는다", () => {
  it("12/9 발사를 사흘 뒤 다시 묶은 사건: 알리지 않는다 · 처음 보도된 그날에는 알린다", () => {
    const later = decideAlerts([rebuilt], [], Date.parse("2026-12-12T16:40:00+09:00"));
    expect(later.send).toHaveLength(0);
    expect(later.suppressed[0].reason).toMatch(/시간 지난 사건/);
    const sameDay = decideAlerts([rebuilt], [], Date.parse("2026-12-09T17:00:00+09:00"));
    expect(sameDay.suppressed.map((s) => s.reason).join()).not.toMatch(/시간 지난 사건/);
  });
});

describe("항공사 운항 중단: 진짜와 가짜", () => {
  it("'하남시, 동서울변환소 증설 강행 방침에 유감…중단해야'는 아니다", () => {
    expect(matchTripwire("하남시, 동서울변환소 증설 강행 방침에 유감…\"중단해야\"")).toBeNull();
  });
  it("진짜 운항 중단 기사는 잡는다", () => {
    for (const t of ["KLM 항공, 인천행 운항 중단", "루프트한자, 서울행 항공편 운항 중단 결정", "외국 항공사들 한국 노선 운항 중단", "Airlines suspend flights to Seoul amid tensions"]) expect(matchTripwire(t)?.tripwire.id, t).toBe("airlines_suspend");
  });
  it("언론 한 곳의 미확인 보도로 걸린 경보 단어는 절반 — 무거운 신호 바닥(위기)을 올리지 않는다", () => {
    const e = { ...ev.evt_j0zc29, signals: undefined };
    const fake = { ...e, title: "외국 항공사들 한국 노선 운항 중단", evidence: [{ ...ev.evt_j0zc29.signals[0], title: "외국 항공사들 한국 노선 운항 중단", tripwire: "airlines_suspend" }] };
    const b = briefEvent(fake, fake.evidence);
    expect(b.unconfirmed).toBe(true);
    const p = assessProximity([], [b], b.at + 3600_000);
    expect(p.phase).toBeLessThan(3);
  });
});
