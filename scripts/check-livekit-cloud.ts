/* Diagnostic: verify LiveKit Cloud credentials by calling the room service. */
import { readFileSync } from "node:fs";
import { RoomServiceClient } from "livekit-server-sdk";

function loadEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    out[m[1]] = m[2].trim().replace(/^"(.*)"$/, "$1");
  }
  return out;
}

async function main() {
  const env = loadEnv();
  const url = env.LIVEKIT_URL;
  const key = env.LIVEKIT_API_KEY;
  const secret = env.LIVEKIT_API_SECRET;
  if (!url || !key || !secret) throw new Error("LiveKit env vars missing");

  const host = url.replace(/^wss:\/\//, "https://").replace(/^ws:\/\//, "http://");
  const client = new RoomServiceClient(host, key, secret);
  const rooms = await client.listRooms();
  console.log(`LiveKit Cloud OK — ${host} reachable, ${rooms.length} active room(s).`);
  for (const r of rooms) console.log(`- ${r.name} (${r.numParticipants} participants)`);
}

main().catch((err) => {
  console.error("LiveKit Cloud check failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
