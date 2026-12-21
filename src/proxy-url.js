const BLOCKED_HEADERS = new Set(["host", "content-length", "connection", "range"]);

export function inferMediaType(url, explicitType) {
  const path = (() => { try { return new URL(url).pathname.toLowerCase(); } catch { return ""; } })();
  const byExtension = [
    [".m3u8", "hls"], [".mpd", "dash"], [".mp4", "mp4"],
    [".m4v", "m4v"], [".webm", "webm"], [".mkv", "mkv"],
  ].find(([extension]) => path.endsWith(extension));
  if (byExtension) return byExtension[1];
  const value = String(explicitType || "").trim().toLowerCase();
  const aliases = { "video/mp4": "mp4", "video/x-m4v": "m4v", "video/webm": "webm",
    "video/x-matroska": "mkv", "application/vnd.apple.mpegurl": "hls",
    "mpegurl": "hls", "m3u8": "hls", "mpd": "dash" };
  return aliases[value] || (["mp4", "m4v", "webm", "mkv", "hls", "dash"].includes(value) ? value : undefined);
}

export function isProviderProxyUrl(value, ownBaseUrl = '') {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const parsed = new URL(value);
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    if (ownBaseUrl) {
      try { if (parsed.origin === new URL(ownBaseUrl).origin) return false; } catch {}
    }
    return parsed.pathname.toLowerCase().split('/').includes('proxy');
  } catch { return false; }
}

function publicBaseUrl(req) {
  const configured = String(process.env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  const forwardedHost = String(req.get("x-forwarded-host") || "").split(",")[0].trim();
  const host = forwardedHost || req.get("host");
  const forwardedProto = String(req.get("x-forwarded-proto") || "").split(",")[0].trim();
  const protocol = forwardedProto || req.protocol || "https";
  return host ? `${protocol}://${host}` : "";
}

/**
 * Attach the X8RR-owned proxy as an alternate candidate. MSA never proxies
 * media itself. Direct playback remains preferred unless source headers or an
 * explicit flag mean the browser cannot make the required upstream request.
 */
export function withResolverProxyUrls(streams) {
  // X8RR is a source discovery adapter, not a media relay.
  // Preserve the provider's exact direct URL and any proxy URL it returned.
  // Never create an X8RR /api/proxy URL from request headers or proxy flags.
  return (Array.isArray(streams) ? streams : []).map((stream) => {
    if (!stream || typeof stream !== "object" || typeof stream.url !== "string") return stream;
    const detectedType = inferMediaType(stream.url.trim(), stream.type);
    return {
      ...stream,
      ...(detectedType ? { type: detectedType } : {}),
    };
  });
}
