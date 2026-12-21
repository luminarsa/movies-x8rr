import { Router } from "express";
import { randomUUID } from "node:crypto";
import { PROVIDERS, scrapeAll } from "../providers.js";
import { pstreamTasks } from "../pstream.js";
import { formatSseEvent, formatSseHeartbeat } from "../sse.js";
import { withResolverProxyUrls } from "../proxy-url.js";

const router = Router();
const CACHE_TTL = 20 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map();

function cacheKey(type, tmdbId, season, episode) {
  return [type, tmdbId, season ?? "", episode ?? ""].join(":");
}

function writeEvent(res, event, payload) {
  if (res.destroyed || res.writableEnded) return false;
  res.write(formatSseEvent(event, payload));
  return true;
}

function sendCachedResults(res, req, requestId, streams, totalResolvers) {
  streams = withResolverProxyUrls(streams, req);
  const groups = new Map();
  for (const stream of streams) {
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

async function streamSources(req, res, type, tmdbId, season, episode) {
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
    sendCachedResults(res, req, requestId, hit.streams, tasks.length);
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
        cache.set(key, { at: Date.now(), streams: allStreams });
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
          streams: withResolverProxyUrls(resolverStreams, req),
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
    await streamSources(req, res, type, tmdbId, season, episode);
  };
}

router.get("/stream/movie/:tmdbId/events", handle("movie"));
router.get("/stream/tv/:tmdbId/:season/:episode/events", handle("tv"));

export default router;
