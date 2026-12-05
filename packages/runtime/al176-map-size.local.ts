// AL-176: the size of the /map payload on a scratch copy of the home store. It prints sizes and counts only.
// The copy has no secrets.env and no copy.json. The script deletes the copy at the end.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MEASURE_KEYS, openMeasuredRuntime } from "./src/measured-start.ts";

// Fake keys of each channel of the home config. The measured start sends nothing, thus no real key has use here.
const KEYS = { ...MEASURE_KEYS, TWILIO_ACCOUNT_SID: `AC${"0".repeat(32)}`, TWILIO_API_KEY_SID: `SK${"1".repeat(32)}`, TWILIO_API_KEY_SECRET: "s".repeat(32), TWILIO_FROM: "+99900000001", WEBHOOK_SECRET: `whsec_${Buffer.alloc(32, 7).toString("base64")}`, OUTAGE_TOKEN: "o".repeat(40) };

const dir = process.argv[2];
if (dir === undefined) throw new Error("Give a scratch folder.");
const home = join(homedir(), ".alerts");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
try {
  for (const name of ["runtime.sqlite", "snapshot.sqlite", "shapes.sqlite", "readings.sqlite", "quotas.sqlite"]) {
    if (!existsSync(join(home, name))) continue;
    const db = new DatabaseSync(join(home, name), { readOnly: true });
    db.exec(`VACUUM INTO '${join(dir, name).replaceAll("'", "''")}'`);
    db.close();
  }
  for (const name of ["config.json", "transit-catalog.json"]) if (existsSync(join(home, name))) cpSync(join(home, name), join(dir, name));
  if (existsSync(join(home, "parts"))) cpSync(join(home, "parts"), join(dir, "parts"), { recursive: true });
  console.log("copy done");
  // AL-147: the calls events of the copy, as counts for each channel and outcome. No body text leaves the script.
  {
    const db = new DatabaseSync(join(dir, "runtime.sqlite"), { readOnly: true });
    const rows = db.prepare("SELECT body FROM events WHERE type = 'calls'").all() as { body: string }[];
    db.close();
    const counts: Record<string, number> = {};
    let first = Infinity;
    let last = -Infinity;
    for (const row of rows) {
      const event = JSON.parse(row.body) as { calls?: { channel: string; call: string; kind?: string; time: number }[] };
      for (const call of event.calls ?? []) {
        const key = `${call.channel} ${call.call} ${call.kind ?? "ok"}`;
        counts[key] = (counts[key] ?? 0) + 1;
        first = Math.min(first, call.time);
        last = Math.max(last, call.time);
      }
    }
    console.log(JSON.stringify({ callsEvents: rows.length, first: Number.isFinite(first) ? new Date(first).toISOString() : null, last: Number.isFinite(last) ? new Date(last).toISOString() : null, counts }));
  }

  const measured = await openMeasuredRuntime(dir, { keys: KEYS, report: (line) => console.log(`report: ${line.slice(0, 160)}`) });
  try {
    const sizes: Record<string, number> = {};
    for (let round = 1; round <= 2; round += 1) {
      const start = performance.now();
      const payload = measured.instance.map();
      const ms = performance.now() - start;
      const text = JSON.stringify(payload);
      const record = payload as unknown as Record<string, unknown>;
      for (const key of Object.keys(record)) sizes[key] = JSON.stringify(record[key] ?? null).length;
      const incidents = Array.isArray(record["incidents"]) ? record["incidents"].length : -1;
      const basemap = Array.isArray(record["basemap"]) ? record["basemap"].length : -1;
      console.log(JSON.stringify({ round, ms: Math.round(ms), totalMB: Number((text.length / 1e6).toFixed(2)), incidents, regions: basemap, keyMB: Object.fromEntries(Object.entries(sizes).map(([key, value]) => [key, Number((value / 1e6).toFixed(2))])) }));
    }
    const memory = process.memoryUsage();
    console.log(JSON.stringify({ rssMB: Math.round(memory.rss / 1e6), heapMB: Math.round(memory.heapUsed / 1e6) }));
  } finally {
    await measured.close();
  }
} catch (error) {
  console.log(`failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`.slice(0, 2000));
  process.exitCode = 1;
} finally {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    console.log("copy deleted");
  } catch (error) {
    console.log(`copy NOT deleted, delete it by hand: ${String(error).slice(0, 300)}`);
    process.exitCode = 1;
  }
}
