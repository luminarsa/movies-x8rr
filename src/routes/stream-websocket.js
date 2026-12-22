import { WebSocketServer, WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import { PROVIDERS, scrapeAll } from "../providers.js";
import { pstreamTasks } from "../pstream.js";
import { withResolverProxyUrls } from "../proxy-url.js";

function positiveInteger(value) {
  if (!/^\d+$/.test(String(value || ""))) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function attachStreamWebSocket(server) {
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    let url;
    try { url = new URL(req.url, `http://${req.headers.host || "localhost"}`); }
    catch { socket.destroy(); return; }
    const movie = url.pathname.match(/^\/api\/ws\/stream\/movie\/(\d+)$/);
    const tv = url.pathname.match(/^\/api\/ws\/stream\/tv\/(\d+)\/(\d+)\/(\d+)$/);
    if (!movie && !tv) { socket.destroy(); return; }

    const match = movie || tv;
    const tmdbId = positiveInteger(match[1]);
    const season = tv ? positiveInteger(match[2]) : null;
    const episode = tv ? positiveInteger(match[3]) : null;
    if (!tmdbId || (tv && (!season || !episode))) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, ws => {
      const type = tv ? "tv" : "movie";
      const requestId = randomUUID();
      let connected = true;
      ws.once("close", () => { connected = false; });
      const send = (event, payload = {}) => {
        if (!connected || ws.readyState !== WebSocket.OPEN) return false;
        ws.send(JSON.stringify({ type: event, requestId, ...payload }));
        return true;
      };
      const tasks = [...PROVIDERS, ...pstreamTasks(type)];
      let discoveredResolvers = 0;
      let completedResolvers = 0;
      let successfulResolvers = 0;
      let totalStreams = 0;
      send("request_started", {
        type, tmdbId: String(tmdbId),
        ...(tv ? { season, episode } : {}),
        totalResolvers: tasks.length, concurrency: tasks.length,
      });
      const heartbeat = setInterval(() => send("heartbeat"), 15000);

      (async () => {
        try {
          await scrapeAll(
            type, String(tmdbId), season, episode, tasks,
            () => {},
            ({ resolverId, resolverName, streams: resolverStreams, timing }) => {
              completedResolvers += 1;
              if (resolverStreams.length) successfulResolvers += 1;
              totalStreams += resolverStreams.length;
              send("resolver_validated", {
                resolverId, resolverName,
                sequence: completedResolvers,
                completedResolvers,
                totalResolvers: tasks.length,
                streams: withResolverProxyUrls(resolverStreams, req),
                timing,
              });
            },
            true,
            ({ resolverId, resolverName, streams: discoveredStreams, timing }) => {
              discoveredResolvers += 1;
              send("resolver_discovered", {
                resolverId, resolverName,
                sequence: discoveredResolvers,
                discoveredResolvers,
                totalResolvers: tasks.length,
                streams: withResolverProxyUrls(discoveredStreams, req),
                timing,
              });
            },
          );
          if (connected) send("complete", {
            totalResolvers: tasks.length,
            discoveredResolvers,
            completedResolvers,
            successfulResolvers,
            totalStreams,
            success: totalStreams > 0,
          });
        } catch (error) {
          send("stream_error", { error: error?.message || "Source collection failed" });
        } finally {
          clearInterval(heartbeat);
          if (connected && ws.readyState === WebSocket.OPEN) ws.close(1000, "complete");
        }
      })();
    });
  });
}
