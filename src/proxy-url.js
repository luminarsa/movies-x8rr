const BLOCKED_HEADERS = new Set(["host", "content-length", "connection", "range"]);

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
export function withResolverProxyUrls(streams, req) {
  const base = publicBaseUrl(req);
  if (!base) return streams;
  return (Array.isArray(streams) ? streams : []).map((stream) => {
    if (!stream || typeof stream !== "object" || typeof stream.url !== "string") return stream;
    const directUrl = stream.url.trim();
    if (!/^https?:\/\//i.test(directUrl)) return stream;
    const headers = stream.headers && typeof stream.headers === "object" && !Array.isArray(stream.headers)
      ? Object.fromEntries(Object.entries(stream.headers).filter(([key, value]) =>
          !BLOCKED_HEADERS.has(key.toLowerCase()) && (typeof value === "string" || value === null)))
      : {};
    const existingProxy = stream.resolver_proxy_url || stream.proxy_url || stream.proxyUrl;
    if (stream.skipProxy === true || stream.skip_proxy === true) return stream;
    const proxyUrl = typeof existingProxy === "string" && existingProxy.trim()
      ? existingProxy.trim()
      : (() => {
          const params = new URLSearchParams({ url: directUrl });
          if (Object.keys(headers).length) params.set("headers", JSON.stringify(headers));
          return `${base}/api/proxy?${params.toString()}`;
        })();
    const requiresProxy = Boolean(
      stream.requires_proxy || stream.proxy_required || Object.keys(headers).length
    );
    return {
      ...stream,
      proxy_url: proxyUrl,
      resolver_proxy_url: proxyUrl,
      requires_proxy: requiresProxy,
      proxy_required: requiresProxy,
    };
  });
}
