// Her dakika çalışan zamanlanmış görev.

import { isDue, tickOf } from "./schedule.ts";
import { jobsFor, probeState, RETENTION_DAYS } from "./data.ts";
import { makeBatches, OUTAGE_RECHECK_S, runAbroad, runJobs, type RunOptions } from "./monitor.ts";
import { checkProbeHealth } from "./agent.ts";
import type { CheckJob, Ctx, Env } from "./types.ts";

export async function scheduled(env: Env, ctx: Ctx, scheduledMs: number, opts: RunOptions = {}): Promise<{ due: number; batches: number }> {
  const tick = tickOf(scheduledMs);
  await env.DB.prepare("INSERT INTO meta (key, value) VALUES ('last_cron', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(String(scheduledMs)).run();

  // Günde bir kez eski kayıtları temizle (UTC 03:00 turunda).
  if (tick % 1440 === 180) {
    const runCutoff = tick - RETENTION_DAYS * 1440;
    const eventCutoff = scheduledMs - 90 * 86_400_000;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM runs WHERE at_min < ?").bind(runCutoff),
      env.DB.prepare("DELETE FROM events WHERE at < ?").bind(eventCutoff),
      env.DB.prepare("DELETE FROM ip_hits WHERE day < ?").bind(Math.floor(scheduledMs / 86_400_000) - RETENTION_DAYS),
    ]);
  }

  // Bakımı kapatılan paketlerin sessiz süresi doldu: durumlar sıfırlanır, siteler hemen yeniden
  // değerlendirilir. Bakım sonrası hâlâ erişilemeyen site için bildirim bundan sonra (iki tam turla doğrulanınca) gider.
  const ended = (await env.DB.prepare("SELECT id FROM packages WHERE maintenance = 0 AND quiet_until IS NOT NULL AND quiet_until <= ?")
    .bind(scheduledMs).all<{ id: string }>()).results;
  if (ended.length) {
    await env.DB.batch(ended.flatMap((p) => [
      env.DB.prepare("UPDATE sites SET status = 'unknown', status_since = NULL, tr_at = NULL, anchor_min = ? WHERE package_id = ?").bind(tick, p.id),
      env.DB.prepare("UPDATE packages SET quiet_until = NULL WHERE id = ?").bind(p.id),
    ]));
  }

  const probe = await probeState(env);
  if (probe.active) {
    // Türkiye kontrol noktası var: ana durumu ajan belirler. Burada yalnızca yurt dışı (Cloudflare) kontrolü
    // planlı sıklıkta yapılır; bildirim üretmez. Ajan uzun süredir sessizse yöneticiler uyarılır.
    await checkProbeHealth(env, scheduledMs, opts);
    const abroad = (await jobsFor(env)).filter((j) => isDue(j.site.interval_min, j.site.anchor_min, tick) || (j.site.cf_at ?? null) === null);
    const batches = abroad.length ? await dispatch(env, ctx, abroad, tick, scheduledMs, opts, "abroad") : 0;
    return { due: abroad.length, batches };
  }

  // Sırası gelen siteler ve erişilemeyen siteler: kesinti sürerken sıklık ne olursa olsun her dakika bakılır…
  // (bakım sonrası sıfırlanan siteler de hemen)
  const jobs = (await jobsFor(env)).filter((j) => j.site.status === "down" || isDue(j.site.interval_min, j.site.anchor_min, tick)
    || (j.site.status === "unknown" && j.site.anchor_min === tick));
  let batches = jobs.length ? await dispatch(env, ctx, jobs, tick, scheduledMs, opts) : 0;

  // …ve aynı dakikanın 30. saniyesinde bir kez daha (bu turda yeni düşenler dahil). Böylece düzelme en geç
  // 30 sn içinde fark edilir. Bildirim yalnızca durum değiştiğinde gider; ara kontroller bildirim üretmez.
  const down = (await env.DB.prepare(
    "SELECT s.id FROM sites s JOIN packages p ON p.id = s.package_id WHERE s.status = 'down' AND s.paused = 0 AND p.monitoring = 1",
  ).all<{ id: string }>()).results;
  if (down.length) {
    const delay = opts.outageRecheckMs ?? OUTAGE_RECHECK_S * 1000;
    const at = scheduledMs + delay;
    const wait = at - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const again = (await jobsFor(env, down.map((d) => d.id))).filter((j) => j.site.status === "down");
    if (again.length) batches += await dispatch(env, ctx, again, tick, at, { ...opts, nowMs: opts.nowMs === undefined ? undefined : opts.nowMs + delay });
  }
  return { due: jobs.length, batches };
}

/** İşleri gruplara bölüp çalıştırır; grup sayısını döner. */
async function dispatch(env: Env, ctx: Ctx, jobs: CheckJob[], tick: number, atMs: number, opts: RunOptions, mode: "main" | "abroad" = "main"): Promise<number> {
  const batches = makeBatches(jobs);
  const self = env.SELF;
  if (batches.length === 1 || !self || !env.INTERNAL_KEY) {
    // Tek grup ya da kendini çağırma yok: sırayla burada çalıştır.
    for (const b of batches) {
      const o = { ...opts, nowMs: opts.nowMs ?? atMs };
      if (mode === "abroad") await runAbroad(env, b, o);
      else await runJobs(env, b, tick, o);
    }
    return batches.length;
  }

  // Her grup ayrı bir çağrıda çalışır; böylece her biri kendi istek sınırına sahip olur.
  const key = env.INTERNAL_KEY;
  const calls = batches.map((b) => self.fetch("https://upsite.internal/internal/batch", {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-key": key },
    body: JSON.stringify({ tick, scheduledMs: atMs, siteIds: b.map((j) => j.site.id), mode }),
  }).then((r) => r.status).catch(() => 0));
  ctx.waitUntil(Promise.all(calls));
  await Promise.all(calls);
  return batches.length;
}

export async function handleBatch(env: Env, req: Request, opts: RunOptions = {}): Promise<Response> {
  if (!env.INTERNAL_KEY || req.headers.get("x-internal-key") !== env.INTERNAL_KEY) return new Response("forbidden", { status: 403 });
  const body = (await req.json()) as { tick: number; scheduledMs: number; siteIds: string[]; mode?: string };
  const jobs = await jobsFor(env, body.siteIds.slice(0, 60));
  const o = { ...opts, nowMs: opts.nowMs ?? body.scheduledMs };
  if (body.mode === "abroad") return Response.json({ checked: await runAbroad(env, jobs, o), changes: 0 });
  const t = await runJobs(env, jobs, body.tick, o);
  return Response.json({ checked: jobs.length, changes: t.length });
}
