// 12/1: 소방청의 산불 '국가동원령'이 전쟁 동원령으로 읽혀 손님에게 '4단계 임박' 알림이 나갔다
import { describe, expect, it } from "vitest";
import { matchTripwire } from "../src/core/tripwires.js";

describe("동원령: 전쟁과 재난을 가른다", () => {
  it("소방 당국의 산불·화재 국가동원령은 경보 단어가 아니다", () => {
    for (const t of [
      "[속보] 소방 당국, 강릉 성산면 산불 국가동원령 발령",
      "소방청, 울산 대형 화재에 국가동원령 하달",
      "산불 확산에 전국 소방 국가동원령 발령…대응 3단계",
    ]) expect(matchTripwire(t), t).toBeNull();
  });
  it("전쟁·전시 동원령은 그대로 잡는다", () => {
    expect(matchTripwire("[속보] 정부, 국가동원령 선포…전시 체제 돌입")?.tripwire.id).toBe("kr_mobilization");
    expect(matchTripwire("국방부, 예비군 동원령 하달")?.tripwire.id).toBe("kr_mobilization");
  });
});

describe("이미 저장된 산불 사건도 지금 규칙으로 다시 본다 (12/1)", async () => {
  const { readFileSync } = await import("node:fs");
  const { briefEvent, currentThreat } = await import("../src/core/brief.js");
  const e = JSON.parse(readFileSync(new URL("./fixtures/fire_mobilization_20261201.json", import.meta.url), "utf8"));
  it("그날 저장된 사건(수집 때 '한국 동원령'으로 저장됨): 경보 단어 없음, 위험도 '심각'이 아니다", () => {
    const b = briefEvent(e, e.signals);
    expect(b.posture).toBeUndefined();
    expect(b.danger.level).toBeLessThan(3);
  });
  it("화면 맨 위 띠도 '경계'가 아니다", () => {
    const b = briefEvent(e, e.signals);
    expect(currentThreat([b], b.at + 3600_000).level).toBeLessThan(3);
  });
});
