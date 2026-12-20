import { describe, expect, test } from "bun:test";
import { formatSseEvent, formatSseHeartbeat } from "../src/sse.js";

describe("SSE formatting", () => {
  test("encodes named events with JSON payloads", () => {
    expect(formatSseEvent("resolver_result", { sequence: 2, streams: [] })).toBe(
      'event: resolver_result\ndata: {"sequence":2,"streams":[]}\n\n',
    );
  });

  test("rejects invalid event names", () => {
    expect(() => formatSseEvent("bad event", {})).toThrow("Invalid SSE event name");
  });

  test("formats heartbeat comments", () => {
    expect(formatSseHeartbeat()).toBe(": heartbeat\n\n");
  });
});
