/* One-off: fix StrictMode disconnect race in meeting-room.tsx. */
import fs from "fs";

let s = fs.readFileSync("src/components/app/meetings/meeting-room.tsx", "utf8");
if (s.includes("wasConnectedRef")) {
  console.log("already patched");
  process.exit(0);
}
s = s.replace(
  "const roomRef = useRef<Room | null>(null);",
  "const roomRef = useRef<Room | null>(null);\n  const wasConnectedRef = useRef(false);",
);
s = s.replace(
  `    room.on(RoomEvent.Disconnected, () => {
      setConnected(false);
      onEnded();
    });`,
  `    room.on(RoomEvent.Disconnected, () => {
      setConnected(false);
      // StrictMode double-mounts effects in dev: the first cleanup disconnects
      // before the second mount connects. Only a REAL post-connect drop ends
      // the meeting surface.
      if (wasConnectedRef.current) onEnded();
    });`,
);
s = s.replace(
  `      .then(() => {
        setConnected(true);`,
  `      .then(() => {
        wasConnectedRef.current = true;
        setConnected(true);`,
);
fs.writeFileSync("src/components/app/meetings/meeting-room.tsx", s, "utf8");
console.log("patched:", s.includes("wasConnectedRef") ? "ok" : "FAILED");
