import { HttpError, type WorkerEnv } from "./contracts.js";

async function sha256Bytes(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [digestA, digestB] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  let diff = 0;
  for (let i = 0; i < digestA.length; i++) {
    diff |= (digestA[i] ?? 0) ^ (digestB[i] ?? 0);
  }
  return diff === 0;
}

export async function requireAdminToken(request: Request, env: WorkerEnv): Promise<void> {
  const expected = env.ADMIN_PUBLISH_TOKEN?.trim();
  if (!expected) {
    throw new HttpError(503, "ADMIN_PUBLISH_TOKEN is not configured");
  }
  const authHeader = request.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    throw new HttpError(401, "Missing Bearer authorization token");
  }
  const provided = authHeader.slice("Bearer ".length).trim();
  if (!provided || !(await constantTimeEqual(provided, expected))) {
    throw new HttpError(401, "Invalid publish authorization token");
  }
}
