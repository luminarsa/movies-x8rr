export function formatSseEvent(event, payload) {
  if (!/^[a-z][a-z0-9_]*$/i.test(event)) {
    throw new TypeError("Invalid SSE event name");
  }
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

export function formatSseHeartbeat() {
  return ": heartbeat\n\n";
}
