import { Router } from "express";
import { randomUUID } from "node:crypto";
import { PROVIDERS, scrapeAll } from "../providers.js";
import { pstreamTasks } from "../pstream.js";
import { formatSseEvent, formatSseHeartbeat } from "../sse.js";

const router = Router();
const CACHE_TTL = 20 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map();

const PROXY_PUBLIC_BASE = (
  process.env.PUBLIC_BASE_URL || process.env.MOVIES_X8RR_PUBLIC_URL ||
  "https://movies-x8rr-d4zn.onrender.com"
).replace(/\\/+$/, "");

function withResolverProxy(stream) {
  if (!stream || typeof stream !== "object" || !stream.url || stream.skipProxy) return stream;
  if (stream.proxy_url || stream.proxyUrl) return stream;
  const params = new URLSearchParams({ url: stream.url });
  if (stream.headers && typeof stream.headers === "object" && Object.keys(stream.headers).length) {
    params.set("headers", JSON.stringify(stream.headers));
  }
  return { ...stream, proxy_url: `${PROXY_PUBLIC_BASE}/api/proxy?${params.toString()}` };
}

function cacheKey(type, tmdbId, season, episode) {
  return [type, tmdbId, season ?? "", episode ?? ""].join(":");
}

function writeEvent(res, event, payload) {
  if (res.destroyed || res.writableEnded) return false;
  res.write(formatSseEvent(event, payload));
  return true;
}

function sendCachedResults(res, requestId, streams, totalResolvers) {
  const groups = new Map();
  for (const stream of streams.map(withResolverProxy)) {
    const id = stream.provider || "unknown";
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(stream);
  }
  let sequence = 0;
  for (const [resolverId, result] of groups) {
    sequence += 1;
    writeEvent(res, "resolver_result", {
      requestId,
      resolverId,
      resolverName: result[0]?.providerName || resolverId,
      sequence,
      completedResolvers: sequence,
      totalResolvers,
      streams: result,
      cached: true,
    });
  }
  writeEvent(res, "complete", {
    requestId,
    totalResolvers,
    completedResolvers: totalResolvers,
    successfulResolvers: groups.size,
    totalStreams: streams.length,
    success: streams.length > 0,
    cached: true,
  });
}

async function streamSources(res, type, tmdbId, season, episode) {
  const requestId = randomUUID();
  const key = cacheKey(type, tmdbId, season, episode);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL) {
    cache.delete(key);
    cache.set(key, hit);
    const tasks = [...PROVIDERS, ...pstreamTasks(type)];
    writeEvent(res, "request_started", {
      requestId, type, tmdbId: String(tmdbId), season, episode,
      totalResolvers: tasks.length, cached: true,
    });
    sendCachedResults(res, requestId, hit.streams, tasks.length);
    return;
  }

  const tasks = [...PROVIDERS, ...pstreamTasks(type)];
  const totalResolvers = tasks.length;
  let completedResolvers = 0;
  let successfulResolvers = 0;
  let totalStreams = 0;

  writeEvent(res, "request_started", {
    requestId,
    type,
    tmdbId: String(tmdbId),
    ...(season !== undefined ? { season: Number(season) } : {}),
    ...(episode !== undefined ? { episode: Number(episode) } : {}),
    totalResolvers,
    concurrency: totalResolvers,
  });

  const heartbeat = setInterval(() => {
    if (!res.destroyed && !res.writableEnded) res.write(formatSseHeartbeat());
  }, 15000);

  try {
    const streams = await scrapeAll(
      type,
      tmdbId,
      season,
      episode,
      tasks,
      (allStreams) => {
        cache.delete(key);
        cache.set(key, { at: Date.now(), streams: allStreams.map(withResolverProxy) });
        if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      },
      ({ resolverId, resolverName, streams: resolverStreams }) => {
        completedResolvers += 1;
        if (resolverStreams.length) successfulResolvers += 1;
        totalStreams += resolverStreams.length;
        writeEvent(res, "resolver_result", {
          requestId,
          resolverId,
          resolverName,
          sequence: completedResolvers,
          completedResolvers,
          totalResolvers,
          streams: resolverStreams.map(withResolverProxy),
        });
      },
      true,
    );

    // The final collection is authoritative for cache and completion totals.
    totalStreams = streams.length;
    writeEvent(res, "complete", {
      requestId,
      totalResolvers,
      completedResolvers,
      successfulResolvers,
      totalStreams,
      success: totalStreams > 0,
    });
  } catch (error) {
    writeEvent(res, "stream_error", {
      requestId,
      error: error?.message || "Source collection failed",
    });
  } finally {
    clearInterval(heartbeat);
    if (!res.destroyed && !res.writableEnded) res.end();
  }
}

function handle(type) {
  return async (req, res) => {
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const { tmdbId, season, episode } = req.params;
    await streamSources(res, type, tmdbId, season, episode);
  };
}

router.get("/stream/movie/:tmdbId/events", handle("movie"));
router.get("/stream/tv/:tmdbId/:season/:episode/events", handle("tv"));

export default router;
