// 유료 알림 (2026-11-04, 결제사 페이앱 2026-11-05): 4,900원 1회 결제 → 활성화 코드 → 휴대폰에서 코드로 알림 켜기 → 'paid' 구독.
// 토스는 가입비 22만 원 + 연 11만 원이라 쓰지 않는다. 페이앱은 가입비·연회비 없이 건당 수수료만(비사업자 4%).
// 돈이 오가는 길의 원칙:
//  1. 결제 확정은 페이앱 서버가 우리 서버로 보내는 결제통보(feedbackurl)로만 한다. 브라우저가 "결제됐다"고 말하는 것은 믿지 않는다.
//     통보는 연동 VALUE(비밀)·해시(sha256(아이디+시각+결제KEY))·금액이 모두 맞아야 받는다.
//  2. 코드는 결제완료 통보 뒤 서버만 만든다. 코드는 기기 3대까지(가족), 환불·승인취소되면 즉시 무효.
//  3. 연동 KEY·연동 VALUE·결제KEY 는 서버 안에서만 쓰고 어디에도 적지 않는다. 브라우저에는 판매자 아이디만 간다.
import { updateJson, type KvStore, type Store } from "./store.js";

export const PRICE_KRW = 4900;
export const PRODUCT_NAME = "한반도 조기경보 알림 — 평생";
export const SHOP_NAME = "한반도 조기경보";
/** 코드 하나로 켤 수 있는 기기 수 (본인 폰 + 가족 기기) */
export const DEVICES_PER_CODE = 3;
export const ORDERS_KEY = "billing:orders";
export const PAYAPP_API = "https://api.payapp.kr/oapi/v2";
/** 결제수단: 즉시 확정되는 것만 (가상계좌는 입금을 기다려야 해서 뺀다) */
export const PAYAPP_PAYTYPES = "card,kakaopay,naverpay,tosspay,applepay,payco,smilepay,phone";

export interface PayAppConfig {
  userid: string;
  linkkey: string;
  linkval: string;
  /** 결제KEY — 통보 해시 검증·취소 API 해시에 쓴다 */
  requestkey: string;
}

export function payAppConfig(env: { PAYAPP_USERID?: string; PAYAPP_LINKKEY?: string; PAYAPP_LINKVAL?: string; PAYAPP_REQUESTKEY?: string }): PayAppConfig | undefined {
  if (!env.PAYAPP_USERID || !env.PAYAPP_LINKKEY || !env.PAYAPP_LINKVAL || !env.PAYAPP_REQUESTKEY) return undefined;
  return { userid: env.PAYAPP_USERID, linkkey: env.PAYAPP_LINKKEY, linkval: env.PAYAPP_LINKVAL, requestkey: env.PAYAPP_REQUESTKEY };
}

export interface Order {
  orderId: string;
  /** 결제 완료 화면이 코드를 받아 갈 때 쓰는 일회용 열쇠 — 주문번호만 알아서는 코드를 못 본다 */
  claim: string;
  /** 활성화 코드 — 결제완료 통보 뒤에만 생긴다 */
  code?: string;
  amount: number;
  status: "created" | "paid" | "failed" | "refunded";
  createdAt: number;
  paidAt?: number;
  refundedAt?: number;
  /** 페이앱 결제요청번호 — 취소에 쓴다 */
  mulNo?: string;
  /** 이 코드로 알림을 켠 구독 주소(기기) */
  devices: string[];
  /** 신용카드 매출전표 주소 (비밀 없음) */
  receiptUrl?: string;
  /** 결제 순간에 준 첫 리포트 (reports.ts) */
  startReportId?: string;
  /** 운영자가 화면 확인용으로 붙인 예시 리포트 (이 주문에서만 보인다) */
  extraReportIds?: string[];
  /** 운영자 본인의 결제 (11/18 사용자: "이용 중 3명 중 1명은 나다 — 빼 줘야 한다") — 손님 수·매출 합계에서 뺀다. 알림·알림함은 그대로 쓴다 */
  own?: boolean;
  /** 결제를 시작한 곳 — 기기·브라우저 종류만 (예: "ios:threads"). 손님이 어디서 들어와 어디까지 갔는지 세려는 것 (11/18) */
  via?: string;
  /** 알림을 켠 곳 — 켤 때마다 하나씩. 환불로 기기 목록이 비워져도 남는다 */
  viaOn?: string[];
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 헷갈리는 0/O, 1/I 뺌

function randomCode(groups = 3, len = 4): string {
  const bytes = crypto.getRandomValues(new Uint8Array(groups * len));
  let s = "";
  for (let i = 0; i < bytes.length; i++) {
    if (i && i % len === 0) s += "-";
    s += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return s;
}

const randomToken = (bytes = 18) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

export const newOrderId = () => `kew_${Date.now().toString(36)}_${randomCode(1, 6)}`;

export async function loadOrders(store: Pick<Store, "getKv">): Promise<Order[]> {
  const raw = await store.getKv(ORDERS_KEY);
  return raw ? (JSON.parse(raw) as Order[]) : [];
}

/** 결제창만 열고 닫은 주문을 남겨 두는 최대 수 · 결제 링크까지 받은 주문을 남겨 두는 기간과 최대 수 */
export const FRESH_UNPAID_MAX = 300;
export const REQUESTED_KEEP_MS = 30 * 86400_000;
export const REQUESTED_MAX = 2000;

/**
 * 저장할 주문 고르기 (12/17 점검). 결제·환불·취소된 주문은 절대 버리지 않는다 — 전에는 '최근 5,000건'만 남겨, 로그인 없이 만들 수 있는
 * 미결제 주문 5,000건이면 결제한 손님 주문이 전부 밀려났다(코드·기기·환불에 필요한 번호까지).
 * 미결제 주문만 줄인다: 결제창만 열고 닫은 것은 하루·최근 300건, 페이앱이 결제 링크를 보낸 것(번호 있음)은 30일 — 다음 날 그 링크로 결제해도 코드가 나오게.
 */
export function ordersToKeep(orders: Order[], now: number): Order[] {
  const requested = orders.filter((o) => o.status === "created" && o.mulNo && now - o.createdAt < REQUESTED_KEEP_MS).slice(-REQUESTED_MAX);
  const fresh = orders.filter((o) => o.status === "created" && !o.mulNo && now - o.createdAt < 24 * 3600_000).slice(-FRESH_UNPAID_MAX);
  const keep = new Set<Order>([...requested, ...fresh]);
  return orders.filter((o) => o.status !== "created" || keep.has(o)); // 순서는 만든 순서 그대로
}

/**
 * 주문 목록을 고칠 때는 늘 이 길로 (12/17 점검). 주문 전체가 KV 한 줄이라, 전에는 '읽고 → 고치고 → 통째로 쓰기' 사이에 들어온
 * 다른 결제·기기 등록이 조용히 덮여 사라질 수 있었다(결제했는데 코드가 없는 주문). 이제 그 사이 줄이 바뀌었으면 새로 읽어 다시 한다.
 * fn 은 받은 목록을 그 자리에서 고쳐도 된다(시도마다 새로 읽은 사본이다). changed 가 아니면 쓰지 않는다.
 */
function mutateOrders<R>(store: KvStore, now: number, fn: (orders: Order[]) => { changed?: boolean; result: R }): Promise<R> {
  return updateJson<Order[], R>(store, ORDERS_KEY, () => [], (orders) => {
    const r = fn(orders);
    return { next: r.changed ? ordersToKeep(orders, now) : undefined, result: r.result };
  });
}

// ── 어디서 들어와 어디까지 갔나 (11/18 사용자: 가입 흐름을 더 고치기 전에 숫자부터 보자) ──
// 주문마다 결제를 시작한 곳과 알림을 켠 곳을 '기기·브라우저 종류'로만 남긴다. 누구인지 알 수 있는 정보(주소·기기 이름·전체 UA)는 남기지 않는다.
const VIA_KO: Record<string, string> = {
  threads: "스레드 앱 안", kakao: "카카오톡 안", instagram: "인스타그램 안", inapp: "다른 앱 안", chrome: "크롬", samsung: "삼성 인터넷", safari: "사파리", app: "홈 화면 앱·기타", other: "기타",
};
const OS_KO: Record<string, string> = { ios: "아이폰", android: "안드로이드", desktop: "컴퓨터" };
/** User-Agent 를 '기기:브라우저' 한 낱말로 줄인다. 아이폰의 홈 화면 앱은 UA 에 Safari 표시가 없어 'ios:app' 이 된다 */
export function browserKind(ua: string | null | undefined): string {
  const u = ua ?? "";
  const os = /iPhone|iPad|iPod/.test(u) ? "ios" : /Android/.test(u) ? "android" : "desktop";
  const br = /Barcelona/i.test(u) ? "threads" : /KAKAOTALK/i.test(u) ? "kakao" : /Instagram/i.test(u) ? "instagram" : /FBAN|FBAV|NAVER\(inapp|Line\/|DaumApps|BAND\/|everytimeApp/i.test(u) ? "inapp"
    : /SamsungBrowser/.test(u) ? "samsung" : /CriOS|Chrome\//.test(u) && !/; wv\)/.test(u) ? "chrome" : os === "android" && /; wv\)/.test(u) ? "inapp"
    : /Safari\//.test(u) && os !== "android" ? "safari" : os === "ios" ? "app" : "other";
  return `${os}:${br}`;
}
export const viaLabel = (via: string): string => { const [os, br] = via.split(":"); return `${OS_KO[os] ?? os} · ${VIA_KO[br] ?? br}`; };
/** 결제를 시작한 곳별로: 시작 → 결제 → 알림 켬. 운영자 본인 주문은 뺀다. 기록이 생긴 뒤(11/18)의 주문만 센다 */
export function funnelOf(orders: Order[]): { via: string; label: string; started: number; paid: number; enabled: number; refunded: number }[] {
  const m = new Map<string, { started: number; paid: number; enabled: number; refunded: number }>();
  for (const o of orders) {
    if (!o.via || o.own) continue;
    const r = m.get(o.via) ?? { started: 0, paid: 0, enabled: 0, refunded: 0 };
    r.started++;
    if (o.status === "paid" || o.status === "refunded") r.paid++;
    if (o.devices.length || o.viaOn?.length) r.enabled++;
    if (o.status === "refunded") r.refunded++;
    m.set(o.via, r);
  }
  return [...m.entries()].map(([via, r]) => ({ via, label: viaLabel(via), ...r })).sort((a, b) => b.started - a.started);
}

/** 결제창을 열기 전에 주문을 만든다 — 금액은 서버가 정한다 */
export async function createOrder(store: KvStore, now: number, via?: string): Promise<Order> {
  const o: Order = { orderId: newOrderId(), claim: randomToken(), amount: PRICE_KRW, status: "created", createdAt: now, devices: [], ...(via ? { via } : {}) };
  return mutateOrders(store, now, (orders) => { orders.push(o); return { changed: true, result: o }; });
}

/** 결제 완료 화면용: 주문번호 + 일회용 열쇠가 맞을 때만 상태와 코드를 준다 */
export async function orderStatus(store: Pick<Store, "getKv">, orderId: string, claim: string): Promise<{ status: Order["status"]; code?: string; receiptUrl?: string } | undefined> {
  const o = (await loadOrders(store)).find((x) => x.orderId === orderId);
  if (!o || !safeEqual(o.claim, claim)) return undefined;
  return o.status === "paid" ? { status: o.status, code: o.code, receiptUrl: o.receiptUrl } : { status: o.status };
}

// ── 페이앱 ──

function safeEqual(a: string | undefined, b: string | undefined): boolean {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function sha256Hex(s: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 페이앱 시각 형식 yyyymmddhhiiss (한국 시각) */
export function payAppTime(ms: number): string {
  return new Date(ms + 9 * 3600_000).toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

function parsePayAppTime(s: string): number | undefined {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s ?? "");
  if (!m) return undefined;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - 9 * 3600_000;
}

export const payAppHash = (userid: string, time: string, requestkey: string) => sha256Hex(userid + time + requestkey);

/** 통보 시각 허용 폭 — 페이앱 요청 규칙(±15분)보다 넉넉히: 재시도(최대 10회) 통보가 늦게 와도 받는다. 같은 통보가 여러 번 와도 결과는 같다 */
export const NOTICE_SKEW_MS = 30 * 60_000;

/** 돈이 실제로 오간 상태: 결제완료(4)와 승인취소·부분취소(9·64·70·71) */
const FINAL_STATES = new Set([4, 9, 64, 70, 71]);

/**
 * 결제통보가 진짜 페이앱에서 왔는지: 아이디·연동 KEY·연동 VALUE 일치, (시각·해시가 왔으면) 해시 일치와 시각이 지금 근처.
 * requireHash: 결제완료·취소 통보는 해시가 반드시 있어야 한다 (환경 변수 PAYAPP_REQUIRE_HASH — 아래 NoticeShape 기록으로 페이앱이 늘 해시를 보내는 것이 확인된 뒤에 켠다)
 */
export async function verifyPayAppNotice(cfg: PayAppConfig, f: Record<string, string>, now: number, opts?: { requireHash?: boolean }): Promise<{ ok: true; hashed: boolean } | { ok: false; reason: string }> {
  if (!safeEqual(f.userid, cfg.userid) || !safeEqual(f.linkkey, cfg.linkkey) || !safeEqual(f.linkval, cfg.linkval)) return { ok: false, reason: "연동 정보 불일치" };
  // 12/16: 페이앱 결제통보에 시각(responsedate)·해시(hash)가 오지 않게 바뀌었다 — 그날 결제 시도 7건이 모두 '통보 시각이 범위를 벗어남'으로 거절돼
  // 손님 화면에 '고객사 응답 실패 70080'이 떴다. 이제 두 칸이 없으면 비밀값인 연동 KEY·VALUE(+아이디) 일치로 진짜 통보로 본다(페이앱 안내의 기본 확인 방법).
  // 두 칸이 오면 예전처럼 시각·해시까지 맞아야 한다. 금액·주문 확인은 그대로다(handlePayAppNotice).
  if (!f.responsedate && !f.hash) {
    if (opts?.requireHash && FINAL_STATES.has(Number(f.pay_state))) return { ok: false, reason: "결제완료·취소 통보에 해시가 없음" };
    return { ok: true, hashed: false };
  }
  const t = parsePayAppTime(f.responsedate);
  if (t === undefined || Math.abs(now - t) > NOTICE_SKEW_MS) return { ok: false, reason: "통보 시각이 범위를 벗어남" };
  const want = await payAppHash(cfg.userid, f.responsedate, cfg.requestkey);
  if (!safeEqual((f.hash ?? "").toLowerCase(), want)) return { ok: false, reason: "해시 불일치" };
  return { ok: true, hashed: true };
}

// ── 통보의 생김새 기록 (12/17 점검) ──
// 연동 KEY·VALUE 는 페이앱이 통보에 실어 보내는 값이라, 해시가 없는 통보는 그 두 값을 아는 쪽이 꾸며 낼 수 있다(결제 없이 코드 받기).
// 해시를 늘 요구하면 막을 수 있지만, 12/16 처럼 페이앱이 칸을 빼면 진짜 결제가 전부 막힌다 — 손님 돈은 나가고 코드는 안 나오는 쪽이 더 나쁘다.
// 그래서 먼저 '페이앱이 상태별로 실제 무엇을 보내는지'를 쌓는다: 상태마다 받은 수·해시가 있던 수·칸 이름·보낸 곳(통신망 번호).
// 결제완료 통보가 평소와 다르면(늘 해시가 오다가 없이 옴 · 처음 보는 곳에서 옴) 받되 운영자에게 '확인해 달라'고 알린다. 며칠 쌓인 기록으로 해시가 늘 온다는 것이 확인되면 PAYAPP_REQUIRE_HASH 로 잠근다.
export const NOTICE_SHAPE_KEY = "billing:notice_shape";
export interface NoticeShape {
  states: Record<string, { n: number; hashed: number; at: number; fields: string[] }>;
  /** 결제완료·취소 통보를 보낸 곳(통신망 번호 → 횟수) */
  from: Record<string, number>;
}
export const loadNoticeShape = async (store: Pick<Store, "getKv">): Promise<NoticeShape> => {
  try { const o = JSON.parse((await store.getKv(NOTICE_SHAPE_KEY)) ?? "{}") as Partial<NoticeShape>; return { states: o.states ?? {}, from: o.from ?? {} }; } catch { return { states: {}, from: {} }; }
};
/** 이 통보가 지금까지 받은 것과 다른 점 (없으면 undefined). 기록이 세 번 이상 쌓인 뒤에만 말한다 */
export function unusualNotice(shape: NoticeShape, state: number, hashed: boolean, from?: string): string | undefined {
  if (!FINAL_STATES.has(state)) return undefined;
  const finals = Object.entries(shape.states).filter(([s]) => FINAL_STATES.has(Number(s))).map(([, v]) => v);
  const n = finals.reduce((a, v) => a + v.n, 0), h = finals.reduce((a, v) => a + v.hashed, 0);
  if (!hashed && n >= 3 && h === n) return "지금까지는 해시가 늘 있었는데 이번에는 없어요";
  const seen = Object.values(shape.from).reduce((a, v) => a + v, 0);
  if (from && seen >= 3 && !shape.from[from]) return "처음 보는 곳에서 온 통보예요";
  return undefined;
}
async function recordNoticeShape(store: KvStore, f: Record<string, string>, hashed: boolean, now: number, from?: string): Promise<void> {
  const state = Number(f.pay_state);
  await updateJson<Partial<NoticeShape>, void>(store, NOTICE_SHAPE_KEY, () => ({}), (cur) => {
    const states = { ...(cur.states ?? {}) }, src = { ...(cur.from ?? {}) };
    const s = states[String(state)] ?? { n: 0, hashed: 0, at: 0, fields: [] };
    states[String(state)] = { n: s.n + 1, hashed: s.hashed + (hashed ? 1 : 0), at: now, fields: Object.keys(f).sort().slice(0, 60) };
    if (from && FINAL_STATES.has(state)) src[from] = (src[from] ?? 0) + 1;
    return { next: { states, from: src }, result: undefined };
  });
}

export type NoticeResult =
  | { reply: "SUCCESS"; action: "requested" | "paid" | "already" | "waiting" | "request_canceled" | "ignored"; order?: Order; unusual?: string }
  | { reply: "SUCCESS"; action: "revoked"; order: Order; devices: string[]; unusual?: string }
  | { reply: "FAIL"; reason: string };

/**
 * 결제통보 처리. 응답이 'SUCCESS' 여야 페이앱이 결제를 진행·완료로 본다(아니면 재시도).
 * 금액이 주문과 다르면 요청 단계(pay_state=1)에서 거절해 결제 자체가 진행되지 않게 한다 — 브라우저가 금액을 바꿔도 소용없다.
 * meta.from: 통보를 보낸 곳(통신망 번호) — 기록과 '평소와 다른 통보' 판단에만 쓴다.
 */
export async function handlePayAppNotice(store: KvStore, cfg: PayAppConfig, f: Record<string, string>, now: number, meta?: { from?: string; requireHash?: boolean }): Promise<NoticeResult> {
  const v = await verifyPayAppNotice(cfg, f, now, { requireHash: meta?.requireHash });
  if (!v.ok) return { reply: "FAIL", reason: v.reason };
  const state = Number(f.pay_state);
  const shape = await loadNoticeShape(store).catch(() => ({ states: {}, from: {} }) as NoticeShape);
  const res = await mutateOrders<NoticeResult>(store, now, (orders) => {
    const o = orders.find((x) => x.orderId === f.var1);
    if (!o) return { result: { reply: "FAIL", reason: "주문 없음" } };
    // 결제요청번호(mul_no)는 결제 전에 바뀔 수 있다: 페이앱 결제창은 한 주문에서 요청을 두 번 만들기도 한다(창을 열 때, 번호를 넣고 문자를 보낼 때 — 11/5 실제 시도).
    // 그래서 요청 단계에서는 최신 번호로 바꿔 두고, 결제완료는 어느 요청으로 결제됐든 받고 그 번호를 기록하며, 취소는 '결제된 그 번호'의 취소만 반영한다.
    const priceOk = Number(f.price) === o.amount;
    switch (state) {
      case 1: // 요청 — 금액 확인 후 결제 진행 허락
        if (!priceOk) return { result: { reply: "FAIL", reason: "금액이 주문과 다름" } };
        if (o.status !== "created") return { result: { reply: "SUCCESS", action: "already", order: o } };
        if (f.mul_no && o.mulNo !== f.mul_no) { o.mulNo = f.mul_no; return { changed: true, result: { reply: "SUCCESS", action: "requested", order: o } }; }
        return { result: { reply: "SUCCESS", action: "requested", order: o } };
      case 4: // 결제완료 → 코드 발급 (같은 통보가 다시 와도 코드는 하나)
        if (!priceOk) return { result: { reply: "FAIL", reason: "금액이 주문과 다름" } };
        if (o.status === "paid" || o.status === "refunded") return { result: { reply: "SUCCESS", action: "already", order: o } };
        // 결제 하나로 코드 하나 (12/17 점검): 이미 다른 주문의 결제로 기록된 결제번호면 받지 않는다 — 진짜 통보 하나를 주문번호만 바꿔 다시 쓰는 것을 막는다
        if (f.mul_no && orders.some((x) => x !== o && x.mulNo === f.mul_no && (x.status === "paid" || x.status === "refunded"))) return { result: { reply: "FAIL", reason: "이미 다른 주문에 쓰인 결제번호" } };
        o.status = "paid";
        o.paidAt = now;
        o.mulNo = f.mul_no;
        o.receiptUrl = f.csturl || undefined;
        o.code = randomCode();
        return { changed: true, result: { reply: "SUCCESS", action: "paid", order: o } };
      case 10: // 결제대기(가상계좌 입금 전) — 막아 두었지만 오면 기다린다
        return { result: { reply: "SUCCESS", action: "waiting", order: o } };
      case 8:
      case 16:
      case 31:
      case 32: // 요청취소 — 결제 전, 지금 기다리는 그 요청이 취소됐을 때만 주문을 접는다
        if (o.status === "created" && (!o.mulNo || o.mulNo === f.mul_no)) { o.status = "failed"; return { changed: true, result: { reply: "SUCCESS", action: "request_canceled", order: o } }; }
        return { result: { reply: "SUCCESS", action: "request_canceled", order: o } };
      case 9:
      case 64:
      case 70:
      case 71: {
        // 승인취소·부분취소 (페이앱 관리 화면에서 취소해도 여기로 온다) → '결제된 그 요청'의 취소일 때만 코드 무효, 켠 기기 목록을 돌려준다
        if (o.status === "refunded") return { result: { reply: "SUCCESS", action: "already", order: o } };
        if (o.status !== "paid" || o.mulNo !== f.mul_no) return { result: { reply: "SUCCESS", action: "ignored", order: o } };
        const devices = o.devices;
        o.status = "refunded";
        o.refundedAt = now;
        o.devices = [];
        return { changed: true, result: { reply: "SUCCESS", action: "revoked", order: o, devices } };
      }
      default:
        return { result: { reply: "SUCCESS", action: "ignored", order: o } };
    }
  });
  if (res.reply === "FAIL") return res;
  await recordNoticeShape(store, f, v.hashed, now, meta?.from).catch(() => undefined);
  // 평소와 다른 결제완료·취소 통보는 받되(진짜 결제를 막는 쪽이 더 나쁘다) 운영자에게 확인을 부탁한다 — 같은 통보가 다시 온 것(already)은 말하지 않는다
  const unusual = res.action === "paid" || res.action === "revoked" ? unusualNotice(shape, state, v.hashed, meta?.from) : undefined;
  return unusual ? { ...res, unusual } : res;
}

/** 페이앱 응답(URL 인코딩 쿼리)을 읽는다 */
const parseQuery = (s: string) => Object.fromEntries(new URLSearchParams(s));

/** 결제 취소 API (전체 취소). 성공하면 페이앱이 승인취소 통보도 보낸다 — 처리는 어느 쪽이 먼저 와도 같다 */
export async function cancelWithPayApp(cfg: PayAppConfig, mulNo: string, memo: string, now: number, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; error?: string }> {
  try {
    const requestdate = payAppTime(now);
    const body = new URLSearchParams({
      cmd: "paycancel",
      userid: cfg.userid,
      linkkey: cfg.linkkey,
      requestdate,
      hash: await payAppHash(cfg.userid, requestdate, cfg.requestkey),
      mul_no: mulNo,
      cancelmemo: memo.slice(0, 100),
      partcancel: "0",
    });
    const res = await fetchImpl(PAYAPP_API, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" }, body: body.toString() });
    const r = parseQuery(await res.text());
    if (r.state !== "1") return { ok: false, error: `${r.errno ?? res.status} ${r.errorMessage ?? ""}`.trim() };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e).slice(0, 160) };
  }
}

/** 결제 순간의 첫 리포트를 주문에 붙인다 */
export async function attachStartReport(store: KvStore, orderId: string, reportId: string, now: number): Promise<void> {
  await mutateOrders(store, now, (orders) => {
    const o = orders.find((x) => x.orderId === orderId);
    if (!o || o.startReportId) return { result: undefined };
    o.startReportId = reportId;
    return { changed: true, result: undefined };
  });
}

/** 운영자: 예시 리포트를 이 주문에 붙이거나 뗀다 */
/** 운영자 본인의 결제로 표시하거나 푼다 (주문번호 또는 결제 시각 'MM-DD HH:MM' 로 찾는다 — 코드를 주고받지 않게) */
export async function markOwn(store: KvStore, q: { orderId?: string; paidAt?: string }, own: boolean, now: number): Promise<Order | undefined> {
  const kst = (ms?: number) => (ms ? new Date(ms + 9 * 3600_000).toISOString().slice(5, 16).replace("T", " ") : "");
  return mutateOrders(store, now, (orders) => {
    const hit = orders.filter((x) => x.status === "paid" && ((q.orderId && x.orderId === q.orderId) || (q.paidAt && kst(x.paidAt) === q.paidAt)));
    if (hit.length !== 1) return { result: undefined }; // 없거나 여럿이면 표시하지 않는다
    if (own) hit[0].own = true; else delete hit[0].own;
    return { changed: true, result: hit[0] };
  });
}

export async function setExtraReports(store: KvStore, orderId: string, ids: string[], now: number): Promise<boolean> {
  return mutateOrders(store, now, (orders) => {
    const o = orders.find((x) => x.orderId === orderId);
    if (!o) return { result: false };
    o.extraReportIds = ids;
    return { changed: true, result: true };
  });
}

/** 알림함: 결제된 코드의 주문 (환불·없는 코드는 undefined) */
export async function paidOrderByCode(store: Pick<Store, "getKv">, code: string): Promise<Order | undefined> {
  const norm = normalizeCode(code ?? "");
  const o = (await loadOrders(store)).find((x) => x.code === norm);
  return o && o.status === "paid" ? o : undefined;
}

export const normalizeCode = (c: string) => c.toUpperCase().replace(/[^A-Z2-9]/g, "").replace(/(.{4})(?=.)/g, "$1-");

/** 코드로 기기를 등록한다. 결제된 주문의 코드여야 하고, 기기 수 상한을 넘지 않아야 한다. 같은 기기는 다시 등록해도 한 자리 */
export async function redeemCode(store: KvStore, code: string, endpoint: string, now = Date.now(), via?: string, live?: Set<string>): Promise<{ ok: true; order: Order } | { ok: false; reason: string }> {
  const norm = normalizeCode(code);
  return mutateOrders<{ ok: true; order: Order } | { ok: false; reason: string }>(store, now, (orders) => {
    const o = orders.find((x) => x.code === norm);
    if (!o || o.status !== "paid") return { result: { ok: false, reason: "맞지 않는 코드예요. 결제 뒤 받은 코드를 다시 확인해 주세요." } };
    if (o.devices.includes(endpoint)) return { result: { ok: true, order: o } };
    // 서버 구독 목록에서 이미 빠진(끝난) 기기는 자리를 비운다 (11/24): 폰이 구독 주소를 바꾸면 옛 주소가 3대 자리를 차지한 채 남아 다시 켤 수 없었다
    if (live) o.devices = o.devices.filter((e) => live.has(e));
    if (o.devices.length >= DEVICES_PER_CODE) return { result: { ok: false, reason: `이 코드는 기기 ${DEVICES_PER_CODE}대까지 쓸 수 있어요. 이미 다 썼어요.` } };
    o.devices.push(endpoint);
    if (via) o.viaOn = [...(o.viaOn ?? []), via].slice(-DEVICES_PER_CODE * 2);
    return { changed: true, result: { ok: true, order: o } };
  });
}

/** 환불: 페이앱 취소가 성공해야만 refunded 로 바꾸고, 그 코드로 켠 기기 목록을 돌려준다(호출한 쪽이 구독을 지운다). 코드는 즉시 못 쓰게 된다 */
/** 기기 구독 주소가 바뀌었을 때 주문의 기기 목록도 바꾼다 */
export async function renewOrderDevice(store: KvStore, oldEndpoint: string, newEndpoint: string, now: number): Promise<void> {
  await mutateOrders(store, now, (orders) => {
    let changed = false;
    for (const o of orders) if (o.devices.includes(oldEndpoint)) { o.devices = [...new Set(o.devices.map((e) => (e === oldEndpoint ? newEndpoint : e)))]; changed = true; }
    return { changed, result: undefined };
  });
}

export async function refundOrder(store: KvStore, cfg: PayAppConfig, by: { orderId?: string; code?: string }, reason: string, now: number, fetchImpl: typeof fetch = fetch): Promise<{ ok: true; orderId: string; devices: string[] } | { ok: false; error: string }> {
  const norm = by.code ? normalizeCode(by.code) : undefined;
  const find = (list: Order[]) => list.find((x) => (by.orderId && x.orderId === by.orderId) || (norm && x.code === norm));
  const o = find(await loadOrders(store));
  if (!o) return { ok: false, error: "주문 없음" };
  if (o.status === "refunded") return { ok: true, orderId: o.orderId, devices: [] };
  if (o.status !== "paid" || !o.mulNo) return { ok: false, error: `환불할 수 없는 상태: ${o.status}` };
  const c = await cancelWithPayApp(cfg, o.mulNo, reason, now, fetchImpl);
  if (!c.ok) return { ok: false, error: `페이앱 취소 실패: ${c.error}` };
  // 취소 API 를 기다리는 사이 승인취소 통보가 먼저 와서 바꿨을 수 있으니 다시 읽어 고친다
  return mutateOrders<{ ok: true; orderId: string; devices: string[] } | { ok: false; error: string }>(store, now, (orders) => {
    const cur = find(orders);
    if (!cur) return { result: { ok: false, error: "주문 없음" } };
    if (cur.status === "refunded") return { result: { ok: true, orderId: cur.orderId, devices: [] } };
    const devices = cur.devices;
    cur.status = "refunded";
    cur.refundedAt = now;
    cur.devices = [];
    return { changed: true, result: { ok: true, orderId: cur.orderId, devices } };
  });
}

/** 운영자 화면용 요약 (코드·결제번호 같은 민감한 값은 뺀다) */
export async function billingSummary(store: Pick<Store, "getKv">, now: number) {
  const orders = await loadOrders(store);
  // 손님 수·매출은 운영자 본인의 결제를 뺀 것이다 (own 은 따로 센다)
  const paid = orders.filter((o) => o.status === "paid" && !o.own);
  const day = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
  const today = day(now);
  return {
    paid: paid.length,
    paidToday: paid.filter((o) => o.paidAt && day(o.paidAt) === today).length,
    revenueKrw: paid.reduce((a, o) => a + o.amount, 0),
    devices: paid.reduce((a, o) => a + o.devices.length, 0),
    pendingOrders: orders.filter((o) => o.status === "created").length,
    refunded: orders.filter((o) => o.status === "refunded").length,
    own: orders.filter((o) => o.status === "paid" && o.own).length,
    funnel: funnelOf(orders),
  };
}

/**
 * 결제·취소가 확정되면 운영자에게만 가는 알림 문구 (2026-11-17 사용자: "누군가 결제하면 내가 알 수 있게").
 * 손님 정보(전화번호·카드)는 넣지 않는다 — 금액, 시각, 주문번호 끝 4자리, 지금까지의 결제·취소 건수만.
 */
export function paymentPush(action: "paid" | "revoked", order: Order, orders: Order[], now: number): { title: string; body: string; priority: number; tag: string } {
  const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;
  const d = new Date(now + 9 * 3600_000);
  const when = `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  // 한눈에 맞는 숫자만 (11/18 사용자: "테스트로 결제한 것 때문에 헷갈린다 — 금액을 잘 따라갈 수 있게"): 첫 줄은 언제나 '지금 실제 손님 수와 매출'이고
  // 환불된 것·운영자 본인 결제는 거기서 빠져 있다고 적는다. 둘째 줄은 오늘 하루의 결제·환불 건수.
  const day = (ms?: number) => (ms ? new Date(ms + 9 * 3600_000).toISOString().slice(0, 10) : "");
  const paid = orders.filter((o) => o.status === "paid" && !o.own);
  const today = day(now), paidToday = orders.filter((o) => !o.own && (o.status === "paid" || o.status === "refunded") && day(o.paidAt) === today).length, refundedToday = orders.filter((o) => o.status === "refunded" && day(o.refundedAt) === today).length;
  const total = `실제 손님 ${paid.length}명 · 매출 ${won(paid.reduce((a, o) => a + o.amount, 0))} (환불·본인 결제 제외)\n오늘: 결제 ${paidToday}건${refundedToday ? ` · 환불 ${refundedToday}건` : ""}`;
  const tail = `주문 …${order.orderId.slice(-4)} · ${when}`;
  return action === "paid"
    ? { title: `💰 결제 들어옴 — ${won(order.amount)}`, body: `${total}\n${tail}`, priority: 3, tag: `kew-pay-${order.orderId}` }
    : { title: `↩️ 결제 취소됨 — ${won(order.amount)}`, body: `${total}\n${tail}`, priority: 3, tag: `kew-pay-${order.orderId}` };
}
