// 신호 → 사건 클러스터링, 다중 출처 교차검증, 상태(공식확인/교차확인/미확인) 판정
import type { Category, CrisisEvent, EventStatus, Signal } from "./types.js";
import { clamp, haversineKm, hash } from "./util.js";

interface GroupRule {
  categories: Category[];
  windowMs: number;
  radiusKm?: number;
  /** 같은 이야기(제목 앞부분이 같은 기사)끼리만 묶는다 — 넓은 그물로 받은 소식은 서로 다른 사건이 한 덩어리가 되면 안 된다 */
  sameStory?: boolean;
}

export const GROUPS: Record<string, GroupRule> = {
  strike: { categories: ["air_raid_alert", "missile", "artillery", "civil_alert_other"], windowMs: 3 * 3600_000 },
  nuclear: { categories: ["nuclear_test", "seismic_anomaly"], windowMs: 2 * 3600_000, radiusKm: 150 },
  launch: { categories: ["launch_notice"], windowMs: 24 * 3600_000, radiusKm: 300 },
  gnss: { categories: ["gps_interference"], windowMs: 24 * 3600_000 },
  aviation: { categories: ["aviation_emergency"], windowMs: 3600_000, radiusKm: 100 },
  airspace: { categories: ["airspace_anomaly"], windowMs: 2 * 3600_000 },
  incursion: { categories: ["air_incursion"], windowMs: 12 * 3600_000 },
  security: { categories: ["security_news"], windowMs: 12 * 3600_000, sameStory: true },
  evacuation: { categories: ["evacuation"], windowMs: 24 * 3600_000 },
  posture: { categories: ["posture"], windowMs: 24 * 3600_000 },
  world: { categories: ["world_event"], windowMs: 24 * 3600_000 },
  // 배경 관측(북한 인터넷 장애 경보·여행경보 갱신): 같은 '기타 안내' 종류를 쓰지만 발사·포격 사건이 아니다. 따로 묶는다 (아래 groupOfSignal)
  notice: { categories: [], windowMs: 6 * 3600_000 },
};
/** 사건이 아니라 배경을 재는 수집원 — 이들의 신호는 발사·포격 기사와 한 사건으로 묶이면 안 된다 */
export const OBSERVER_SOURCES = new Set(["ioda", "travel"]);
/**
 * 신호가 들어갈 묶음. 2026-11-18: 북한 인터넷 장애 경보(IODA, 센서)가 3시간 안에 나온 '미사일' 분석 기사 한 건과 한 사건으로 묶여
 * '1차 원천 + 언론 = 교차확인된 발사'가 됐고, 화면에 "북한, 미사일(종류 미상) 발사"가 떴다 — 발사는 없었다.
 */
export function groupOfSignal(s: Pick<Signal, "category" | "source">): string {
  return OBSERVER_SOURCES.has(s.source) && s.category === "civil_alert_other" ? "notice" : groupOf(s.category);
}

export function groupOf(c: Category): string {
  for (const [g, r] of Object.entries(GROUPS)) if (r.categories.includes(c)) return g;
  return "other";
}

/** 클러스터링 기준 시각: 발생 > 공개 > 감지 */
export function signalTime(s: Signal): number {
  return s.eventTime ?? s.publishedTime ?? s.detectedTime;
}

/** 같은 내용이 다른 ID로 재게시된 경우(예: 재난문자 지역별 중복 발송) 제거 */
export function dedupeSignals(signals: Signal[]): Signal[] {
  const byId = new Map<string, Signal>();
  const byContent = new Set<string>();
  for (const s of [...signals].sort((a, b) => a.detectedTime - b.detectedTime)) {
    if (byId.has(s.id)) continue;
    const contentKey = `${s.source}|${s.category}|${s.title.replace(/\s+/g, "").slice(0, 80)}|${Math.floor(signalTime(s) / 600_000)}`;
    if (byContent.has(contentKey)) continue;
    byId.set(s.id, s);
    byContent.add(contentKey);
  }
  return [...byId.values()];
}

/** 제목의 이야기 열쇠: [속보]·(종합)·따옴표·띄어쓰기를 떼고 앞 10자 */
export const storyOf = (t: string) => t.replace(/\[[^\]]*\]|\((?:종합|\d보)[^)]*\)|["'“”‘’<>]/g, "").replace(/\s+/g, "").slice(0, 10);

const STATUS_RANK: Record<EventStatus, number> = { UNVERIFIED: 0, CORROBORATED: 1, CONFIRMED: 2 };
export const statusRank = (s: EventStatus) => STATUS_RANK[s];

export function correlate(signals: Signal[]): CrisisEvent[] {
  const sorted = dedupeSignals(signals).sort((a, b) => signalTime(a) - signalTime(b));
  // 1단계: 비언론 신호로 클러스터 형성. 2단계: 언론 신호를 기존 클러스터에 부착하거나 단독 클러스터 생성
  const clusters: { group: string; signals: Signal[] }[] = [];
  const fits = (c: { group: string; signals: Signal[] }, s: Signal) => {
    const rule = GROUPS[c.group];
    if (!rule || groupOfSignal(s) !== c.group) return false;
    if (c.group === "notice" && !c.signals.some((x) => x.source === s.source)) return false; // 인터넷 장애와 여행경보도 서로 다른 일이다
    const t = signalTime(s);
    const inWindow = c.signals.some((x) => Math.abs(signalTime(x) - t) <= rule.windowMs);
    if (!inWindow) return false;
    if (rule.sameStory && !c.signals.some((x) => storyOf(x.title) === storyOf(s.title))) return false;
    if (rule.radiusKm && s.lat !== undefined && s.lon !== undefined) {
      const located = c.signals.filter((x) => x.lat !== undefined && x.lon !== undefined);
      if (located.length && !located.some((x) => haversineKm(x.lat!, x.lon!, s.lat!, s.lon!) <= rule.radiusKm!)) return false;
    }
    return true;
  };
  for (const pass of ["primary", "media"] as const) {
    for (const s of sorted) {
      if ((s.sourceKind === "media") !== (pass === "media")) continue;
      const c = clusters.find((c) => fits(c, s));
      if (c) c.signals.push(s);
      else clusters.push({ group: groupOfSignal(s), signals: [s] });
    }
  }
  return clusters.map((c) => buildEvent(c.group, c.signals));
}

/** 독립 출처 단위: 언론은 언론사(도메인)별, 그 외는 소스별 */
export function providerOf(s: Signal): string {
  if (s.sourceKind !== "media" || !s.url) return s.source;
  try {
    return new URL(s.url).hostname.replace(/^www\./, "");
  } catch {
    return s.source;
  }
}

export function buildEvent(group: string, sigs: Signal[]): CrisisEvent {
  const primary = sigs.filter((s) => s.sourceKind !== "media");
  const media = sigs.filter((s) => s.sourceKind === "media");
  const quoting = media.filter((s) => s.citesOfficial && !s.retraction);
  const quotingOutlets = new Set(quoting.map(providerOf));
  const anchor = [...sigs].sort((a, b) => a.detectedTime - b.detectedTime || a.id.localeCompare(b.id))[0];
  const providers = new Set(sigs.map(providerOf));
  const live = primary.filter((s) => !s.retraction);
  const retracted = primary.some((s) => s.retraction);
  const drill = primary.length > 0 && primary.every((s) => s.drill);

  // 1차 원천이 없으면 '공식발표를 인용한 서로 다른 언론사 2곳 이상'일 때만 교차확인으로 본다
  const basis: CrisisEvent["basis"] = primary.length ? "primary" : quotingOutlets.size ? "official_quote" : "media";
  let status: EventStatus = "UNVERIFIED";
  if (live.some((s) => s.sourceKind === "official" && !s.drill)) status = "CONFIRMED";
  else if (primary.length > 0 && providers.size >= 2) status = "CORROBORATED";
  else if (basis === "official_quote" && quotingOutlets.size >= 2) status = "CORROBORATED";
  // 서로 다른 나라 정부의 발표를 인용했으면(합참 + 일본 정부 등) 같은 언론사로 들어왔어도 교차확인이다 (12/9: 연합뉴스가 합참과 교도(일본 정부)를 둘 다 전해 '한 언론사'로 세어져 미확인이 됐다)
  else if (basis === "official_quote" && authoritiesOf(media.filter((s) => !s.retraction)).size >= 2) status = "CORROBORATED";

  const scored = primary.length ? primary : quoting.length ? quoting : sigs;
  const base = Math.max(0, ...scored.map((s) => s.severity));
  let severity = clamp(base + 5 * (providers.size - 1));
  if (retracted) severity = Math.min(severity, 30);
  if (drill) severity = Math.min(severity, 20);

  const lead = [...scored].sort((a, b) => b.severity - a.severity)[0];
  const located = sigs.find((s) => s.lat !== undefined);
  const min = (xs: (number | undefined)[]) => {
    const v = xs.filter((x): x is number => x !== undefined);
    return v.length ? Math.min(...v) : undefined;
  };
  return {
    id: `evt_${hash(anchor.id)}`,
    group,
    categories: [...new Set(sigs.map((s) => s.category))],
    status,
    severity,
    title: lead.title,
    signalIds: sigs.map((s) => s.id),
    sources: [...providers],
    eventTime: min(sigs.map((s) => s.eventTime)),
    firstPublishedTime: min(sigs.map((s) => s.publishedTime)),
    firstDetectedTime: Math.min(...sigs.map((s) => s.detectedTime)),
    firstMediaTime: min(media.map((s) => s.publishedTime ?? s.detectedTime)),
    drill,
    retracted,
    basis,
    breaking: quoting.some((s) => s.breaking),
    lat: located?.lat,
    lon: located?.lon,
  };
}


/** 인용한 정부 기관의 나라: 한국(합참·국방부·軍)·일본(日·방위성·교도)·미국(美·인도태평양사령부) */
export function authoritiesOf(sigs: Pick<Signal, "title">[]): Set<string> {
  const out = new Set<string>();
  for (const s of sigs) {
    if (/합참|합동참모|국방부|軍\b|軍 |\b군\s*"|JCS|South Korea'?s military/i.test(s.title)) out.add("kr");
    if (/日\s|日 "|日"|일본\s*(정부|방위성|총리|해상보안청)|방위성|교도|NHK|Japan'?s (defense|coast guard|government)/i.test(s.title)) out.add("jp");
    if (/美\s|美 "|미국\s*(정부|국방부)|인도태평양사령부|INDOPACOM|Pentagon/i.test(s.title)) out.add("us");
  }
  return out;
}

/** 사건 번호 → 그 사건을 이룬 신호 번호들 (지난 실행의 묶음 — 번호를 이어 쓰는 데 쓴다) */
export type EventMembers = Record<string, string[]>;
export const EVENT_MEMBERS_KEY = "events:members";

/**
 * 묶음이 바뀌어도 사건 번호를 잇는다 (2026-12-15, docs/INDICATORS.md 0.45).
 * correlate 는 매번 사흘 창 안의 신호를 처음부터 다시 묶고 번호를 가장 이른 신호에서 만든다 — 가장 이른 기사가 창 밖으로 빠지면
 * 남은 기사들이 새 번호의 사건이 됐다(12/9 발사 하나가 5~8개 사건). 지난 실행에서 같은 신호를 가졌던 사건의 번호를 그대로 쓴다.
 * - 제 번호가 이미 지난 묶음에 있으면(평소) 그대로. 아니면 신호가 가장 많이 겹치는 지난 사건의 번호(한 번만 쓴다).
 * - aging: 새 신호 없이 지난 묶음의 일부만 남은 사건(창 밖으로 빠지는 중) — 저장된 온전한 기록을 덮어쓰지 않는다.
 * - 1개짜리 사건은 기억하지 않는다(그 신호가 빠지면 사건도 없어진다).
 */
export function keepEventIds(events: CrisisEvent[], prev: EventMembers): { events: CrisisEvent[]; members: EventMembers; aging: Set<string> } {
  const owner = new Map<string, string>();
  for (const [id, sigs] of Object.entries(prev)) for (const s of sigs) if (!owner.has(s)) owner.set(s, id);
  const claimed = new Set<string>();
  const overlap = (e: CrisisEvent) => {
    const n = new Map<string, number>();
    for (const s of e.signalIds) {
      const o = owner.get(s);
      if (o) n.set(o, (n.get(o) ?? 0) + 1);
    }
    return n;
  };
  const counts = new Map(events.map((e) => [e, overlap(e)]));
  // 제 번호를 지난 묶음에서 그대로 찾은 사건이 먼저 번호를 갖는다
  for (const e of events) if (counts.get(e)!.has(e.id)) claimed.add(e.id);
  const byTime = [...events].sort((a, b) => a.firstDetectedTime - b.firstDetectedTime || a.id.localeCompare(b.id));
  for (const e of byTime) {
    if (claimed.has(e.id) && counts.get(e)!.has(e.id)) continue;
    const best = [...counts.get(e)!].filter(([id]) => !claimed.has(id)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    if (best) {
      e.id = best[0];
      claimed.add(best[0]);
    }
  }
  const members: EventMembers = {};
  const aging = new Set<string>();
  for (const e of events) {
    const before = prev[e.id];
    if (before) {
      const had = new Set(before);
      if (e.signalIds.every((s) => had.has(s)) && e.signalIds.length < before.length) aging.add(e.id);
    }
    const all = [...new Set([...(before ?? []), ...e.signalIds])];
    if (all.length >= 2) members[e.id] = all;
  }
  return { events, members, aging };
}

/**
 * 근거 신호가 겹치는 저장된 사건들을 하나로 접는다 — 0.45 이전에 다른 번호로 저장된 같은 발사(화면 '이전 주요 소식'의 중복).
 * 가장 먼저 감지된 사건의 번호·최초 알림 시각을 남기고, 근거가 모두 있으면 합친 근거로 사건을 다시 만든다.
 */
export function foldOverlapping<T extends CrisisEvent>(events: T[]): T[] {
  const sorted = [...events].sort((a, b) => a.firstDetectedTime - b.firstDetectedTime || a.id.localeCompare(b.id));
  const groupOfSig = new Map<string, T[]>();
  const groups: T[][] = [];
  for (const e of sorted) {
    let g: T[] | undefined;
    for (const s of e.signalIds) {
      const h = groupOfSig.get(s);
      if (h && h !== g) {
        if (!g) g = h;
        else {
          // 두 묶음을 잇는 사건 — 하나로 합친다
          g.push(...h);
          for (const x of h) for (const t of x.signalIds) groupOfSig.set(t, g);
          groups.splice(groups.indexOf(h), 1);
        }
      }
    }
    if (!g) groups.push((g = []));
    g.push(e);
    for (const s of e.signalIds) groupOfSig.set(s, g);
  }
  return groups.map((g) => {
    if (g.length === 1) return g[0];
    g.sort((a, b) => a.firstDetectedTime - b.firstDetectedTime || a.id.localeCompare(b.id));
    const first = g[0];
    const alerted = g.map((e) => e.alertedTime).filter((x): x is number => x !== undefined);
    const alertedTime = alerted.length ? Math.min(...alerted) : undefined;
    const signalIds = [...new Set(g.flatMap((e) => e.signalIds))];
    const evidence = new Map<string, Signal>();
    for (const e of g) for (const s of e.evidence ?? []) evidence.set(s.id, s);
    const ids = new Set(signalIds);
    const complete = signalIds.every((id) => evidence.has(id)) && first.group in GROUPS;
    const base = complete ? buildEvent(first.group, [...evidence.values()].filter((s) => ids.has(s.id))) : first;
    return {
      ...first,
      ...base,
      id: first.id,
      signalIds,
      firstDetectedTime: Math.min(...g.map((e) => e.firstDetectedTime)),
      ...(alertedTime !== undefined ? { alertedTime } : {}),
      ...(evidence.size ? { evidence: [...evidence.values()].sort((a, b) => signalTime(a) - signalTime(b)).slice(-60) } : {}),
    } as T;
  });
}
