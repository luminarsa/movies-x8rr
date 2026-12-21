import { afterEach, expect, test } from "bun:test";
import { inferMediaType, isProviderProxyUrl, withResolverProxyUrls } from "../src/proxy-url.js";

const originalBase = process.env.PUBLIC_BASE_URL;

afterEach(() => {
  if (originalBase === undefined) delete process.env.PUBLIC_BASE_URL;
  else process.env.PUBLIC_BASE_URL = originalBase;
});

function request() {
  return {
    protocol: "https",
    get(name) {
      return ({
        host: "movies-x8rr-d4zn.onrender.com",
        "x-forwarded-host": "movies-x8rr-d4zn.onrender.com",
        "x-forwarded-proto": "https",
      })[name];
    },
  };
}

test("adds an absolute resolver-owned proxy URL and marks header-bound streams", () => {
  delete process.env.PUBLIC_BASE_URL;
  const [stream] = withResolverProxyUrls([{
    url: "https://cdn.example/master.m3u8",
    headers: { Referer: "https://embed.example/" },
  }], request());

  expect(stream.proxy_url).toContain("https://movies-x8rr-d4zn.onrender.com/api/proxy?");
  expect(stream.resolver_proxy_url).toBe(stream.proxy_url);
  expect(stream.requires_proxy).toBe(true);
  const parsed = new URL(stream.proxy_url);
  expect(parsed.searchParams.get("url")).toBe("https://cdn.example/master.m3u8");
  expect(JSON.parse(parsed.searchParams.get("headers"))).toEqual({ Referer: "https://embed.example/" });
});

test("keeps direct playback optional and respects skipProxy", () => {
  delete process.env.PUBLIC_BASE_URL;
  const [stream, skipped] = withResolverProxyUrls([
    { url: "https://cdn.example/movie.mp4", headers: {} },
    { url: "https://cdn.example/direct.mp4", skipProxy: true },
  ], request());

  expect(stream.requires_proxy).toBe(false);
  expect(stream.proxy_url).toContain("/api/proxy?");
  expect(skipped.proxy_url).toBeUndefined();
});

test("preserves an existing resolver proxy URL", () => {
  const existing = "https://proxy.example/stream?id=1";
  const [stream] = withResolverProxyUrls([{
    url: "https://cdn.example/video.m3u8",
    proxy_url: existing,
  }], request());
  expect(stream.proxy_url).toBe(existing);
});


test("uses request_headers and infers the real container from the URL", () => {
  delete process.env.PUBLIC_BASE_URL;
  const [stream] = withResolverProxyUrls([{
    url: "https://cdn.example/episode.m4v?token=abc",
    type: "file",
    request_headers: { Referer: "https://embed.example/" },
  }], request());
  expect(stream.type).toBe("m4v");
  expect(stream.requires_proxy).toBe(true);
  expect(JSON.parse(new URL(stream.proxy_url).searchParams.get("headers"))).toEqual({
    Referer: "https://embed.example/",
  });
});

test("does not guess a container for opaque stream URLs", () => {
  expect(inferMediaType("https://host.example/stream/s/opaque", "file")).toBeUndefined();
  expect(inferMediaType("https://host.example/movie.webm", "mp4")).toBe("webm");
  expect(inferMediaType("https://host.example/movie.mkv", "mp4")).toBe("mkv");
});

test("passes provider-owned proxy URLs through without wrapping them in X8RR", () => {
  delete process.env.PUBLIC_BASE_URL;
  const providerUrl = "https://www.chillflix.pw/api/cinepro/proxy?px=abc";
  const [stream] = withResolverProxyUrls([{
    url: providerUrl,
    request_headers: { Referer: "https://www.chillflix.pw/" },
  }], request());

  expect(isProviderProxyUrl(providerUrl)).toBe(true);
  expect(stream.url).toBe(providerUrl);
  expect(stream.proxy_url).toBeNull();
  expect(stream.resolver_proxy_url).toBeNull();
  expect(stream.requires_proxy).toBe(false);
  expect(stream.skipProxy).toBe(true);
});

test("uses an upstream provider proxy field as the playback URL instead of wrapping the CDN URL", () => {
  const providerUrl = "https://provider.example/api/proxy?id=123";
  const [stream] = withResolverProxyUrls([{
    url: "https://cdn.example/video.m3u8",
    proxy_url: providerUrl,
  }], request());

  expect(stream.url).toBe(providerUrl);
  expect(stream.original_url).toBe("https://cdn.example/video.m3u8");
  expect(stream.proxy_url).toBeNull();
  expect(stream.requires_proxy).toBe(false);
});
