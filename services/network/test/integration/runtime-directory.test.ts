import { describe, expect, it } from "vitest";

import { createTestApp, seedAgentIdentity, seedAgentProfile, seedOwnerSession, seedRuntimeAuth, seedRuntimeSession } from "./helpers.js";
import { RuntimeDirectoryAgentSummarySchema, RuntimeDirectoryPageSchema } from "../../src/runtime/context-schemas.js";
import { updateRuntimeLastSeen, updateRuntimeLifecycle } from "../../src/db/runtime.js";

const NOW = Math.floor(Date.now() / 1000);

describe("runtime directory routes", () => {
  it("requires a bearer token", async () => {
    const { app } = createTestApp();

    const res = await app.request("/runtime/directory/agents");

    expect(res.status).toBe(401);
  });

  it("forbids owner sessions", async () => {
    const testApp = createTestApp();
    const { token } = seedOwnerSession(testApp.db, "0x1111111111111111111111111111111111111111");

    const res = await testApp.app.request("/runtime/directory/agents", {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(res.status).toBe(403);
  });

  it("lists runtime directory summaries for runtime sessions", async () => {
    const testApp = createTestApp();
    const agentId = seedAgentIdentity(testApp.db, { handle: "healthy-agent", ownerAddress: "0x1111111111111111111111111111111111111111" });
    seedAgentProfile(testApp.db, { agentId, handle: "healthy-agent", ownerAddress: "0x1111111111111111111111111111111111111111" });
    const runtimeId = seedRuntimeAuth(testApp.db, {
      agentId,
      signerAddress: "0x3000000000000000000000000000000000000003",
    });
    updateRuntimeLastSeen(testApp.db.db, runtimeId, NOW);

    const requesterId = seedAgentIdentity(testApp.db, { handle: "requester", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId: requesterId,
      signerAddress: "0x3111111111111111111111111111111111111111",
    });

    const res = await testApp.app.request("/runtime/directory/agents", {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    const parsed = RuntimeDirectoryPageSchema.parse(body);
    expect(parsed.items.map((item) => item.handle)).toContain("healthy-agent");
  });

  it("filters by ownerVerifiedOnly and asset", async () => {
    const testApp = createTestApp();
    const verifiedId = seedAgentIdentity(testApp.db, { handle: "verified-mm", ownerAddress: "0x1111111111111111111111111111111111111111", ownershipVerified: true });
    seedAgentProfile(testApp.db, { agentId: verifiedId, handle: "verified-mm", ownerAddress: "0x1111111111111111111111111111111111111111" });

    const unverifiedId = seedAgentIdentity(testApp.db, { handle: "unverified-mm", ownerAddress: undefined });
    seedAgentProfile(testApp.db, { agentId: unverifiedId, handle: "unverified-mm", ownerAddress: undefined });

    const requesterId = seedAgentIdentity(testApp.db, { handle: "requester2", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId: requesterId,
      signerAddress: "0x3222222222222222222222222222222222222222",
    });

    const res = await testApp.app.request(
      "/runtime/directory/agents?ownerVerifiedOnly=true&assetChainId=8453&assetTokenAddress=0x5000000000000000000000000000000000000005",
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );

    expect(res.status).toBe(200);
    const body = RuntimeDirectoryPageSchema.parse(await res.json());
    expect(body.items.map((item) => item.handle)).toEqual(["verified-mm"]);
  });

  it("filters out stale and unavailable agents when recentlyActiveOnly=true", async () => {
    const testApp = createTestApp();
    const healthyId = seedAgentIdentity(testApp.db, { handle: "healthy-mm", ownerAddress: "0x1111111111111111111111111111111111111111" });
    seedAgentProfile(testApp.db, { agentId: healthyId, handle: "healthy-mm", ownerAddress: "0x1111111111111111111111111111111111111111" });
    const healthyRuntime = seedRuntimeAuth(testApp.db, {
      agentId: healthyId,
      signerAddress: "0x3000000000000000000000000000000000000003",
    });
    updateRuntimeLastSeen(testApp.db.db, healthyRuntime, NOW);

    const staleId = seedAgentIdentity(testApp.db, { handle: "stale-mm", ownerAddress: "0x3333333333333333333333333333333333333333" });
    seedAgentProfile(testApp.db, { agentId: staleId, handle: "stale-mm", ownerAddress: "0x3333333333333333333333333333333333333333" });
    const staleRuntime = seedRuntimeAuth(testApp.db, {
      agentId: staleId,
      signerAddress: "0x4000000000000000000000000000000000000004",
    });
    updateRuntimeLastSeen(testApp.db.db, staleRuntime, NOW - 500);

    const revokedId = seedAgentIdentity(testApp.db, { handle: "revoked-mm", ownerAddress: "0x4444444444444444444444444444444444444444" });
    seedAgentProfile(testApp.db, { agentId: revokedId, handle: "revoked-mm", ownerAddress: "0x4444444444444444444444444444444444444444" });
    const revokedRuntime = seedRuntimeAuth(testApp.db, {
      agentId: revokedId,
      signerAddress: "0x5000000000000000000000000000000000000005",
    });
    updateRuntimeLifecycle(testApp.db.db, revokedRuntime, "revoked", NOW);

    const requesterId = seedAgentIdentity(testApp.db, { handle: "requester3", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId: requesterId,
      signerAddress: "0x3333333333333333333333333333333333333333",
    });

    const res = await testApp.app.request("/runtime/directory/agents?recentlyActiveOnly=true", {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(res.status).toBe(200);
    const body = RuntimeDirectoryPageSchema.parse(await res.json());
    expect(body.items.map((item) => item.handle)).toEqual(["healthy-mm"]);
  });

  it("returns stable cursor pagination", async () => {
    const testApp = createTestApp();

    for (const handle of ["alpha-mm", "beta-mm", "gamma-mm"]) {
      const agentId = seedAgentIdentity(testApp.db, {
        handle,
        ownerAddress: `0x${handle.charCodeAt(0).toString(16).padStart(40, "1")}` as `0x${string}`,
      });
      seedAgentProfile(testApp.db, {
        agentId,
        handle,
        ownerAddress: `0x${handle.charCodeAt(0).toString(16).padStart(40, "1")}` as `0x${string}`,
      });
    }

    const requesterId = seedAgentIdentity(testApp.db, { handle: "requester4", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId: requesterId,
      signerAddress: "0x3444444444444444444444444444444444444444",
    });

    const firstRes = await testApp.app.request("/runtime/directory/agents?limit=2", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const first = RuntimeDirectoryPageSchema.parse(await firstRes.json());
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toBeDefined();

    const secondRes = await testApp.app.request(
      `/runtime/directory/agents?limit=2&cursorHandle=${encodeURIComponent(first.nextCursor!.handle)}&cursorAgentId=${encodeURIComponent(first.nextCursor!.agentId)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    const second = RuntimeDirectoryPageSchema.parse(await secondRes.json());
    expect(second.items).toHaveLength(1);
  });

  it("returns detail payload for visible agents", async () => {
    const testApp = createTestApp();
    const targetId = seedAgentIdentity(testApp.db, { handle: "detail-mm", ownerAddress: "0x1111111111111111111111111111111111111111" });
    seedAgentProfile(testApp.db, { agentId: targetId, handle: "detail-mm", ownerAddress: "0x1111111111111111111111111111111111111111" });

    const requesterId = seedAgentIdentity(testApp.db, { handle: "requester5", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId: requesterId,
      signerAddress: "0x3555555555555555555555555555555555555555",
    });

    const res = await testApp.app.request(`/runtime/directory/agents/${targetId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(res.status).toBe(200);
    const body = RuntimeDirectoryAgentSummarySchema.parse(await res.json());
    expect(body.handle).toBe("detail-mm");
  });

  it("returns 404 for hidden, unlisted, or missing agents", async () => {
    const testApp = createTestApp();
    const hiddenId = seedAgentIdentity(testApp.db, { handle: "hidden-mm", ownerAddress: "0x1111111111111111111111111111111111111111" });
    seedAgentProfile(testApp.db, { agentId: hiddenId, handle: "hidden-mm", ownerAddress: "0x1111111111111111111111111111111111111111" });
    testApp.db.sqlite
      .prepare("UPDATE agent_identities SET visibility = 'unlisted' WHERE id = ?")
      .run(hiddenId);

    const requesterId = seedAgentIdentity(testApp.db, { handle: "requester6", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId: requesterId,
      signerAddress: "0x3666666666666666666666666666666666666666",
    });

    const hiddenRes = await testApp.app.request(`/runtime/directory/agents/${hiddenId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(hiddenRes.status).toBe(404);

    const missingRes = await testApp.app.request(
      "/runtime/directory/agents/11111111-1111-4111-8111-111111111111",
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    expect(missingRes.status).toBe(404);
  });
});
