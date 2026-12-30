import type { CheckResult } from "./types.ts";

/**
 * Site başına başarılı sayılan HTTP yanıt kodları. Yazım: "200-299, 404" (virgülle ayrılmış tek kodlar
 * ve tireli aralıklar). NULL/boş = varsayılan 200–299. Yanıt gelmezse (zaman aşımı, DNS, TLS, bağlantı)
 * ne yazılırsa yazılsın başarısızdır: kodlar yalnızca bir yanıt geldiğinde değerlendirilir.
 */
export const DEFAULT_OK = "200-299";
const MAX_PARTS = 20;

type Range = [number, number];

function parseRanges(spec: string): Range[] | null {
  const parts = spec.split(/[,;\s]+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > MAX_PARTS) return null;
  const out: Range[] = [];
  for (const p of parts) {
    const m = /^(\d{3})(?:\s*[-–]\s*(\d{3}))?$/.exec(p);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 100 || b > 599 || a > b) return null;
    out.push([a, b]);
  }
  return out;
}

/**
 * Kullanıcının yazdığını doğrular ve düzenli biçime çevirir ("404,200-299" → "200-299, 404").
 * Boş ya da varsayılanla aynıysa null (varsayılan). Geçersizse undefined.
 */
export function normalizeCodes(raw: unknown): string | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== "string") return undefined;
  if (!raw.trim()) return null;
  const ranges = parseRanges(raw);
  if (!ranges) return undefined;
  ranges.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const merged: Range[] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  const text = merged.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(", ");
  return text === DEFAULT_OK ? null : text;
}

export function codeAccepted(code: number, spec: string | null | undefined): boolean {
  const ranges = (spec && parseRanges(spec)) || [[200, 299] as Range];
  return ranges.some(([a, b]) => code >= a && code <= b);
}

/**
 * Bir kontrol sonucunu sitenin kabul edilen kodlarına göre yeniden değerlendirir (Cloudflare ve Türkiye
 * ajanı sonuçları için aynı kural; ajan güncellenemediği için karar sunucuda verilir).
 */
export function applyCodes(r: CheckResult, spec: string | null | undefined): CheckResult {
  if (r.code === null || r.code === undefined) return r;
  if (r.error !== null && r.error !== "http") return r;
  const ok = codeAccepted(r.code, spec);
  if (ok === r.ok && (ok ? r.error === null : r.error === "http")) return r;
  return { ...r, ok, error: ok ? null : "http" };
}

/** Geçmişe yazılacak kod: başarılı sayılan 2xx dışı yanıtlar 200 olarak yazılır (eski uygulamalar 2xx'e bakar). */
export function historyCode(r: CheckResult): number {
  if (r.ok) return r.code !== null && r.code !== undefined && r.code >= 200 && r.code < 300 ? r.code : 200;
  return r.code ?? -1;
}
