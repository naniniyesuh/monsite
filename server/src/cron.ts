// Her dakika çalışan zamanlanmış görev.

import { isDue, tickOf } from "./schedule.ts";
import { jobsFor, RETENTION_DAYS } from "./data.ts";
import { makeBatches, OUTAGE_RECHECK_S, runJobs, type RunOptions } from "./monitor.ts";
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

  // Sırası gelen siteler ve erişilemeyen siteler: kesinti sürerken sıklık ne olursa olsun her dakika bakılır…
  const jobs = (await jobsFor(env)).filter((j) => j.site.status === "down" || isDue(j.site.interval_min, j.site.anchor_min, tick));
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
async function dispatch(env: Env, ctx: Ctx, jobs: CheckJob[], tick: number, atMs: number, opts: RunOptions): Promise<number> {
  const batches = makeBatches(jobs);
  const self = env.SELF;
  if (batches.length === 1 || !self || !env.INTERNAL_KEY) {
    // Tek grup ya da kendini çağırma yok: sırayla burada çalıştır.
    for (const b of batches) await runJobs(env, b, tick, { ...opts, nowMs: opts.nowMs ?? atMs });
    return batches.length;
  }

  // Her grup ayrı bir çağrıda çalışır; böylece her biri kendi istek sınırına sahip olur.
  const key = env.INTERNAL_KEY;
  const calls = batches.map((b) => self.fetch("https://upsite.internal/internal/batch", {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-key": key },
    body: JSON.stringify({ tick, scheduledMs: atMs, siteIds: b.map((j) => j.site.id) }),
  }).then((r) => r.status).catch(() => 0));
  ctx.waitUntil(Promise.all(calls));
  await Promise.all(calls);
  return batches.length;
}

export async function handleBatch(env: Env, req: Request, opts: RunOptions = {}): Promise<Response> {
  if (!env.INTERNAL_KEY || req.headers.get("x-internal-key") !== env.INTERNAL_KEY) return new Response("forbidden", { status: 403 });
  const body = (await req.json()) as { tick: number; scheduledMs: number; siteIds: string[] };
  const jobs = await jobsFor(env, body.siteIds.slice(0, 60));
  const t = await runJobs(env, jobs, body.tick, { ...opts, nowMs: opts.nowMs ?? body.scheduledMs });
  return Response.json({ checked: jobs.length, changes: t.length });
}
