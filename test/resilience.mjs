import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { CHUNK_SIZE, createCluster, mongoose, sha256, sleep, waitFor } from "./helpers.mjs";

const cluster = createCluster("resilience", [4211], 5210);
const [COORD_URL] = cluster.coordUrls;

async function testDrainingAndFrozenDownload() {
  await cluster.resetNodes(3);
  const payload = randomBytes(CHUNK_SIZE * 2);
  const expectedHash = sha256(payload);

  const upRes = await cluster.api(
    COORD_URL,
    "POST",
    "/files?filename=drain.bin&mime=application/octet-stream&workspaceId=demo&replicationFactor=3",
    payload,
    { "content-type": "application/octet-stream" },
  );
  assert.equal(upRes.status, 201);
  const { file } = await upRes.json();

  await cluster.api(COORD_URL, "PATCH", "/admin/nodes/node-3", JSON.stringify({ status: "draining" }), {
    "content-type": "application/json",
  });
  await mongoose.connection
    .collection("storagenodes")
    .updateMany({ nodeId: { $in: ["node-1", "node-2"] } }, { $set: { status: "down" } });

  await cluster.verifyDownload(COORD_URL, file._id, expectedHash);

  await mongoose.connection
    .collection("storagenodes")
    .updateOne({ nodeId: "node-1" }, { $set: { status: "healthy" } });
  cluster.signalProc("node-1", "SIGSTOP");
  try {
    await cluster.verifyDownload(COORD_URL, file._id, expectedHash);
  } finally {
    cluster.signalProc("node-1", "SIGCONT");
  }
  console.log("PASS [1/4] Download from draining node & frozen-replica fallback -> 200, SHA-256 match");
}

async function testNodeJoinAndNoHeartbeatSpam() {
  await cluster.resetNodes(3);
  cluster.signalProc("node-3", "SIGKILL");
  await mongoose.connection.collection("storagenodes").deleteOne({ nodeId: "node-3" });

  const payload = randomBytes(CHUNK_SIZE * 12);
  const expectedHash = sha256(payload);
  const upRes = await cluster.api(
    COORD_URL,
    "POST",
    "/files?filename=join.bin&mime=application/octet-stream&workspaceId=demo&replicationFactor=3",
    payload,
    { "content-type": "application/octet-stream" },
  );
  assert.equal(upRes.status, 201);
  const { file } = await upRes.json();
  assert.ok(file.chunks.every((c) => c.nodeIds.length === 2));

  cluster.spawnNode("node-4", cluster.nodeBasePort + 4, COORD_URL);
  await cluster.waitForHealthyNodes(COORD_URL, ["node-1", "node-2", "node-4"]);

  await waitFor(async () => {
    const loc = await (await cluster.api(COORD_URL, "GET", `/files/${file._id}/locations`)).json();
    return loc.file.chunks.every(
      (c) => c.nodeIds.length === 3 && new Set(c.nodeIds).size === 3 && c.nodeIds.includes("node-4"),
    );
  }, "new node-4 backfilled all 12 chunks");

  const before = Number((await cluster.redis.get("bull:repair:id")) ?? "0");
  await sleep(1600);
  const after = Number((await cluster.redis.get("bull:repair:id")) ?? "0");
  assert.equal(after, before, `routine heartbeats enqueued repair jobs (${before} -> ${after})`);

  await cluster.verifyDownload(COORD_URL, file._id, expectedHash);
  console.log("PASS [2/4] New node join auto-healed degraded file & routine heartbeats enqueued 0 extra repair jobs");
}

async function testCorruptSourceSkippedDuringRepair() {
  await cluster.resetNodes(3);
  const payload = randomBytes(CHUNK_SIZE * 4);
  const upRes = await cluster.api(
    COORD_URL,
    "POST",
    "/files?filename=corrupt.bin&mime=application/octet-stream&workspaceId=demo&replicationFactor=3",
    payload,
    { "content-type": "application/octet-stream" },
  );
  assert.equal(upRes.status, 201);
  const { file } = await upRes.json();
  const c0 = file.chunks[0];

  const corruptPath = path.join(cluster.dataRoot, "node-1", "chunks", c0.sha256.slice(0, 2), c0.sha256);
  await writeFile(corruptPath, randomBytes(c0.size));

  cluster.signalProc("node-3", "SIGKILL");
  await mongoose.connection
    .collection("storagenodes")
    .updateOne({ nodeId: "node-3" }, { $set: { status: "down" } });

  cluster.spawnNode("node-4", cluster.nodeBasePort + 4, COORD_URL);
  await cluster.waitForHealthyNodes(COORD_URL, ["node-1", "node-2", "node-4"]);

  await waitFor(async () => {
    const loc = await (await cluster.api(COORD_URL, "GET", `/files/${file._id}/locations`)).json();
    const first = loc.file.chunks[0];
    return first.nodeIds.includes("node-4") && new Set(first.nodeIds).size === first.nodeIds.length;
  }, "repaired chunk 0 onto node-4");

  const checkRes = await fetch(`http://localhost:${cluster.nodeBasePort + 4}/internal/chunks/${c0.sha256}`);
  assert.equal(checkRes.status, 200);
  assert.equal(sha256(Buffer.from(await checkRes.arrayBuffer())), c0.sha256);
  console.log("PASS [3/4] Repair verified SHA-256, skipped corrupt node-1, healed clean bytes to node-4 (no duplicate nodeIds)");
}

async function testLegacyMultiUploadNoIndexCollision() {
  await cluster.resetNodes(3);
  for (let n = 1; n <= 2; n++) {
    const buf = randomBytes(CHUNK_SIZE * 2);
    const res = await cluster.api(
      COORD_URL,
      "POST",
      `/files?filename=legacy-${n}.bin&mime=application/octet-stream&workspaceId=demo&replicationFactor=3`,
      buf,
      { "content-type": "application/octet-stream" },
    );
    assert.equal(res.status, 201);
    const { file } = await res.json();
    await cluster.verifyDownload(COORD_URL, file._id, sha256(buf));
  }
  console.log("PASS [4/4] Multiple legacy POST /files uploads in same workspace succeed with no idempotencyKey index collision");
}

try {
  await cluster.startCore();
  await testDrainingAndFrozenDownload();
  await testNodeJoinAndNoHeartbeatSpam();
  await testCorruptSourceSkippedDuringRepair();
  await testLegacyMultiUploadNoIndexCollision();
  console.log("\nALL 4 RESILIENCE TESTS PASSED");
} finally {
  await cluster.cleanup();
}
