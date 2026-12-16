// Cloudflare Worker: 5분 크론 감시 사이클 + 원격 MCP 커넥터 + 모바일 대시보드
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { notifyPhaseChange, queueEventAlerts, withQueuedEvents } from "../core/phasealert.js";
import { addSub, loadSubs, loadVapid, removeSub, renewSub, sendWebPush, type PushSubscriptionJson } from "../core/webpush.js";
import { ICON_SVG, OPS_MANIFEST, SERVICE_WORKER_JS, WEB_MANIFEST } from "./pwa.js";
import { renewOrderDevice, browserKind, viaLabel, DEVICES_PER_CODE, PAYAPP_PAYTYPES, PRODUCT_NAME, SHOP_NAME, attachStartReport, billingSummary, setExtraReports, createOrder, loadOrders, markOwn, paymentPush, handlePayAppNotice, orderStatus, paidOrderByCode, payAppConfig, redeemCode, refundOrder } from "../core/billing.js";
import { CURRENT_KEY, addDemoReports, freezeState, loadFull, loadReports, reportFromRisk, saveCurrent, snapshotForPurchase, summarize, visibleReports, type Report } from "../core/reports.js";
import { SHELL_HEAD, buyPage, failPage, successPage, termsPage } from "./buy.js";
import { OG_JPG_BASE64 } from "./og.js";
import { readOnlyD1 } from "./readonly.js";
import { updateOfficial } from "../core/official.js";
import type { WarRisk } from "../core/warrisk.js";
import { OPSNAP_PREFIX, loadOpsSnaps, setOpsSnapshotMaker, snapSig } from "../core/opsnap.js";

// 운영자 알림을 보낼 때 그 순간의 대시보드 전체를 얼린다 (손님 리포트와 같은 freezeState) — notify.ts 가 부른다
setOpsSnapshotMaker(async (store, env) => freezeState((await buildState(store as D1Store, Date.now() - 72 * 3600_000, (env as Env).DISABLED_SOURCES)) as unknown as Record<string, unknown>));
import { ICON_OPS_PNG_BASE64, ICON_PNG_BASE64 } from "./icons.js";
import { mePage } from "./me.js";
import { pushBody, situationFromRecords } from "../core/pushtext.js";
import { fmtRiskPct } from "../core/warrisk.js";
import { SCHEDULE } from "../core/sources.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Env as CoreEnv } from "../core/types.js";
import { runCycle } from "../core/pipeline.js";
import { buildState } from "../core/state.js";
import { postWithRetry, pushChannels, sendPush } from "../core/notify.js";
import { registerTools } from "../mcp/tools.js";
import { D1_FREE_LIMITS, D1Store, type D1Usage } from "./d1store.js";
import { REPORT_THEME_CSS, DASHBOARD_HTML } from "./dashboard.js";
import { loadMonthUsage, maybeFireDeep } from "../core/deep.js";
import { recordRisk } from "../core/history.js";
import { recordMajorDays } from "../core/forecast.js";

interface Env extends CoreEnv {
  DB: D1Database;
  /** 하나의 개인 비밀값으로 커넥터 경로·대시보드 토큰·ntfy 토픽을 모두 유도한다 */
  KEW_SECRET?: string;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** NTFY_TOPIC 을 따로 정하지 않으면 KEW_SECRET 에서 추측 불가능한 토픽을 만든다 */
async function resolveEnv(env: Env, origin?: string): Promise<Env> {
  const e = { ...env };
  // 시험 서버는 본 서버와 다른 토픽 — 같은 비밀값을 써도 시험 알림이 운영자 폰(본 서버 토픽)으로 가지 않게
  if (!e.NTFY_TOPIC && e.KEW_SECRET) e.NTFY_TOPIC = `kew-${(await sha256Hex(`${e.STAGING ? "ntfy:staging:" : "ntfy:"}${e.KEW_SECRET}`)).slice(0, 24)}`;
  if (e.PUBLIC_URL) e.DASHBOARD_URL = e.PUBLIC_URL; // 정해 둔 공개 주소가 최우선 — 크론(요청 없음)에서 보내는 알림 링크도 이 주소로
  else if (!e.DASHBOARD_URL && origin) e.DASHBOARD_URL = origin;
  return e;
}

/**
 * 공개 주소로 옮기기 (2026-11-05): www 와 예전 주소(workers.dev)로 들어온 손님 화면은 공개 주소로 보낸다.
 * API·결제 통보·MCP·운영자 화면(/ops)은 옮기지 않는다 — 진행 중인 결제와 분석관 연결이 끊기지 않게.
 */
export function publicRedirect(req: Request, url: URL, publicUrl?: string): Response | undefined {
  if (!publicUrl || req.method !== "GET") return undefined;
  const pub = new URL(publicUrl);
  if (url.host === pub.host) return undefined;
  const page = ["/", "/index.html", "/buy", "/buy/success", "/buy/fail", "/terms", "/me"].includes(url.pathname) || url.pathname.startsWith("/r/");
  if (!page && url.host !== `www.${pub.host}`) return undefined;
  return Response.redirect(`${pub.origin}${url.pathname}${url.search}`, 301);
}

/**
 * 시험 서버 표시 (2026-11-06): 화면 맨 위에 빨간 띠, 검색 제외, 홈 화면 앱 이름에 '(시험)' — 본 서버와 헷갈리지 않게.
 * 시험 서버는 본 서버 데이터베이스를 읽기만 한다(11/6) — 진짜 손님 구독·결제·승인 대기 목록이 그대로 보인다. 그래서 보내기·저장 요청은 받지 않고
 * (stagingBlocks), 알림도 내보내지 않는다(notify.ts sendPush). 운영자 알림·결제·Claude 루틴 비밀값도 넣지 않는다(deploy.yml).
 */
export async function markStaging(res: Response, url: URL): Promise<Response> {
  const type = res.headers.get("content-type") ?? "";
  const headers = new Headers(res.headers);
  headers.set("x-robots-tag", "noindex, nofollow");
  if (url.pathname === "/manifest.webmanifest" || url.pathname === "/manifest-ops.webmanifest") {
    const m = (await res.json()) as { name: string; short_name: string };
    return new Response(JSON.stringify({ ...m, name: `${m.name} (시험)`, short_name: `시험 ${m.short_name}` }), { status: res.status, headers });
  }
  if (!type.includes("text/html")) return new Response(res.body, { status: res.status, headers });
  const ribbon = '<div style="position:fixed;left:0;right:0;top:0;z-index:2147483647;background:#ffd400;color:#000;font:700 12px/1 -apple-system,sans-serif;text-align:center;padding:4px 0;pointer-events:none;letter-spacing:.04em">STAGING · 시험 서버 — 손님에게 보이지 않아요</div>';
  const html = (await res.text()).replace(/<\/body>/i, `${ribbon}</body>`);
  return new Response(html, { status: res.status, headers });
}

/**
 * 시험 서버는 읽기 요청만 받는다 (12/17 점검): 승인·환불·알림 켜기·테스트 알림 같은 '하는' 요청은 403.
 * 시험 서버에서 [손님에게 보내기]를 누르면 진짜 손님에게 알림이 가고(구독 목록이 본 서버 것) 기록은 버려져, 본 서버에서 다시 눌러 두 번 가는 길이 있었다.
 * 분석관 연결(/mcp)만 예외 — 도구의 쓰기는 읽기 전용 저장소가 버리고, 알림은 sendPush 가 막는다.
 */
export function stagingBlocks(method: string, pathname: string): boolean {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  return !pathname.startsWith("/mcp/");
}

/**
 * 실험 비교 (시험 서버): A = 본 서버가 5분마다 남긴 최신 판정(본 서버 코드), B = 같은 데이터로 이 코드가 지금 낸 판정.
 * 규칙을 바꾼 효과만 보이도록 입력은 같다.
 */
async function abCompare(store: D1Store, b: WarRisk) {
  const raw = await store.getKv(CURRENT_KEY);
  const a = raw ? (JSON.parse(raw) as Report) : undefined;
  const B = reportFromRisk(b, Date.now(), "snapshot");
  return { a: a ?? null, b: B };
}

/** 로그인 링크 서명: HMAC-SHA256(비밀값, "login:" + 만료 시각). 만료는 지금부터 15분 안이어야 한다 */
export async function loginSignature(secret: string, exp: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`login:${exp}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function verifyLoginToken(secret: string, t: string, now: number): Promise<boolean> {
  const m = /^(\d{13})\.([0-9a-f]{64})$/.exec(t);
  if (!m) return false;
  const exp = Number(m[1]);
  if (exp <= now || exp - now > 15 * 60_000) return false;
  return safeEq(m[2], await loginSignature(secret, exp));
}

function safeEq(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function handleMcp(req: Request, env: Env, store: D1Store): Promise<Response> {
  // 요청마다 새 서버·무상태 트랜스포트 (Workers 에는 요청 간 메모리 공유가 보장되지 않음)
  const server = new McpServer({ name: "korea-early-warning", version: "0.2.0" });
  registerTools(server, { env, store });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(req);
}

/** 크론 표현식별 소스 묶음 (wrangler.toml 의 crons 와 일치해야 함) */
// 크론 묶음은 core/sources.ts SCHEDULE 이 정본이다
const CRON_GROUPS: Record<string, string[]> = SCHEDULE;

/** D1 무료 한도 초과 오류인가 (UTC 자정 = 한국 시간 오전 9시에 풀린다) */
export const isD1Limit = (e: unknown) => /D1_ERROR|exceeded D1|row read limit|rows? written limit/i.test(String((e as Error)?.message ?? e));

const fmtRows = (n: number) => (n >= 10_000 ? `${Math.round(n / 10_000)}만` : String(n));

/** 이번 호출의 저장소 사용량을 오늘 합계에 더하고, 하루 한도의 70%를 넘으면 하루 한 번 알린다 */
async function finishUsage(store: D1Store, env: Env, now: number): Promise<D1Usage | undefined> {
  if (!store.usage.queries) return undefined;
  try {
    const u = await store.flushUsage(now);
    if (!u) return undefined;
    const ratio = Math.max(u.read / D1_FREE_LIMITS.read, u.written / D1_FREE_LIMITS.written);
    if (ratio >= 0.7) {
      const key = `d1warn:${u.date}`;
      if (!(await store.getKv(key))) {
        await store.setKv(key, String(now));
        await sendPush(env, {
          title: "[시스템] 서버 저장소 하루 한도의 70%를 넘었습니다",
          body: `오늘 읽기 ${fmtRows(u.read)}/500만 행 · 쓰기 ${fmtRows(u.written)}/10만 행 (Cloudflare D1 무료). 한도를 넘으면 한국 시간 오전 9시까지 감시·알림·대시보드가 멈춥니다.`,
          priority: 4,
          url: (env.DASHBOARD_URL ? `${env.DASHBOARD_URL}/ops` : undefined),
        });
      }
    }
    return u;
  } catch {
    return undefined; // 한도 초과 등 — 기록 실패는 조용히 넘긴다
  }
}

/** 사이클 실행 결과(또는 오류)를 대시보드가 볼 수 있게 기록 */
async function runAndRecord(env: Env, store: D1Store, now: number, trigger: string, only?: string[], quietSkip = false) {
  try {
    const report = await runCycle(env, store, { now, only, quietSkip });
    await store.setKv("last_cycle", JSON.stringify({ at: report.at, trigger, sources: report.sources, alerts: report.alerts, newSignals: report.newSignals, skipped: report.skipped }));
    return report;
  } catch (e) {
    await store.setKv("last_cycle", JSON.stringify({ at: now, trigger, error: String((e as Error)?.stack ?? e).slice(0, 800) })).catch(() => {});
    if (trigger.startsWith("cron")) throw e;
    return { error: String((e as Error)?.message ?? e) } as const;
  }
}

export default {
  async scheduled(ctrl: ScheduledController, rawEnv: Env, ctx: ExecutionContext) {
    if (rawEnv.STAGING) return; // 시험 서버는 수집·판정 기록·알림을 하지 않는다 (본 서버 데이터를 읽기만)
    const env = await resolveEnv(rawEnv);
    const store = new D1Store(env.DB);
    // 알 수 없는 크론(배포 직후 이전 스케줄 등)은 전 소스를 돌리지 않고 속보 묶음만 실행 (CPU 한도 보호)
    const group = CRON_GROUPS[ctrl.cron] ?? CRON_GROUPS["* * * * *"];
    try {
      if (ctrl.cron === "*/5 * * * *") await store.ensureSchema().catch(() => false);
      await store.setKv(`cron_seen:${ctrl.cron}`, String(ctrl.scheduledTime));
      // 1분 주기는 새 속보가 있을 때만 상관분석까지 간다 (나머지는 5분 주기가 매번 전체를 돈다)
      const report = await runAndRecord(env, store, ctrl.scheduledTime, `cron ${ctrl.cron}`, group, ctrl.cron === "* * * * *");
      if (!report || "error" in report) return;
      // 손님 알림 ③ 후보 (12/17 점검): 어느 주기에서 나간 사건 알림이든 줄에 세워 둔다 — 5분 판정이 한 시간 동안 꺼내 본다 (phasealert.ts)
      await queueEventAlerts(store, report.alerts, report.at).catch(() => 0);
      // 스레드 자동 홍보: 이번 바퀴에 사건 알림이 나갔으면 공개 글 하나 (threads.ts). 하루 한 번은 토큰을 새로 받아 둔다
      if (env.THREADS_ACCESS_TOKEN) {
        const th = await import("../core/threads.js");
        if (report.alerts.some((x) => x.sent)) await th.maybePostThreads(env, store, report, report.at).catch(() => undefined);
        if (ctrl.cron === "41 2 * * *") {
          await th.refreshThreadsToken(env, store, report.at).catch(() => undefined);
        }
      }
      const usage = await finishUsage(store, env, ctrl.scheduledTime);
      // 5분마다: 자동 판정을 기록하고(영구 보관), 특이한 날이면 Claude Code 심층 분석을 깨운다.
      // 저장소 한도가 빠듯하면(읽기 80% 초과) 부가 기록·심층 분석·홍보만 쉰다 — 단계 판정·손님 알림 판단·오늘의 판정은 멈추지 않는다
      // (12/17 점검: 전에는 이 블록 전체를 건너뛰어, 뉴스가 쏟아지는 날일수록 손님 알림 판단이 먼저 조용히 멈췄다)
      const tight = !!usage && usage.read > D1_FREE_LIMITS.read * 0.8;
      if (ctrl.cron === "*/5 * * * *") {
        try {
          const st = await buildState(store, report.at - 72 * 3600_000, env.DISABLED_SOURCES);
          if (!tight) await recordMajorDays(store, st.events.map((e) => e.brief), report.at).catch(() => 0);
          await saveCurrent(store, st.warRisk, report.at).catch(() => {});
          await recordRisk(store, { ...st.warRisk, at: report.at }, { raw: st.tension.raw, pct: st.tension.pct }, st.forecast.p30).catch(async (e) => {
            await store.setKv("risk:last_error", JSON.stringify({ at: report.at, error: String((e as Error)?.message ?? e).slice(0, 300) })).catch(() => {});
          });
          // 규칙 3.0: 오늘의 전조 한 줄을 남긴다 (달라졌을 때만 쓴다) — 쌓인 기록이 '한반도 평소 빈도'를 고친다
          if (st.warRisk.live.proximity && !tight) {
            const { loadProx, recordProx } = await import("../core/proximity.js");
            await recordProx(store, st.warRisk.live.proximity, st.warRisk.live.phase, report.at, (await loadProx(store)).hist, st.normal.k).catch(() => false);
            // 긴 평소: 신호마다 하루 평균의 긴 기록을 쌓는다 (최근 4주 평소가 긴 긴장을 '평소'로 만들어 버리는 것을 보완)
            const { NORM_LONG_KEY, foldLong } = await import("../core/normal.js");
            const longRaw = await store.getKv(NORM_LONG_KEY);
            await store.setKv(NORM_LONG_KEY, JSON.stringify(foldLong(longRaw ? JSON.parse(longRaw) : undefined, st.board, report.at))).catch(() => undefined);
            // 신호의 이상 구간 (11/16): 잠깐 떴다 사라진 신호도 언제부터 언제까지였는지 남긴다 — 바뀐 때만 쓴다
            const { EPISODES_KEY, foldEpisodes, parseEpisodes } = await import("../core/episodes.js");
            const epRaw = await store.getKv(EPISODES_KEY);
            const epNext = JSON.stringify(foldEpisodes(parseEpisodes(epRaw), st.board, report.at));
            if (epNext !== epRaw) await store.setKv(EPISODES_KEY, epNext).catch(() => undefined);
          }
          // 알림은 단계가 실제로 바뀌었을 때만 (2026-11-03) — 사건 알림은 파이프라인이 따로 바로 보낸다
          // 단계 알림은 5분마다 하는 계산(live)으로 판단한다 — 공식 판정(하루 한 번)으로 하면 바뀐 단계를 늦게 알게 된다
          let customerAlert: string | undefined; // 이번 바퀴에 손님 알림 승인 요청이 생겼으면 분석관을 깨운다 (deep.ts) — 운영자가 보낼지 정할 때 분석이 붙어 있게
          const phaseRes = await notifyPhaseChange(store, env, st.warRisk.live, report.at, fetch, freezeState(st as unknown as Record<string, unknown>)).catch(async (e) => {
            await store.setKv("phase_notify:last_error", JSON.stringify({ at: report.at, error: String((e as Error)?.message ?? e).slice(0, 300) })).catch(() => {});
          });
          if (phaseRes && phaseRes.requested && phaseRes.requested.direction === "up") customerAlert = phaseRes.requested.title; // 가라앉았다는 마무리 알림으로는 깨우지 않는다
          // 손님 알림 ③ 큰 사건 (11/17): 운영자 사건 알림이 나간 북한 발사·포격이 있으면 '단계는 그대로인지'와 함께 손님 알림 승인을 요청한다 (phasealert.ts, 하루 한 번).
          // 이번 바퀴 것만이 아니라 줄에 서 있는 것(1분·15분 주기에서 나간 것, 한 시간 안)도 함께 본다 — 처음에는 미확인이라 못 올린 사건이 확인되면 그때 올라간다
          const merged = await withQueuedEvents(store, report, report.at).catch(() => report);
          if (merged.alerts.some((x) => x.sent)) {
            const { notifyCustomerEvent } = await import("../core/phasealert.js");
            const evRes = await notifyCustomerEvent(store, env, st.warRisk.live, merged, report.at, fetch, freezeState(st as unknown as Record<string, unknown>)).catch(async (e) => {
              await store.setKv("phase_notify:last_error", JSON.stringify({ at: report.at, error: `사건 알림: ${String((e as Error)?.message ?? e).slice(0, 280)}` })).catch(() => {});
              return undefined;
            });
            if (evRes?.requested) customerAlert = evRes.requested.title;
          }
          // 오늘의 판정 (11/6): 오전 8시에 한 번, 또는 확인된 단계가 바뀌면 바로 새로 정한다
          await updateOfficial(store, st.warRisk.live, report.at).catch(() => undefined);
          // 스레드 ① 앱 소개: 앱의 % 가 아침 판정보다 의미 있게 올라 30분 이어지면 그날 한 번 (threads.ts — 잡음 항목만 켜진 것은 제외)
          if (env.THREADS_ACCESS_TOKEN && !tight) {
            const th = await import("../core/threads.js");
            await th.maybePostThreadsRise(env, store, st.warRisk.live, report.at).catch(() => undefined);
          }
          // 결제가 막혔는지 (12/16): 결제를 시작하고 끝나지 않은 주문이 쌓이면 운영자에게만 (여섯 시간에 한 번)
          if (!env.STAGING) {
            const ph = await import("../core/payhealth.js");
            const h = await ph.loadPayHealth(store, await loadOrders(store).catch(() => []), report.at).catch(() => undefined);
            if (h && (await ph.stuckAlertDue(store, h, report.at).catch(() => false))) await sendPush(env, ph.payProblemPush(`결제를 시작하고 끝나지 않은 주문 ${h.stuck24h}건`, h, env.DASHBOARD_URL), fetch, store).catch(() => []);
          }
          if (env.CLAUDE_ROUTINE_URL && env.CLAUDE_ROUTINE_TOKEN && !tight)
            await maybeFireDeep(store, env, { warRisk: st.warRisk.live, briefs: st.events.map((e) => e.brief), patterns: st.patterns, now: report.at, dashboardUrl: (env.DASHBOARD_URL ? `${env.DASHBOARD_URL}/ops` : undefined), customerAlert });
        } catch (e) {
          await store.setKv("deep:last_error", JSON.stringify({ at: report.at, error: String((e as Error)?.message ?? e).slice(0, 300) })).catch(() => {});
        }
      }
      const d = new Date(report.at);
      if (d.getUTCHours() === 15 && d.getUTCMinutes() < 5) ctx.waitUntil(store.prune(report.at - 30 * 86400_000));
    } finally {
      await finishUsage(store, env, ctrl.scheduledTime);
    }
  },

  async fetch(req: Request, rawEnv: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const moved = publicRedirect(req, url, rawEnv.PUBLIC_URL);
    if (moved) return moved;
    const env = await resolveEnv(rawEnv, url.origin);
    // 시험 서버: 본 서버 데이터를 읽기만 하고(쓰기는 버림), 첫 화면은 실험 비교가 있는 대시보드
    if (env.STAGING) {
      env.DB = readOnlyD1(env.DB);
      if (url.pathname === "/" || url.pathname === "/index.html") return Response.redirect(`${url.origin}/ops`, 302);
      if (stagingBlocks(req.method, url.pathname)) return json({ error: "staging_readonly", message: "시험 서버는 보기만 돼요 — 보내기·저장은 본 서버에서만 합니다." }, 403);
    }
    const store = new D1Store(env.DB);
    try {
      const res = await route(req, url, env, store);
      return env.STAGING ? markStaging(res, url) : res;
    } catch (e) {
      // 저장소 한도 초과는 화면에 그대로 알린다 (예전에는 1101 오류로 빈 화면이 됐다)
      if (isD1Limit(e))
        return json({ error: "storage_limit", message: "서버 저장소(Cloudflare D1 무료)의 하루 사용 한도를 넘었습니다. 한국 시간 오전 9시에 풀리며, 그때까지 감시·알림도 멈춥니다.", detail: String((e as Error)?.message ?? e).slice(0, 300) }, 503);
      return json({ error: "server_error", message: String((e as Error)?.message ?? e).slice(0, 300) }, 500);
    } finally {
      ctx.waitUntil(finishUsage(store, env, Date.now()));
    }
  },
};

async function route(req: Request, url: URL, env: Env, store: D1Store): Promise<Response> {
  if (url.pathname === "/" || url.pathname === "/index.html") {
    // 예전 QR·링크(/?code=)는 알림함으로
    const code = url.searchParams.get("code");
    if (code) return Response.redirect(`${url.origin}/me?code=${encodeURIComponent(code)}`, 302);
    return new Response(buyPage(payAppConfig(env)?.userid, url.origin), { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (url.pathname === "/ops") return new Response(DASHBOARD_HTML, { headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex" } });
  if (url.pathname === "/me") return new Response(mePage(), { headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex" } });
  // 운영자 앱 (11/6): 손님 앱과 따로 홈 화면에 추가하는 운영자 알림 목록. 이름 '운영자', 빨강 아이콘
  if (url.pathname === "/ops/app") return new Response(mePage(true), { headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex" } });
  if (url.pathname === "/manifest-ops.webmanifest") return new Response(JSON.stringify(OPS_MANIFEST), { headers: { "content-type": "application/manifest+json; charset=utf-8", "cache-control": "no-cache" } });
  if (url.pathname.startsWith("/ops/r/") && req.method === "GET") {
    // 운영자 알림의 '그때 화면' (11/6): 서명이 맞으면 그 순간에 얼린 대시보드를 시계를 그 시각에 고정해 보여 준다. 실시간은 /ops
    const id = decodeURIComponent(url.pathname.slice(7));
    const sig = url.searchParams.get("s") ?? "";
    if (!env.KEW_SECRET || !safeEq(sig, await snapSig(env.KEW_SECRET, id))) return Response.redirect(`${url.origin}/ops`, 302);
    const full = await loadFull(store, id);
    if (!full) return Response.redirect(`${url.origin}/ops`, 302);
    const metaRaw = await store.getKv(OPSNAP_PREFIX + id);
    const rep = metaRaw ? undefined : (await loadReports(store)).find((x) => x.id === id);
    const meta = metaRaw ? (JSON.parse(metaRaw) as { at: number; title: string }) : rep ? { at: rep.at, title: rep.headline } : { at: Date.now(), title: "" };
    const inject = `<script>window.__KEW_REPORT__=${JSON.stringify({ id, at: meta.at, headline: meta.title, kind: "ops", phase: rep?.phase }).replace(/</g, "\\u003c")};Date.now=(function(t){return function(){return t}})(${meta.at});window.__KEW_STATE__=${JSON.stringify(full).replace(/</g, "\\u003c")};</script>`;
    return new Response(DASHBOARD_HTML.replace("<head>", () => "<head>" + inject), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "x-robots-tag": "noindex" } });
  }
  if (url.pathname.startsWith("/r/") && req.method === "GET") {
    const id = decodeURIComponent(url.pathname.slice(3));
    const o = await paidOrderByCode(store, url.searchParams.get("code") ?? "");
    if (!o) return Response.redirect(`${url.origin}/me`, 302);
    const r = visibleReports(await loadReports(store), o.paidAt ?? 0, o.startReportId, o.extraReportIds).find((x) => x.id === id);
    if (!r) return Response.redirect(`${url.origin}/me`, 302);
    const full = await loadFull(store, id);
    if (!full) return Response.redirect(`${url.origin}/me?r=${encodeURIComponent(id)}&summary=1`, 302); // 대시보드 전체를 저장하기 전에 만든 리포트
    const inject = `<script>window.__KEW_REPORT__=${JSON.stringify({ id: r.id, at: r.at, headline: r.headline, kind: r.kind, phase: r.phase }).replace(/</g, "\\u003c")};Date.now=(function(t){return function(){return t}})(${r.kind === "demo" ? Date.now() : r.at});window.__KEW_STATE__=${JSON.stringify(full).replace(/</g, "\\u003c")};</script>`;
    return new Response(DASHBOARD_HTML.replace("<head>", () => "<head>" + inject).replace("</head>", () => `<style>${REPORT_THEME_CSS}</style><meta name="theme-color" content="#0a0b0b"></head>`), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "x-robots-tag": "noindex" } });
  }
  if (url.pathname === "/api/me" && req.method === "GET") {
    // 알림함: 결제된 코드만. 결제 시점 리포트 + 결제 뒤 단계 변화 리포트 목록 (본문은 따로)
    const o = await paidOrderByCode(store, url.searchParams.get("code") ?? "");
    if (!o) return json({ error: "맞지 않는 코드예요. 결제 뒤 받은 코드를 확인해 주세요.", invalid: true }, 404);
    const list = visibleReports(await loadReports(store), o.paidAt ?? 0, o.startReportId, o.extraReportIds).map(summarize);
    // 초록 불(마지막 확인 시각)과 열람 횟수 (11/18): 숫자·단계는 내보내지 않는다. 누가 열었는지는 남기지 않고 날짜별 횟수만 센다
    const { INBOX_OPENS_KEY, aliveOf, bumpOpens } = await import("../core/inboxstats.js");
    const now = Date.now();
    const alive = aliveOf(await store.getKv("last_cycle").catch(() => null), now);
    await store.setKv(INBOX_OPENS_KEY, JSON.stringify(bumpOpens(await store.getKv(INBOX_OPENS_KEY).catch(() => null), now))).catch(() => undefined);
    // 이 코드로 켰지만 서버 구독 목록에서 빠진 기기 수 (11/24) — 알림함에 '그 폰에서 앱을 한 번 열어 주세요'로 안내한다. 어떤 기기인지는 내보내지 않는다
    const liveSubs = new Set((await loadSubs(store)).map((s) => s.endpoint));
    const devicesLost = o.devices.filter((e) => !liveSubs.has(e)).length;
    return new Response(JSON.stringify({ code: o.code, paidAt: o.paidAt, devicesUsed: o.devices.length, devicesMax: DEVICES_PER_CODE, devicesLost, reports: list, ...(alive ? { alive } : {}) }), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  }
  if (url.pathname === "/api/report" && req.method === "GET") {
    const o = await paidOrderByCode(store, url.searchParams.get("code") ?? "");
    if (!o) return json({ error: "맞지 않는 코드예요." }, 404);
    const r = visibleReports(await loadReports(store), o.paidAt ?? 0, o.startReportId, o.extraReportIds).find((x) => x.id === url.searchParams.get("id"));
    if (!r) return json({ error: "볼 수 없는 리포트예요." }, 404);
    return new Response(JSON.stringify(r), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  }
  if (url.pathname === "/health") return json({ ok: true, configured: !!env.KEW_SECRET });
  // 운영자 로그인 링크 (2026-11-06): 비밀값을 잊었을 때. 링크에는 비밀값이 없고 '만료 시각 + 서명'만 있다 — 서명은 비밀값으로만 만들 수 있고 15분 안에 끝난다.
  // 저장소에 쓰지 않으므로 읽기 전용 시험 서버에서도 된다. 링크 만들기: node scripts/login-link.mjs [주소]
  // 운영자 비밀값 복사 페이지 (11/6): 10분짜리 서명 링크로 열면 비밀값을 폰 클립보드에 복사하는 버튼을 준다 — 채팅·로그에 비밀값을 쓰지 않고
  // 홈 화면 앱의 운영자 로그인 칸에 붙여 넣게 하려고. 링크 만들기: node scripts/login-link.mjs <주소> 의 /ops?login= 을 /ops/key?login= 로
  if (url.pathname === "/ops/key" && req.method === "GET") {
    const ok = env.KEW_SECRET ? await verifyLoginToken(env.KEW_SECRET, url.searchParams.get("login") ?? "", Date.now()) : false;
    const page = ok
      ? `<h1 style="font-size:22px">🔑 운영자 비밀값</h1><p class="mute">아래 버튼을 누르면 폰에 복사돼요. 그다음 조기경보 앱에서 제목을 5번 눌러 로그인 칸에 붙여 넣으세요. 이 링크는 10분 뒤 쓸 수 없어요.</p><button class="btn" id="cp">📋 비밀값 복사</button><p class="mute" id="done" style="display:none;margin-top:12px">✓ 복사했어요. 앱으로 가서 붙여 넣으세요.</p><script>var K=${JSON.stringify(env.KEW_SECRET).replace(/</g, "\\u003c")};document.getElementById("cp").onclick=function(){navigator.clipboard.writeText(K).then(function(){document.getElementById("done").style.display=""},function(){prompt("이 값을 길게 눌러 복사하세요",K)})}</script>`
      : `<h1 style="font-size:22px">링크 시간이 지났어요</h1><p class="mute">새 링크를 받아 주세요.</p>`;
    return new Response(`${SHELL_HEAD}<title>운영자 비밀값</title><meta name="robots" content="noindex"></head><body><div class="wrap" style="padding-top:24px">${page}</div></body></html>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
  }
  if (url.pathname === "/api/login" && req.method === "GET") {
    const ok = env.KEW_SECRET ? await verifyLoginToken(env.KEW_SECRET, url.searchParams.get("t") ?? "", Date.now()) : false;
    if (!ok) return json({ error: "로그인 링크가 맞지 않거나 시간이 지났어요. 새 링크를 받아 주세요." }, 401);
    return new Response(JSON.stringify({ token: env.KEW_SECRET }), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
  }
  // 웹 푸시 (2026-11-04): 브라우저가 직접 알림을 띄운다 — 앱·건당 비용 없음
  if (url.pathname === "/sw.js") return new Response(SERVICE_WORKER_JS, { headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-cache" } });
  if (url.pathname === "/manifest.webmanifest") {
    const code = url.searchParams.get("code") ?? "";
    const m = /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code) ? { ...WEB_MANIFEST, start_url: `/me?code=${code}` } : WEB_MANIFEST;
    return new Response(JSON.stringify(m), { headers: { "content-type": "application/manifest+json; charset=utf-8", "cache-control": "no-cache" } });
  }
  if (url.pathname.startsWith("/promo/")) {
    const { PROMO_JPG_BASE64 } = await import("./promo.js");
    const b64 = PROMO_JPG_BASE64[url.pathname];
    if (b64) return new Response(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=86400" } });
  }
  if (url.pathname === "/og.jpg") return new Response(Uint8Array.from(atob(OG_JPG_BASE64), (c) => c.charCodeAt(0)), { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=86400" } });
  const iconSize = { "/icon-180.png": 180, "/apple-touch-icon.png": 180, "/apple-touch-icon-precomposed.png": 180, "/icon-192.png": 192, "/icon-512.png": 512 }[url.pathname];
  const opsIcon = { "/icon-ops-180.png": 180, "/icon-ops-192.png": 192, "/icon-ops-512.png": 512 }[url.pathname];
  if (opsIcon) return new Response(Uint8Array.from(atob(ICON_OPS_PNG_BASE64[opsIcon]), (c) => c.charCodeAt(0)), { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" } });
  if (iconSize) return new Response(Uint8Array.from(atob(ICON_PNG_BASE64[iconSize]), (c) => c.charCodeAt(0)), { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" } });
  if (url.pathname === "/icon.svg") return new Response(ICON_SVG, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" } });
  // ── 유료 알림 (2026-11-04, 결제사 페이앱 11-05): 4,900원 1회 → 결제완료 통보 → 활성화 코드 → 휴대폰에서 코드로 켜기 ──
  if (url.pathname === "/buy") return new Response(buyPage(payAppConfig(env)?.userid, url.origin), { headers: { "content-type": "text/html; charset=utf-8" } });
  if (url.pathname === "/buy/success") return new Response(successPage(url.origin), { headers: { "content-type": "text/html; charset=utf-8" } });
  if (url.pathname === "/buy/fail") return new Response(failPage(url.searchParams.get("message") ?? ""), { headers: { "content-type": "text/html; charset=utf-8" } });
  if (url.pathname === "/terms") return new Response(termsPage(), { headers: { "content-type": "text/html; charset=utf-8" } });
  if (url.pathname === "/api/billing/order" && req.method === "POST") {
    // 주문은 서버가 만들고 금액도 서버가 정한다. 브라우저에는 결제창에 필요한 값(판매자 아이디·상품·금액·통보 주소)만 준다
    const cfg = payAppConfig(env);
    if (!cfg) return json({ error: "결제 준비 중이에요" }, 503);
    const o = await createOrder(store, Date.now(), browserKind(req.headers.get("user-agent")));
    // 홈 화면 앱 안에서 시작한 결제 (11/5): 결제창은 앱 위에 잠깐 뜨는 창으로 열고, 결제가 끝나면 앱이 스스로 알아챈다.
    // 카톡 링크로 결제를 마친 화면(returnurl)은 "앱으로 돌아가세요"를 보여 준다
    const fromApp = ((await req.json().catch(() => ({}))) as { app?: boolean }).app === true;
    return json({
      orderId: o.orderId,
      claim: o.claim,
      payapp: {
        userid: cfg.userid,
        shopname: SHOP_NAME,
        goodname: PRODUCT_NAME,
        price: String(o.amount),
        var1: o.orderId,
        feedbackurl: `${url.origin}/api/billing/payapp-notify`,
        returnurl: `${url.origin}/buy/success?o=${encodeURIComponent(o.orderId)}&t=${o.claim}${fromApp ? "&app=1" : ""}`,
        // 결제 요청(카톡·문자 링크) 전송 뒤 페이앱 창이 갈 곳. 없으면 창을 닫으려 하는데 같은 탭이라 닫히지 않아 갇힌다 (11/5)
        redirecturl: `${url.origin}/buy/success?o=${encodeURIComponent(o.orderId)}&t=${o.claim}`,
        redirect: "self",
        smsuse: "y", // 번호는 페이앱 화면에서 받고, 페이앱이 결제 링크를 문자로 보낸다 (11/5)
        checkretry: "y",
        openpaytype: PAYAPP_PAYTYPES,
      },
    });
  }
  if (url.pathname === "/api/billing/payapp-notify" && req.method === "POST") {
    // 페이앱 서버 → 우리 서버. 연동 VALUE·해시·금액이 맞아야만 받고, 응답 본문이 정확히 'SUCCESS' 여야 페이앱이 진행한다
    const cfg = payAppConfig(env);
    if (!cfg) return new Response("FAIL", { status: 503 });
    const form = Object.fromEntries(new URLSearchParams(await req.text()));
    // 보낸 곳(통신망 번호)은 기록과 '평소와 다른 통보' 판단에만 쓴다. 해시 강제는 기록으로 확인된 뒤 PAYAPP_REQUIRE_HASH=1 로 켠다 (billing.ts NoticeShape)
    const asn = (req as unknown as { cf?: { asn?: number } }).cf?.asn;
    const r = await handlePayAppNotice(store, cfg, form, Date.now(), { from: asn ? `AS${asn}` : undefined, requireHash: (env as { PAYAPP_REQUIRE_HASH?: string }).PAYAPP_REQUIRE_HASH === "1" });
    if (r.reply === "SUCCESS" && r.action === "revoked") for (const ep of r.devices) await removeSub(store, ep);
    if (r.reply === "SUCCESS" && r.unusual && r.order) {
      await sendPush(env, { title: "💳 평소와 다른 결제 통보 — 확인해 주세요", body: `${r.unusual}.\n주문 …${r.order.orderId.slice(-4)} 가 페이앱 관리 화면의 결제 내역에 있는지 확인해 주세요. 없으면 꾸며 낸 통보일 수 있어요 — Claude 에게 알려 주세요.`, priority: 4, url: env.DASHBOARD_URL ? `${env.DASHBOARD_URL}/ops/app` : undefined, tag: `kew-pay-check-${r.order.orderId}` }, fetch, store).catch(() => []);
    }
    if (r.reply === "SUCCESS" && r.action === "paid" && r.order) {
      // 결제하자마자 받는 첫 리포트 (빈 알림함 방지)
      // 그 순간의 대시보드 전체도 함께 얼린다 (고객은 리포트를 열면 처음부터 보던 대시보드를 본다)
      const full = await buildState(store, Date.now() - 168 * 3600_000, env.DISABLED_SOURCES).then((st) => freezeState(st as unknown as Record<string, unknown>)).catch(() => undefined);
      const first = await snapshotForPurchase(store, Date.now(), full).catch(() => undefined);
      if (first) await attachStartReport(store, r.order.orderId, first.id, Date.now()).catch(() => {});
    }
    // 결제·취소가 확정되면 운영자에게만 알린다 (11/17 사용자). 같은 통보가 다시 와도 'already' 라 한 번만 간다. 알림이 실패해도 페이앱 응답은 그대로 보낸다
    if (r.reply === "SUCCESS" && (r.action === "paid" || r.action === "revoked") && r.order) {
      const m = paymentPush(r.action, r.order, await loadOrders(store).catch(() => [r.order!]), Date.now());
      // store 를 넘겨야 운영자 앱(웹 푸시)에도 간다 — 없으면 Bark 등 외부 채널로만 간다. 화면을 얼릴 필요는 없어 링크는 운영자 알림 목록으로
      await sendPush(env, { ...m, url: env.DASHBOARD_URL ? `${env.DASHBOARD_URL}/ops/app` : undefined }, fetch, store).catch(() => []);
    }
    if (r.reply === "FAIL") {
      // 결제가 막히면 바로 안다 (12/16): 사유를 쌓고, 같은 사유는 한 시간에 한 번 운영자에게만 알린다
      const ph = await import("../core/payhealth.js");
      const rec = await ph.recordReject(store, r.reason, Date.now()).catch(() => ({ notify: false, count24h: 0 }));
      if (rec.notify) await sendPush(env, ph.payProblemPush(`페이앱 결제통보 거절: ${r.reason}`, { line: `최근 24시간 거절 ${rec.count24h}건 · 사유 '${r.reason}'` }, env.DASHBOARD_URL), fetch, store).catch(() => []);
    }
    if (r.reply === "FAIL")
      await store
        .setKv("billing:last_reject", JSON.stringify({ at: Date.now(), reason: r.reason, state: form.pay_state, order: form.var1, price: form.price, responsedate: form.responsedate, fields: Object.keys(form).sort(), match: { userid: form.userid === cfg.userid, linkkey: form.linkkey === cfg.linkkey, linkval: form.linkval === cfg.linkval, hashPresent: !!form.hash } }))
        .catch(() => {});
    return new Response(r.reply, { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  if (url.pathname === "/api/billing/status" && req.method === "GET") {
    // 결제 완료 화면이 코드를 받아 간다 — 주문번호와 그 주문의 일회용 열쇠가 둘 다 맞아야 한다
    const st = await orderStatus(store, url.searchParams.get("o") ?? "", url.searchParams.get("t") ?? "");
    if (!st) return json({ error: "주문을 찾을 수 없어요" }, 404);
    return new Response(JSON.stringify({ ...st, devices: DEVICES_PER_CODE }), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  }
  if (url.pathname === "/api/billing/activate" && req.method === "POST") {
    // 코드 + 이 기기의 푸시 구독 → paid 구독. 코드가 문지기라 인증은 필요 없다
    // quiet: 알림함을 열 때마다 폰이 가진 구독을 조용히 다시 등록한다 (11/24 — 서버 목록에서 빠진 기기를 스스로 되살린다). 환영 알림은 보내지 않는다
    const body = (await req.json().catch(() => null)) as { code?: string; subscription?: PushSubscriptionJson; quiet?: boolean } | null;
    if (!body?.code || !body.subscription?.endpoint) return json({ error: "code·subscription 필요" }, 400);
    const live = new Set((await loadSubs(store)).map((s) => s.endpoint));
    const known = live.has(body.subscription.endpoint);
    const r = await redeemCode(store, body.code, body.subscription.endpoint, Date.now(), body.quiet ? undefined : browserKind(req.headers.get("user-agent")), live);
    if (!r.ok) return json({ error: r.reason }, 403);
    const s = await addSub(store, body.subscription, "paid", Date.now());
    if (body.quiet) return json({ ok: true, who: s.who, restored: !known, devicesUsed: r.order.devices.length, devicesMax: DEVICES_PER_CODE });
    // 켜자마자 이 기기 하나에만 '켜졌어요' 알림 — 고객이 바로 확인하고(체감), 서비스 제공이 시작됐다는 기록도 된다. 다른 구독자에게는 가지 않는다
    const keys = await loadVapid(store, env.DASHBOARD_URL ?? url.origin);
    const welcome = await sendWebPush(keys, body.subscription, { title: "✅ 알림이 켜졌어요 — 한반도 조기경보", body: "앞으로 전쟁 위험 단계가 바뀌거나 북한 발사 같은 큰 사건이 있을 때 이렇게 알려 드려요. 평소엔 조용합니다.\n지금 상황 리포트는 알림함에 있어요.", url: `${url.origin}/me`, tag: "kew-welcome" }).catch(() => ({ ok: false }));
    return json({ ok: true, who: s.who, devicesUsed: r.order.devices.length, devicesMax: DEVICES_PER_CODE, welcome: welcome.ok });
  }
  if (url.pathname === "/api/push/key" && req.method === "GET") {
    const k = await loadVapid(store, env.DASHBOARD_URL ?? url.origin);
    return json({ publicKey: k.publicKey });
  }
  if (url.pathname === "/api/push/subscribe" && req.method === "POST") {
    const body = (await req.json().catch(() => null)) as { subscription?: PushSubscriptionJson; who?: string } | null;
    if (!body?.subscription) return json({ error: "subscription 필요" }, 400);
    const authed = safeEq(req.headers.get("authorization")?.replace(/^Bearer\s+/i, ""), env.KEW_SECRET);
    if (!authed) return json({ error: "알림은 결제 뒤 받은 활성화 코드로 켤 수 있어요", buy: "/buy" }, 402);
    try {
      const r = await addSub(store, body.subscription, "owner", Date.now());
      return json({ ok: true, ...r });
    } catch (e) {
      return json({ error: String((e as Error)?.message ?? e) }, 400);
    }
  }
  if (url.pathname === "/api/push/unsubscribe" && req.method === "POST") {
    const body = (await req.json().catch(() => null)) as { endpoint?: string } | null;
    if (!body?.endpoint) return json({ error: "endpoint 필요" }, 400);
    return json({ ok: true, ...(await removeSub(store, body.endpoint)) });
  }
  if (url.pathname === "/api/push/renew" && req.method === "POST") {
    // 서비스 워커가 브라우저의 새 구독을 알려 온다 (pushsubscriptionchange). 옛 주소를 알아야 바꿀 수 있다 — 그것이 문지기다.
    // 12/17 점검: 이 길이 운영자 로그인 문 뒤에 있어 손님 폰의 요청은 모두 401 이었다(11/24 에 넣은 장치가 한 번도 동작하지 않았다). 서비스 워커는 열쇠를 보내지 않는다
    const body = (await req.json().catch(() => null)) as { old?: string; subscription?: PushSubscriptionJson } | null;
    if (!body?.old || !body.subscription?.endpoint) return json({ error: "old·subscription 필요" }, 400);
    const ok = await renewSub(store, body.old, body.subscription, Date.now());
    if (ok) await renewOrderDevice(store, body.old, body.subscription.endpoint, Date.now());
    return json({ ok });
  }

  // 원격 MCP 커넥터: claude.ai 설정 → 커넥터 → 사용자 지정 커넥터 추가 에 이 URL 을 등록
  if (url.pathname.startsWith("/mcp/")) {
    if (!safeEq(url.pathname.slice(5), env.KEW_SECRET)) return json({ error: "not found" }, 404);
    return handleMcp(req, env, store);
  }

  const authed = safeEq(req.headers.get("authorization")?.replace(/^Bearer\s+/i, ""), env.KEW_SECRET);
  if (!authed) return json({ error: "unauthorized" }, 401);

  if (url.pathname === "/api/state" && req.method === "GET") {
    const hours = Math.min(Number(url.searchParams.get("hours") ?? 72), 720);
    const st = await buildState(store, Date.now() - hours * 3600_000, env.DISABLED_SOURCES, { dailyMax: Number(env.DEEP_DAILY_MAX ?? 2), monthlyMax: Number(env.DEEP_MONTHLY_MAX_RUNS ?? 30) });
    const ab = env.STAGING ? await abCompare(store, st.warRisk.live) : undefined;
    // 결제 문제 줄 (12/16) — 운영자 대시보드에만 (손님 리포트로 얼릴 때는 빠진다: OPERATOR_ONLY)
    const payHealth = await (await import("../core/payhealth.js")).loadPayHealth(store, await loadOrders(store).catch(() => []), Date.now()).catch(() => undefined);
    return json({
      ...st,
      ...(payHealth?.problem ? { payHealth } : {}),
      // 시험 서버: 본 서버의 '오늘의 판정'(이전 규칙)이 아니라 이 코드의 지금 판정을 보인다 — 실험 결과를 보는 곳이므로
      ...(ab ? { ab, warRisk: { ...st.warRisk.live, live: st.warRisk.live, yesterday: st.warRisk.official?.yesterday } } : {}), // '어제' 비교만은 본 서버의 어제 판정을 그대로 쓴다
      setup: {
        ntfySubscribeUrl: env.NTFY_TOPIC ? `${env.NTFY_SERVER ?? "https://ntfy.sh"}/${env.NTFY_TOPIC}` : null,
        connectorUrl: `${url.origin}/mcp/${env.KEW_SECRET}`,
        pushChannels: pushChannels(env),
      },
    });
  }
  if (url.pathname === "/api/ops/inbox" && req.method === "GET") {
    // 운영자 알림 목록 (11/6): 운영자 알림(그때 화면) + 단계 변화 리포트, 최신이 위. 실시간 대시보드는 목록 화면의 운영자 전용 버튼으로
    const sign = async (id: string) => `${url.origin}/ops/r/${encodeURIComponent(id)}?s=${await snapSig(env.KEW_SECRET!, id)}`;
    const ops = (await loadOpsSnaps(store)).map((x) => ({ id: x.id, at: x.at, headline: x.title, kind: "ops" as const }));
    // 리포트마다 '손님에게 갔는지'를 붙인다 (12/17 점검: 전에는 승인 대기·보내지 않은 것까지 모두 '손님도 받음'으로 보였다). 승인 기록이 없는 옛 리포트는 숨김 표시로만 가린다
    const { loadApprovals: loadAp } = await import("../core/phasealert.js");
    const apBy = new Map((await loadAp(store)).filter((a) => a.reportId).map((a) => [a.reportId!, a]));
    const phase = (await loadReports(store)).filter((r) => r.kind === "change").map((r) => { const a = apBy.get(r.id); return { id: r.id, at: r.at, headline: r.headline, kind: "change" as const, phase: r.phase, direction: r.direction, to: a ? a.status : r.held ? "held" : "sent", ...(a?.delivery ? { devices: a.delivery.paid.sent } : {}) }; });
    const items = [...ops, ...phase].sort((a, b) => b.at - a.at).slice(0, 200);
    return json({ items: await Promise.all(items.map(async (x) => ({ ...x, url: await sign(x.id) }))) });
  }
  if (url.pathname === "/api/ops/report-link" && req.method === "GET") {
    const id = url.searchParams.get("id") ?? "";
    if (!id || !(await loadFull(store, id))) return json({ error: "없는 리포트" }, 404);
    return json({ url: `${url.origin}/ops/r/${encodeURIComponent(id)}?s=${await snapSig(env.KEW_SECRET!, id)}` });
  }
  if (url.pathname === "/api/billing/summary" && req.method === "GET") {
    const { INBOX_OPENS_KEY, opensSummary } = await import("../core/inboxstats.js");
    return json({ ...(await billingSummary(store, Date.now())), inboxOpens: opensSummary(await store.getKv(INBOX_OPENS_KEY).catch(() => null), Date.now()) });
  }
  if (url.pathname === "/api/billing/orders" && req.method === "GET") {
    const kst = (ms?: number) => (ms ? new Date(ms + 9 * 3600_000).toISOString().slice(5, 19).replace("T", " ") : null);
    return json((await loadOrders(store)).slice(-10).reverse().map((o) => ({ order: o.orderId, status: o.status, created: kst(o.createdAt), paid: kst(o.paidAt), mulNo: o.mulNo ?? null, devices: o.devices.length, via: o.via ? viaLabel(o.via) : null, on: (o.viaOn ?? []).map(viaLabel), startReport: !!o.startReportId, own: !!o.own })));
  }
  if (url.pathname === "/api/billing/find" && req.method === "GET") {
    const q = url.searchParams.get("q") ?? "";
    const o = (await loadOrders(store)).find((x) => x.status === "paid" && (x.orderId === q || x.mulNo === q));
    return o ? json({ order: o.orderId, inbox: `${url.origin}/me?code=${o.code}`, devices: o.devices.length }) : json({ error: "결제된 주문 없음" }, 404);
  }
  if (url.pathname === "/api/billing/own" && req.method === "POST") {
    // 운영자 본인의 결제를 손님 수·매출 합계에서 뺀다 (11/18). {orderId} 또는 {paidAt:"MM-DD HH:MM"}, 풀려면 {own:false}
    const body = (await req.json().catch(() => null)) as { orderId?: string; paidAt?: string; own?: boolean } | null;
    const o = await markOwn(store, { orderId: body?.orderId, paidAt: body?.paidAt }, body?.own !== false, Date.now());
    return o ? json({ ok: true, order: o.orderId, own: !!o.own }) : json({ error: "결제된 주문을 하나로 찾지 못했어요" }, 404);
  }
  if (url.pathname === "/api/billing/demo" && req.method === "POST") {
    // 화면 확인용 예시 알림을 한 주문(코드)에만 붙인다 — 다른 손님에게는 보이지 않는다. {code, count} 붙이기 / {code, remove:true} 떼기
    const body = (await req.json().catch(() => null)) as { code?: string; count?: number; remove?: boolean } | null;
    const o = await paidOrderByCode(store, body?.code ?? "");
    if (!o) return json({ error: "결제된 코드가 아니에요" }, 404);
    if (body?.remove) { await setExtraReports(store, o.orderId, [], Date.now()); return json({ ok: true, removed: true }); }
    const st = await buildState(store, Date.now() - 168 * 3600_000, env.DISABLED_SOURCES);
    const made = await addDemoReports(store, st.warRisk, freezeState(st as unknown as Record<string, unknown>), Math.min(Math.max(body?.count ?? 3, 1), 8), Date.now());
    await setExtraReports(store, o.orderId, [...(o.extraReportIds ?? []), ...made.map((r) => r.id)], Date.now());
    return json({ ok: true, added: made.length });
  }
  if (url.pathname === "/api/billing/last-reject" && req.method === "GET") return json(JSON.parse((await store.getKv("billing:last_reject")) ?? "null"));
  if (url.pathname === "/api/billing/refund" && req.method === "POST") {
    const body = (await req.json().catch(() => null)) as { orderId?: string; code?: string; reason?: string } | null;
    if (!body?.orderId && !body?.code) return json({ error: "orderId 또는 code 필요" }, 400);
    const cfg = payAppConfig(env);
    if (!cfg) return json({ error: "페이앱 연동 정보 없음" }, 503);
    const r = await refundOrder(store, cfg, { orderId: body.orderId, code: body.code }, body.reason ?? "고객 요청 환불", Date.now());
    if (!r.ok) return json({ error: r.error }, 400);
    for (const ep of r.devices) await removeSub(store, ep);
    return json({ ok: true, orderId: r.orderId, devicesRemoved: r.devices.length });
  }
  if (url.pathname === "/api/push/health" && req.method === "GET") {
    // 결제한 손님 기기마다 서버에 알림 구독이 아직 있는지 (11/24: 손님이 '알림함에는 보이는데 폰에 안 울린다'고 했다). 주소·코드는 내보내지 않는다
    const subs = await loadSubs(store);
    const live = new Map(subs.map((s) => [s.endpoint, s]));
    const kst = (ms?: number) => (ms ? new Date(ms + 9 * 3600_000).toISOString().slice(5, 16).replace("T", " ") : null);
    const host = (e: string) => { try { return new URL(e).hostname.replace(/^.*\.(push\.apple\.com)$/, "$1"); } catch { return "?"; } };
    const orders = (await loadOrders(store)).filter((o) => o.status === "paid");
    return json({
      last: JSON.parse((await store.getKv("push:last")) ?? "null"),
      orders: orders.map((o) => ({ order: `…${o.orderId.slice(-4)}`, paid: kst(o.paidAt), own: !!o.own, devices: o.devices.map((e) => { const s = live.get(e); return { push: host(e), subscribed: !!s, who: s?.who ?? null, fails: s?.fails ?? 0, lastStatus: (s as { lastStatus?: number } | undefined)?.lastStatus ?? null }; }) })),
      subs: { total: subs.length, byWho: subs.reduce((m, s) => ({ ...m, [s.who ?? "?"]: ((m as Record<string, number>)[s.who ?? "?"] ?? 0) + 1 }), {} as Record<string, number>) },
    });
  }
  if (url.pathname === "/api/push/subs" && req.method === "GET") {
    const subs = await loadSubs(store);
    return json({ total: subs.length, owner: subs.filter((s) => s.who === "owner").length, public: subs.filter((s) => s.who !== "owner").length });
  }
  if (url.pathname === "/api/run" && req.method === "POST") {
    const body = (await req.json().catch(() => ({}))) as { only?: string[]; dryRun?: boolean };
    if (body.only || body.dryRun) return json(await runCycle(env, store, { only: body.only, dryRun: body.dryRun }));
    return json(await runAndRecord(env, store, Date.now(), "manual"));
  }
  if (url.pathname === "/api/deep" && req.method === "GET") {
    // 심층 분석 요청·보고서·이번 달 사용량
    const notes = await store.getNotes(Date.now() - 30 * 86400_000);
    return json({
      requests: notes.filter((n) => n.kind === "deep_request").slice(0, 10),
      reports: notes.filter((n) => n.kind === "deep_report").slice(0, 5),
      usage: await loadMonthUsage(store, Date.now()),
      state: JSON.parse((await store.getKv("deep:state")) ?? "{}"),
      lastError: JSON.parse((await store.getKv("deep:last_error")) ?? "null"),
      configured: !!(env.CLAUDE_ROUTINE_URL && env.CLAUDE_ROUTINE_TOKEN),
    });
  }
  if (url.pathname === "/api/deep/fire" && req.method === "POST") {
    // 수동 실행·점검: dryRun=true 면 깨우지 않고 판단만, force=true 면 '이미 조사함'·하루 횟수 무시 (한 달 상한은 지킴),
    // external=true 면 요청만 기록하고 깨우기는 호출한 쪽이 직접 한다 (예: Claude 세션의 fire_trigger 로 시험 실행)
    const body = (await req.json().catch(() => ({}))) as { dryRun?: boolean; force?: boolean; external?: boolean };
    const st = await buildState(store, Date.now() - 72 * 3600_000, env.DISABLED_SOURCES);
    const r = await maybeFireDeep(store, env, { warRisk: st.warRisk, briefs: st.events.map((e) => e.brief), patterns: st.patterns, now: Date.now(), dashboardUrl: env.DASHBOARD_URL }, { dryRun: body.dryRun, force: body.force, external: body.external, manual: true });
    return json({ decision: r.decision, request: r.request && { ...r.request, payload: r.request.payload } });
  }
  if (url.pathname === "/api/ecos-series" && req.method === "GET") {
    // 과거 검증용: 한국은행 ECOS 일별 통계를 서버의 키로 받아 날짜·값만 돌려준다 (키는 응답·오류에 넣지 않는다).
    // ?stat=802Y001&item=0030000&from=20030101&to=20261031 · ?stat=802Y001&list=1 이면 항목 목록
    if (!env.ECOS_API_KEY) return json({ error: "ECOS_API_KEY 미설정" }, 400);
    const { ECOS_HISTORY_STATS, ecosItems, ecosSeries, redactKey } = await import("../core/collectors/ecos.js");
    const stat = url.searchParams.get("stat") ?? "802Y001";
    const item = url.searchParams.get("item") ?? "0030000";
    const from = url.searchParams.get("from") ?? "20030101";
    const to = url.searchParams.get("to") ?? new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
    if (!(ECOS_HISTORY_STATS as readonly string[]).includes(stat) || !/^[0-9A-Z]{4,10}$/.test(item) || !/^\d{8}$/.test(from) || !/^\d{8}$/.test(to)) return json({ error: "bad params" }, 400);
    try {
      if (url.searchParams.get("list")) return json({ stat, items: await ecosItems(env.ECOS_API_KEY, stat) });
      const rows = await ecosSeries(env.ECOS_API_KEY, stat, item, from, to);
      return json({ stat, item, from, to, count: rows.length, rows: rows.map((r) => [r.date, r.value]) });
    } catch (e) {
      return json({ error: redactKey(String((e as Error)?.message ?? e), env.ECOS_API_KEY) }, 502);
    }
  }
  if (url.pathname === "/api/history-source" && req.method === "GET") {
    // 긴장 온도계(과거 10년) 재구성용 1회성 자료 받기 — 키가 필요한 출처(네이버)와 이 컨테이너에서 막힌 출처(위키미디어)를 서버가 대신 받는다.
    // 허용 목록만: naver(묶음 번호), wiki(문서 번호), wikiparse(정해진 문서). 키·인증값은 응답에 넣지 않는다.
    const kind = url.searchParams.get("kind");
    const from = url.searchParams.get("from") ?? "";
    const to = url.searchParams.get("to") ?? "";
    try {
      if (kind === "naver") {
        const { NAVER_GROUPS, fetchNaverHistory } = await import("../core/collectors/naver.js");
        const g = NAVER_GROUPS[Number(url.searchParams.get("group"))];
        if (!g || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return json({ error: "bad params" }, 400);
        if (!env.NAVER_CLIENT_ID || !env.NAVER_CLIENT_SECRET) return json({ error: "NAVER 키 미설정" }, 400);
        const j = await fetchNaverHistory(env.NAVER_CLIENT_ID, env.NAVER_CLIENT_SECRET, g, from, to);
        return json({ group: g.groupName, keywords: g.keywords, data: (j?.results?.[0]?.data ?? []).map((d: any) => [d.period, d.ratio]) });
      }
      if (kind === "wiki") {
        const { WIKI_BASKET, WIKI_UA } = await import("../core/collectors/wiki.js");
        const a = WIKI_BASKET[Number(url.searchParams.get("i"))];
        if (!a || !/^\d{8}$/.test(from) || !/^\d{8}$/.test(to)) return json({ error: "bad params" }, 400);
        const r = await fetch(`https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/${a[0]}.wikipedia/all-access/user/${encodeURIComponent(a[1])}/daily/${from}/${to}`, { headers: { "User-Agent": WIKI_UA } });
        const j = (await r.json()) as any;
        return json({ project: a[0], article: a[1], status: r.status, data: (j?.items ?? []).map((it: any) => [String(it.timestamp).slice(0, 8), it.views]) });
      }
      if (kind === "wikiparse") {
        const page = url.searchParams.get("page") ?? "";
        if (!/^List_of_North_Korean_missile_tests$|^\d{4}_in_North_Korea$/.test(page)) return json({ error: "page not allowed" }, 400);
        const { WIKI_UA } = await import("../core/collectors/wiki.js");
        const r = await fetch(`https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(page)}&prop=wikitext&format=json&formatversion=2`, { headers: { "User-Agent": WIKI_UA } });
        const j = (await r.json()) as any;
        return json({ page, status: r.status, wikitext: j?.parse?.wikitext ?? null, error: j?.error?.info });
      }
      return json({ error: "unknown kind" }, 400);
    } catch (e) {
      return json({ error: String((e as Error)?.message ?? e).slice(0, 300) }, 502);
    }
  }
  if (url.pathname === "/api/push-probe" && req.method === "POST") {
    // ntfy.sh 가 이 Worker 의 발신 IP 를 얼마나 막는지 측정한다. 아무도 구독하지 않는 임시 토픽으로 보낸다.
    const topic = `kew-probe-${crypto.randomUUID().slice(0, 8)}`;
    const results: { attempt: number; status: number; ms: number }[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now();
      const res = await postWithRetry(fetch, env.NTFY_SERVER ?? "https://ntfy.sh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ topic, message: `probe ${i}` }) });
      results.push({ attempt: i + 1, status: res.status, ms: Date.now() - t0 });
    }
    return json({ topic, results, okRate: results.filter((r) => r.status === 200).length / results.length });
  }
  if (url.pathname === "/api/ais-probe" && req.method === "POST") {
    // aisstream 진단: 지정 영역을 짧게 표본 수집해 프레임 수·형식·종료 사유를 반환 (키 값은 반환하지 않음)
    if (!env.AISSTREAM_API_KEY) return json({ error: "AISSTREAM_API_KEY 미설정" }, 400);
    const body = (await req.json().catch(() => ({}))) as { box?: [[number, number], [number, number]]; ms?: number };
    const { sampleAis, vesselMetrics } = await import("../core/collectors/ais.js");
    try {
      const s = await sampleAis(env.AISSTREAM_API_KEY, body.box, Math.min(body.ms ?? 10000, 25000));
      return json({ box: body.box ?? "yellow_sea", messages: s.messages, vessels: s.vessels.size, diag: s.diag, metrics: vesselMetrics(s) });
    } catch (e) {
      return json({ error: String((e as Error)?.message ?? e) }, 200);
    }
  }
  if (url.pathname === "/api/threads" && req.method === "GET") {
    // 스레드 자동 게시 상태: 최근 올린 글·실패 이유, 그리고 나갈 글의 견본 (소개 글 전부 · 뉴스 글 전부)
    const th = await import("../core/threads.js");
    const site = (env.PUBLIC_URL ?? url.origin).replace(/^https?:\/\//, "");
    const samples = [
      ...th.INTRO_TEXTS.map((_, i) => ({ ...th.threadsText("intro", i, site), images: th.PROMO_IMAGES.map((p) => (env.PUBLIC_URL ?? url.origin) + p) })),
      ...th.NEWS_TEXTS.map((_, i) => th.threadsText("news", i, site, "북한, 탄도미사일 2발 발사 → 동해 (견본)")),
    ];
    return json({ ...(await th.threadsStatus(env, store)), samples });
  }
  if (url.pathname === "/api/threads/post" && req.method === "POST") {
    // 스레드 ③ 개발 소식: 사용자가 "오늘 수정한 것들 올리자"고 할 때 에이전트가 쓴 글을 올린다 (운영자 비밀값)
    // {"intro": true} 이면 앱 소개 글(정해 둔 문장) + 예시 화면 2장을 지금 올린다
    const body = (await req.json().catch(() => ({}))) as { text?: string; intro?: boolean };
    const th = await import("../core/threads.js");
    return json(await th.postThreadsManual(env, store, String(body.text ?? ""), Date.now(), fetch, undefined, { intro: body.intro === true }));
  }
  if (url.pathname === "/api/ops/approvals" && req.method === "GET") {
    const { loadApprovals } = await import("../core/phasealert.js");
    // 승인 전에 그때의 대시보드를 볼 수 있게 서명한 주소를 함께 준다 (12/1 사용자: "보내기 전에 그 당시 대시보드를 확인하고 보내게")
    // 그때 화면이 있는지는 리포트 목록으로만 본다 — 전에는 0.5MB 짜리 화면을 스무 장까지 읽어 '있는지'만 확인했다 (12/17 점검)
    const items = (await loadApprovals(store)).slice().reverse().slice(0, 20);
    const known = new Set((await loadReports(store).catch(() => [])).map((r) => r.id));
    return json({ now: Date.now(), items: await Promise.all(items.map(async (a) => ({ ...a, ...(a.reportId && known.has(a.reportId) ? { view: `${url.origin}/ops/r/${encodeURIComponent(a.reportId)}?s=${await snapSig(env.KEW_SECRET!, a.reportId)}` } : {}) }))) });
  }
  if (url.pathname === "/api/ops/approvals" && req.method === "POST") {
    // 손님 알림 승인·거절 (12/1) — 운영자 열쇠가 있어야 한다
    const body = (await req.json().catch(() => ({}))) as { id?: string; send?: boolean; refresh?: boolean; reopen?: boolean };
    if (!body.id) return json({ error: "id 필요" }, 400);
    if ((body as { event?: string }).event) {
      // 운영자가 고른 사건으로 손님 알림 승인 요청 만들기 (12/9) — 손님에게는 승인 전까지 가지 않는다
      const eid = String((body as { event?: string }).event);
      const st = await buildState(store, Date.now() - 72 * 3600_000, env.DISABLED_SOURCES);
      const { foldOverlapping } = await import("../core/correlate.js");
      const e = foldOverlapping(await store.getEvents(Date.now() - 72 * 3600_000)).find((x) => x.id === eid);
      if (!e) return json({ ok: false, error: "없는 사건" }, 404);
      const { requestEventApproval } = await import("../core/phasealert.js");
      return json(await requestEventApproval(store, env, st.warRisk.live, e, Date.now(), fetch, freezeState(st as unknown as Record<string, unknown>)));
    }
    if (body.reopen) {
      // '보내지 않음'을 다시 승인 대기로 (12/1: 배포 직후 옛 코드가 '다시 만들기' 요청을 '보내지 않기'로 처리했다). 손님에게 안 간 것만
      const { reopenApproval } = await import("../core/phasealert.js");
      return json(await reopenApproval(store, body.id, Date.now()));
    }
    // 보내기·보내지 않기는 send 가 true/false 로 분명할 때만 처리한다 — 모르는 요청이 '보내지 않기'로 처리되지 않게
    if (!body.refresh && typeof body.send !== "boolean") return json({ error: "send(true/false)·refresh·reopen·event 중 하나가 필요" }, 400);
    if (body.refresh) {
      // 지금 상태로 다시 얼리기 (12/1) — 오류를 고친 뒤 보낼 화면을 새로 만든다. 손님에게는 아무것도 가지 않는다
      const st = await buildState(store, Date.now() - 168 * 3600_000, env.DISABLED_SOURCES);
      const { refreshApproval } = await import("../core/phasealert.js");
      return json(await refreshApproval(store, env, body.id, st.warRisk.live, Date.now(), freezeState(st as unknown as Record<string, unknown>)));
    }
    // 누가 처리했나: 운영자 앱의 버튼은 표시(X-Kew-Client: ops-app)를 달아 보낸다. 표시 없이 온 결정(직접 호출)은 처리하되 운영자에게 바로 알린다
    const { decideApproval } = await import("../core/phasealert.js");
    return json(await decideApproval(store, env, body.id, body.send === true, Date.now(), fetch, req.headers.get("x-kew-client") === "ops-app" ? "app" : "api"));
  }
  if (url.pathname === "/api/ops/phase-correction" && req.method === "POST") {
    // 잘못 나간 단계 알림 정정 (12/1). send=false 면 알림이 기억하는 단계만 지금 계산값으로 되돌린다(자동 '내려갔어요' 알림을 막는다). send=true 는 운영자가 문구를 승인한 뒤에만
    const body = (await req.json().catch(() => ({}))) as { title?: string; body?: string; send?: boolean };
    const st = await buildState(store, Date.now() - 168 * 3600_000, env.DISABLED_SOURCES);
    const { correctPhaseAlert } = await import("../core/phasealert.js");
    if (body.send && (!body.title || !body.body)) return json({ error: "send 에는 title·body 가 필요" }, 400);
    return json(await correctPhaseAlert(store, env, st.warRisk.live, Date.now(), { title: String(body.title ?? ""), body: String(body.body ?? ""), send: body.send === true }, fetch, freezeState(st as unknown as Record<string, unknown>)));
  }
  if (url.pathname === "/api/ops/test-alert" && req.method === "POST") {
    // 손님용 알림 길 전체를 시험한다. 여기서는 승인 요청만 만든다 — 손님에게는 운영자가 앱에서 [손님에게 보내기]를 눌러야 간다 (12/17 점검: 전에는 force=1 이면 승인 없이 바로 나갔다)
    const sum = await billingSummary(store, Date.now());
    const st = await buildState(store, Date.now() - 168 * 3600_000, env.DISABLED_SOURCES);
    const { requestTestAlert } = await import("../core/phasealert.js");
    const r = await requestTestAlert(store, env, st.warRisk.live, Date.now(), fetch, freezeState(st as unknown as Record<string, unknown>));
    return json({ paid: sum.paid, requested: true, sentToCustomers: false, message: `승인 요청을 만들었어요. 운영자 앱에서 [손님에게 보내기]를 눌러야 손님 ${sum.paid}명에게 가요.`, reportId: r.reportId, approval: r.approval.id });
  }
  if (url.pathname === "/api/test-push" && req.method === "POST") {
    // 테스트 푸시도 실제 알림과 같은 모양으로 — 지금 상황·어제 대비·대시보드 주소 (2026-11-04)
    const st = await buildState(store, Date.now() - 24 * 3600_000, env.DISABLED_SOURCES);
    const sit = await situationFromRecords(store, Date.now(), `${st.warRisk.phase}단계 ${st.warRisk.phaseLabel}`);
    const label = st.threat.level > 1 ? st.threat.label : `${st.warRisk.phase}단계 ${st.warRisk.phaseLabel}`;
    const body = sit
      ? pushBody({ ...sit, label }, `[테스트] ${st.threat.level > 1 ? st.threat.summary : "최근 24시간 북한 발사·포격 없음"}`, env.DASHBOARD_URL)
      : `지금 한반도 상황 : ${label}\n[테스트] 연결 확인\n대시보드 : ${env.DASHBOARD_URL ?? ""}`;
    // 테스트는 첫 글자부터 테스트여야 한다 (2026-11-04: '주의 (약 4%) 테스트' 는 잘리면 실제 악화로 읽혔다). 실제 알림 틀(pushBody)을 쓰지 않는다
    const testBody = [`🧪 테스트 알림 — 실제 상황 아님`, `연결 확인용입니다. 지금 상황은 평소와 같이 ${label}입니다.`, env.DASHBOARD_URL ? `대시보드 : ${env.DASHBOARD_URL}/ops` : ""].filter(Boolean).join("\n");
    void body;
    return json(await sendPush(env, { title: "🧪 테스트 — 실제 상황 아님", body: testBody, priority: 2, url: (env.DASHBOARD_URL ? `${env.DASHBOARD_URL}/ops` : undefined), tag: "kew-test" }, fetch, store));
  }
  return json({ error: "not found" }, 404);
}
