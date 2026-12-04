import { Hono } from "hono";
import { PartName } from "../shared/baml.js";
import { bamlWorker } from "../shared/baml-worker.js";

export interface WorkerEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
  ASSETS?: Fetcher;
}

const app = new Hono<{ Bindings: WorkerEnv }>();

app.get("/api/health", async (c) => {
  const pulse = await bamlWorker.aggregateHomePulse("health", "Health Check", [
    { part: PartName.Soprano, count: 1 },
    { part: PartName.Alto, count: 1 },
    { part: PartName.Tenor, count: 1 },
    { part: PartName.Bass, count: 1 },
  ]);
  const cents = bamlWorker.octaveEquivalentCentsDeltaSync(880, 69);
  return c.json({
    ok: true,
    baml_workerd: true,
    cents,
    pulse_text: pulse.display_text,
  });
});

export default app;
