// Her dakika çalışan zamanlanmış görev.

import { isDue, tickOf } from "./schedule.ts";
import { abroadInfo, jobsFor, metaSet, probeState, RETENTION_DAYS, trPrimary } from "./data.ts";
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
      env.DB.prepare("DELETE FROM cf_ip_hits WHERE day < ?").bind(Math.floor(scheduledMs / 86_400_000) - RETENTION_DAYS),
    ]);
  }

  // Bakımı kapatılan paketlerin sessiz süresi doldu: durumlar sıfırlanır, siteler hemen yeniden
  // değerlendirilir. Bakım sonrası hâlâ erişilemeyen site için bildirim bundan sonra (iki tam turla doğrulanınca) gider.
  const ended = (await env.DB.prepare("SELECT id FROM packages WHERE maintenance = 0 AND quiet_until IS NOT NULL AND quiet_until <= ?")
    .bind(scheduledMs).all<{ id: string }>()).results;
  if (ended.length) {
    await env.DB.batch(ended.flatMap((p) => [
      env.DB.prepare("UPDATE sites SET status = 'unknown', status_since = NULL, tr_at = NULL, fail_count = 0, fail_since = NULL, cf_fail_count = 0, cf_fail_since = NULL, anchor_min = ? WHERE package_id = ?").bind(tick, p.id),
      env.DB.prepare("UPDATE packages SET quiet_until = NULL WHERE id = ?").bind(p.id),
    ]));
  }

  const probe = await probeState(env);
  if (probe.active) await checkProbeHealth(env, scheduledMs, opts);
  // Yurt dışı kontrollerinin yapıldığı Cloudflare veri merkezi (10 dakikada bir, uygulamada ülke adıyla gösterilir)
  if (tick % 10 === 0 || !probe.globalColo) await recordColo(env, opts);

  const all = await jobsFor(env);
  // Ana durumu Türkiye'den belirlenen paketler: burada yalnızca yurt dışı (Cloudflare) kontrolü, planlı
  // sıklıkta ve yalnızca paketin yurt dışı kontrol noktası açıksa. Yurt dışı bildirimleri paket ayarıyla kapatılabilir.
  // Şüpheli ya da erişilemez: kesinti onayı/düzelme için her dakika ve 30. saniyede yeniden bakılır.
  const hot = (j: CheckJob) => j.site.status === "down" || (j.site.fail_count ?? 0) > 0;
  const hotAbroad = (j: CheckJob) => j.site.cf_status === "down" || (j.site.cf_fail_count ?? 0) > 0;
  const abroad = all.filter((j) => abroadInfo(probe, j.pkg)
    && (isDue(j.site.interval_min, j.site.anchor_min, tick) || (j.site.cf_at ?? null) === null || hotAbroad(j)));
  let batches = abroad.length ? await dispatch(env, ctx, abroad, tick, scheduledMs, opts, "abroad") : 0;

  // Ana durumu Cloudflare'den belirlenen paketler (ajan yok ya da paketin Türkiye kontrol noktası kapalı).
  // Sırası gelen siteler, şüpheli ve erişilemeyen siteler (bakım sonrası sıfırlananlar da hemen).
  const primary = all.filter((j) => !trPrimary(probe, j.pkg));
  const jobs = primary.filter((j) => hot(j) || isDue(j.site.interval_min, j.site.anchor_min, tick)
    || (j.site.status === "unknown" && j.site.anchor_min === tick));
  batches += jobs.length ? await dispatch(env, ctx, jobs, tick, scheduledMs, opts) : 0;

  // …ve aynı dakikanın 30. saniyesinde bir kez daha (bu turda şüpheli olanlar dahil): kesinti onayı
  // (varsayılan 5 kontrol ≈ 2 dk) ve düzelme 30 sn aralıkla izlenir. Bildirim yalnızca durum değiştiğinde gider.
  const ids = new Set(all.map((j) => j.site.id));
  const hotIds = (await env.DB.prepare(
    `SELECT s.id FROM sites s JOIN packages p ON p.id = s.package_id WHERE s.paused = 0 AND p.monitoring = 1
       AND (s.status = 'down' OR s.fail_count > 0 OR s.cf_status = 'down' OR s.cf_fail_count > 0)`,
  ).all<{ id: string }>()).results.map((d) => d.id).filter((id) => ids.has(id));
  if (hotIds.length) {
    const delay = opts.outageRecheckMs ?? OUTAGE_RECHECK_S * 1000;
    const at = scheduledMs + delay;
    const wait = at - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const fresh = await jobsFor(env, hotIds);
    const o = { ...opts, nowMs: opts.nowMs === undefined ? undefined : opts.nowMs + delay };
    const again = fresh.filter((j) => !trPrimary(probe, j.pkg) && hot(j));
    const againAbroad = fresh.filter((j) => abroadInfo(probe, j.pkg) && hotAbroad(j));
    if (again.length) batches += await dispatch(env, ctx, again, tick, at, o);
    if (againAbroad.length) batches += await dispatch(env, ctx, againAbroad, tick, at, o, "abroad");
  }
  return { due: jobs.length + abroad.length, batches };
}

/** Cloudflare'in bilgi adresinden bu Worker'ın çıkış yaptığı veri merkezini ve ülkeyi okur. */
async function recordColo(env: Env, opts: RunOptions): Promise<void> {
  try {
    const res = await (opts.fetchFn ?? fetch)("https://www.cloudflare.com/cdn-cgi/trace", { signal: AbortSignal.timeout(5000) });
    const text = res.ok ? await res.text() : "";
    const colo = /^colo=([A-Z]{3})$/m.exec(text)?.[1];
    const loc = /^loc=([A-Z]{2})$/m.exec(text)?.[1];
    if (!colo) return;
    const st = [metaSet(env, "cf_colo", colo)];
    if (loc) st.push(metaSet(env, "cf_loc", loc));
    await env.DB.batch(st);
  } catch { /* bilgi amaçlı, yok say */ }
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
