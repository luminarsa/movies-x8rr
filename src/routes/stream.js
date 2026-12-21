import { Router } from "express";
import { tmdb } from "../tmdb.js";
import { PROVIDERS, scrapeAll } from "../providers.js";
import { listPstream, pstreamTasks } from "../pstream.js";
import { withResolverProxyUrls } from "../proxy-url.js";

const router = Router();

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

router.get("/sources", (_req, res) => {
  res.json({
    custom: PROVIDERS.map(({ id, name }) => ({ id, name })),
    ...listPstream(),
  });
});

router.get("/search/:type", async (req, res) => {
  const { type } = req.params;
  const { query, page } = req.query;
  if (!query) return res.status(400).json({ error: "query required" });

  if (type === "multi") {
    res.json(await tmdb("/search/multi", { query, page }));
  } else {
    res.json(await tmdb(`/search/${type}`, { query, page }));
  }
});

router.get("/trending/:type/:window", async (req, res) => {
  const { type, window } = req.params;
  res.json(await tmdb(`/trending/${type}/${window}`, { page: req.query.page }));
});

router.get("/movie/:id", async (req, res) => {
  res.json(
    await tmdb(`/movie/${req.params.id}`, {
      append_to_response: "external_ids",
    }),
  );
});

router.get("/tv/:id", async (req, res) => {
  res.json(
    await tmdb(`/tv/${req.params.id}`, {
      append_to_response: "external_ids",
    }),
  );
});

router.get("/tv/:id/season/:season", async (req, res) => {
  res.json(await tmdb(`/tv/${req.params.id}/season/${req.params.season}`));
});

// short-lived cache: repeat plays are instant and we hit rate-limited sites less
const CACHE_TTL = 20 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map();
const inflight = new Map();

async function scrape(type, tmdbId, season, episode) {
  const key = [type, tmdbId, season, episode].join(":");
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL) {
    // Refresh insertion order so frequently played titles stay in the bounded cache.
    cache.delete(key);
    cache.set(key, hit);
    console.log("[stream-cache] hit", key);
    return hit.streams;
  }
  if (inflight.has(key)) {
    console.log("[stream-cache] coalesced", key);
    return inflight.get(key);
  }

  const run = (async () => {
    const store = (streams) => {
      if (!streams.length) return;
      cache.delete(key);
      cache.set(key, { at: Date.now(), streams });
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    };
    const tasks = [...PROVIDERS, ...pstreamTasks(type)];
    const streams = await scrapeAll(type, tmdbId, season, episode, tasks, store);
    store(streams);
    return streams;
  })();

  inflight.set(key, run);
  try {
    return await run;
  } finally {
    if (inflight.get(key) === run) inflight.delete(key);
  }
}

router.get("/stream/movie/:tmdbId", async (req, res) => {
  try {
    res.json({ streams: withResolverProxyUrls(await scrape("movie", req.params.tmdbId), req) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/stream/tv/:tmdbId/:season/:episode", async (req, res) => {
  const { tmdbId, season, episode } = req.params;
  try {
    res.json({ streams: withResolverProxyUrls(await scrape("tv", tmdbId, season, episode), req) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Media proxying is disabled. X8RR only returns upstream provider URLs.
router.options("/proxy", (_req, res) => {
  res.set({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Range, Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
  }).status(204).end();
});

router.get("/proxy", (_req, res) => {
  res.status(410).json({
    error: "X8RR no longer provides a media proxy. Use the direct URL and any proxy URL returned by the upstream source.",
  });
});

export default router;
