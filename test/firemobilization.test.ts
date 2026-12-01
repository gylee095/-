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
