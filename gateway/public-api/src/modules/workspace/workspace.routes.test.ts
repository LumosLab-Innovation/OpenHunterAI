import type { Server } from "node:http";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  organization: { upsert: vi.fn() },
  user: { upsert: vi.fn(), findUnique: vi.fn() },
  userSession: { findUnique: vi.fn() },
}));

vi.mock("@x-hunter/db", () => ({ getPrisma: () => db }));

import { LOCAL_ORG_ID, localWorkspaceBoundary } from "./local-workspace.js";
import { workspaceRoutes } from "./workspace.routes.js";

let server: Server | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
});

async function fetchStatus() {
  db.organization.upsert.mockResolvedValue({ id: LOCAL_ORG_ID });
  db.user.upsert.mockResolvedValue({
    id: "openhunter_local_operator",
    email: "operator@openhunter.invalid",
    role: "owner",
    organizationId: LOCAL_ORG_ID,
  });
  db.user.findUnique.mockResolvedValue({
    id: "openhunter_local_operator",
    displayName: "Local",
    organization: { name: "Local Workspace" },
  });

  const app = express();
  app.use(localWorkspaceBoundary);
  app.use("/v1/workspace", workspaceRoutes);
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const address = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${address.port}/v1/workspace/status`);
  return {
    status: res.status,
    body: (await res.json()) as {
      models: Array<{ role: string; provider: string; model: string; configured: boolean }>;
    },
  };
}

describe("workspaceRoutes /status", () => {
  it("reports nodecode routes as configured when NODECODE_API_KEY and model are set", async () => {
    vi.stubEnv("OPENHUNTER_MODE", "local");
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("LLM_LOW_REASONING_PROVIDER", "nodecode");
    vi.stubEnv("LLM_LOW_REASONING_MODEL", "nodecode-cyber-v1");
    vi.stubEnv("LLM_HIGH_REASONING_PROVIDER", "nodecode");
    vi.stubEnv("LLM_HIGH_REASONING_MODEL", "nodecode-cyber-v1");
    vi.stubEnv("NODECODE_API_KEY", "sk-nc-test-000000000000000000000000");

    const { status, body } = await fetchStatus();
    expect(status).toBe(200);
    expect(body.models).toEqual([
      { role: "low", provider: "nodecode", model: "nodecode-cyber-v1", configured: true },
      { role: "high", provider: "nodecode", model: "nodecode-cyber-v1", configured: true },
    ]);
  });

  it("reports nodecode routes as unconfigured when NODECODE_API_KEY is missing", async () => {
    vi.stubEnv("OPENHUNTER_MODE", "local");
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("LLM_LOW_REASONING_PROVIDER", "nodecode");
    vi.stubEnv("LLM_LOW_REASONING_MODEL", "nodecode-cyber-v1");
    vi.stubEnv("LLM_HIGH_REASONING_PROVIDER", "nodecode");
    vi.stubEnv("LLM_HIGH_REASONING_MODEL", "nodecode-cyber-v1");
    vi.stubEnv("NODECODE_API_KEY", "");

    const { status, body } = await fetchStatus();
    expect(status).toBe(200);
    expect(body.models).toEqual([
      { role: "low", provider: "nodecode", model: "nodecode-cyber-v1", configured: false },
      { role: "high", provider: "nodecode", model: "nodecode-cyber-v1", configured: false },
    ]);
  });
});
