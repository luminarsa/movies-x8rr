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

test("does not create an X8RR proxy when a source returns a direct URL and headers", () => {
  delete process.env.PUBLIC_BASE_URL;
  const direct = "https://cdn.example/master.m3u8";
  const [stream] = withResolverProxyUrls([{
    url: direct,
    headers: { Referer: "https://embed.example/" },
  }], request());

  expect(stream.url).toBe(direct);
  expect(stream.proxy_url).toBeUndefined();
  expect(stream.resolver_proxy_url).toBeUndefined();
  expect(stream.requires_proxy).toBeUndefined();
});

test("preserves direct playback and source flags without adding proxy metadata", () => {
  delete process.env.PUBLIC_BASE_URL;
  const [stream, skipped] = withResolverProxyUrls([
    { url: "https://cdn.example/movie.mp4", headers: {} },
    { url: "https://cdn.example/direct.mp4", skipProxy: true },
  ], request());

  expect(stream.url).toBe("https://cdn.example/movie.mp4");
  expect(stream.proxy_url).toBeUndefined();
  expect(skipped.proxy_url).toBeUndefined();
  expect(skipped.skipProxy).toBe(true);
});

test("preserves an existing resolver proxy URL", () => {
  const existing = "https://proxy.example/stream?id=1";
  const [stream] = withResolverProxyUrls([{
    url: "https://cdn.example/video.m3u8",
    proxy_url: existing,
  }], request());
  expect(stream.proxy_url).toBe(existing);
});


test("uses request_headers for metadata while inferring the real container without proxying", () => {
  delete process.env.PUBLIC_BASE_URL;
  const [stream] = withResolverProxyUrls([{
    url: "https://cdn.example/episode.m4v?token=abc",
    type: "file",
    request_headers: { Referer: "https://embed.example/" },
  }], request());
  expect(stream.type).toBe("m4v");
  expect(stream.url).toBe("https://cdn.example/episode.m4v?token=abc");
  expect(stream.proxy_url).toBeUndefined();
  expect(stream.request_headers.Referer).toBe("https://embed.example/");
});

test("does not guess a container for opaque stream URLs", () => {
  expect(inferMediaType("https://host.example/stream/s/opaque", "file")).toBeUndefined();
  expect(inferMediaType("https://host.example/movie.webm", "mp4")).toBe("webm");
  expect(inferMediaType("https://host.example/movie.mkv", "mp4")).toBe("mkv");
});

test("preserves a provider-owned proxy URL exactly as the source returned it", () => {
  delete process.env.PUBLIC_BASE_URL;
  const providerUrl = "https://www.chillflix.pw/api/cinepro/proxy?px=abc";
  const [stream] = withResolverProxyUrls([{
    url: providerUrl,
    request_headers: { Referer: "https://www.chillflix.pw/" },
  }], request());

  expect(isProviderProxyUrl(providerUrl)).toBe(true);
  expect(stream.url).toBe(providerUrl);
  expect(stream.proxy_url).toBeUndefined();
  expect(stream.resolver_proxy_url).toBeUndefined();
  expect(stream.requires_proxy).toBeUndefined();
});

test("preserves a provider proxy URL alongside the direct media URL", () => {
  const providerUrl = "https://provider.example/api/proxy?id=123";
  const directUrl = "https://cdn.example/video.m3u8";
  const [stream] = withResolverProxyUrls([{
    url: directUrl,
    proxy_url: providerUrl,
  }], request());

  expect(stream.url).toBe(directUrl);
  expect(stream.proxy_url).toBe(providerUrl);
  expect(stream.original_url).toBeUndefined();
});
