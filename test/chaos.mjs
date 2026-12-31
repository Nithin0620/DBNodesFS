import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { CHUNK_SIZE, createCluster, sha256, waitFor } from "./helpers.mjs";

const cluster = createCluster("chaos", [4201, 4202], 5200);
const [COORD_A_URL, COORD_B_URL] = cluster.coordUrls;

async function test1StorageKillWithSpare() {
  await cluster.resetNodes(4);
  const payload = randomBytes(CHUNK_SIZE * 64);
  const expectedHash = sha256(payload);

  const uploadPromise = cluster.api(
    COORD_B_URL,
    "POST",
    "/files?filename=chaos-1.bin&mime=application/octet-stream&workspaceId=demo&replicationFactor=3",
    payload,
    { "content-type": "application/octet-stream" },
  );

  await cluster.waitForChunksOnDisk("node-1", 3);
  cluster.signalProc("node-1", "SIGKILL");

  const res = await uploadPromise;
  assert.equal(res.status, 201, `expected 201, got ${res.status}`);
  const { file } = await res.json();
  assert.equal(file.chunks.length, 64);
  for (const chunk of file.chunks) {
    assert.equal(chunk.nodeIds.length, 3, `chunk ${chunk.index} expected 3 replicas`);
  }
  assert.equal(file.chunks[63].nodeIds.includes("node-1"), false);
  await cluster.verifyDownload(COORD_B_URL, file._id, expectedHash);
  console.log("PASS [1/5] Storage node SIGKILL mid-upload (4 nodes, RF=3, spare) -> 201, 3 live replicas, SHA-256 match");
}

async function test2StorageKillDegradedAndAutoRepair() {
  await cluster.resetNodes(3);
  const payload = randomBytes(CHUNK_SIZE * 64);
  const expectedHash = sha256(payload);

  const uploadPromise = cluster.api(
    COORD_B_URL,
    "POST",
    "/files?filename=chaos-2.bin&mime=application/octet-stream&workspaceId=demo&replicationFactor=3",
    payload,
    { "content-type": "application/octet-stream" },
  );

  await cluster.waitForChunksOnDisk("node-3", 3);
  cluster.signalProc("node-3", "SIGKILL");

  const res = await uploadPromise;
  assert.equal(res.status, 201, `expected 201 degraded write, got ${res.status}`);
  const { file } = await res.json();
  const degradedCount = file.chunks.filter((c) => c.nodeIds.length === 2).length;
  assert.ok(degradedCount > 0, "expected degraded 2/3 chunks");
  await cluster.verifyDownload(COORD_B_URL, file._id, expectedHash);

  cluster.spawnNode("node-3", cluster.nodeBasePort + 3, COORD_B_URL);
  await cluster.waitForHealthyNodes(COORD_B_URL, ["node-1", "node-2", "node-3"]);

  await waitFor(async () => {
    const locRes = await cluster.api(COORD_B_URL, "GET", `/files/${file._id}/locations`);
    if (!locRes.ok) return false;
    const loc = await locRes.json();
    return loc.file.chunks.every((c) => c.nodeIds.length === 3 && new Set(c.nodeIds).size === 3);
  }, "all chunks healed to 3 replicas");

  assert.equal(await cluster.countDiskChunks("node-3"), 64);
  await cluster.verifyDownload(COORD_B_URL, file._id, expectedHash);
  console.log(`PASS [2/5] Storage node SIGKILL mid-upload (3 nodes, RF=3) -> 201 (${degradedCount} degraded), restarted -> auto-healed 64/64 to RF=3`);
}

async function test3StorageSigstopTimeoutFailover() {
  await cluster.resetNodes(4);
  const payload = randomBytes(CHUNK_SIZE * 64);
  const expectedHash = sha256(payload);

  const t0 = Date.now();
  const uploadPromise = cluster.api(
    COORD_B_URL,
    "POST",
    "/files?filename=chaos-3.bin&mime=application/octet-stream&workspaceId=demo&replicationFactor=3",
    payload,
    { "content-type": "application/octet-stream" },
  );

  await cluster.waitForChunksOnDisk("node-2", 3);
  cluster.signalProc("node-2", "SIGSTOP");

  const res = await uploadPromise;
  const elapsedMs = Date.now() - t0;
  cluster.signalProc("node-2", "SIGCONT");

  assert.equal(res.status, 201, `expected 201 after timeout failover, got ${res.status}`);
  assert.ok(elapsedMs >= 4500 && elapsedMs < 15000, `expected ~5s failover, took ${elapsedMs}ms`);
  const { file } = await res.json();
  for (const chunk of file.chunks) {
    assert.equal(chunk.nodeIds.length, 3, `chunk ${chunk.index} expected 3 replicas`);
  }
  assert.equal(file.chunks[63].nodeIds.includes("node-2"), false);
  await cluster.verifyDownload(COORD_B_URL, file._id, expectedHash);
  console.log(`PASS [3/5] Storage node SIGSTOP mid-upload -> timeout failover in ${elapsedMs}ms -> 201, RF=3, SHA-256 match`);
}

async function test4CoordinatorSigkillResumable() {
  await cluster.resetNodes(3);
  const totalChunks = 64;
  const payload = randomBytes(CHUNK_SIZE * totalChunks);
  const expectedHash = sha256(payload);
  const idempotencyKey = "chaos-coord-failover";

  const initBody = JSON.stringify({
    filename: "chaos-4.bin",
    mime: "application/octet-stream",
    size: payload.length,
    workspaceId: "demo",
    replicationFactor: 3,
    idempotencyKey,
    sha256: expectedHash,
  });

  const initA = await cluster.api(COORD_A_URL, "POST", "/uploads/init", initBody, {
    "content-type": "application/json",
  });
  assert.equal(initA.status, 201);
  const { uploadId } = await initA.json();

  let killedAt = -1;
  for (let i = 0; i < totalChunks; i++) {
    const part = payload.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
    const r = await cluster.api(COORD_A_URL, "PUT", `/uploads/${uploadId}/chunks/${i}`, part, {
      "content-type": "application/octet-stream",
    });
    assert.equal(r.status, 200);
    if ((await cluster.countDiskChunks("node-1")) >= 3 && i >= 19) {
      cluster.signalProc("coord-0", "SIGKILL");
      killedAt = i;
      break;
    }
  }
  assert.ok(killedAt >= 19, "coord-0 should have been killed mid-upload");

  const initB = await cluster.api(COORD_B_URL, "POST", "/uploads/init", initBody, {
    "content-type": "application/json",
  });
  assert.equal(initB.status, 200);
  const resume = await initB.json();
  assert.equal(resume.uploadId, uploadId);
  assert.equal(resume.uploadedChunks.length, killedAt + 1);

  const done = new Set(resume.uploadedChunks);
  for (let i = 0; i < totalChunks; i++) {
    if (done.has(i)) continue;
    const part = payload.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
    const r = await cluster.api(COORD_B_URL, "PUT", `/uploads/${uploadId}/chunks/${i}`, part, {
      "content-type": "application/octet-stream",
    });
    assert.equal(r.status, 200);
  }

  const completeRes = await cluster.api(
    COORD_B_URL,
    "POST",
    `/uploads/${uploadId}/complete`,
    JSON.stringify({ sha256: expectedHash }),
    { "content-type": "application/json" },
  );
  assert.equal(completeRes.status, 201);
  const { file } = await completeRes.json();

  const list = await (await cluster.api(COORD_B_URL, "GET", "/files?workspaceId=demo")).json();
  assert.equal(list.files.length, 1, "expected zero duplicate files");
  await cluster.verifyDownload(COORD_B_URL, file._id, expectedHash);
  console.log(`PASS [4/5] Coordinator A SIGKILL after chunk ${killedAt + 1}/${totalChunks} -> resumed on Coordinator B -> 201, 0 duplicates, SHA-256 match`);
}

async function test5QuorumBrokenAndOrphanSweep() {
  await cluster.resetNodes(3);
  const totalChunks = 20;
  const payload = randomBytes(CHUNK_SIZE * totalChunks);

  const initRes = await cluster.api(
    COORD_B_URL,
    "POST",
    "/uploads/init",
    JSON.stringify({
      filename: "chaos-5.bin",
      mime: "application/octet-stream",
      size: payload.length,
      workspaceId: "demo",
      replicationFactor: 3,
      idempotencyKey: "chaos-quorum-broken",
    }),
    { "content-type": "application/json" },
  );
  assert.equal(initRes.status, 201);
  const { uploadId } = await initRes.json();

  let failStatus = 0;
  let failCode = "";
  let killed = false;
  for (let i = 0; i < totalChunks; i++) {
    if (!killed && (await cluster.countDiskChunks("node-1")) >= 3) {
      cluster.signalProc("node-2", "SIGKILL");
      cluster.signalProc("node-3", "SIGKILL");
      killed = true;
    }
    const part = payload.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
    const r = await cluster.api(COORD_B_URL, "PUT", `/uploads/${uploadId}/chunks/${i}`, part, {
      "content-type": "application/octet-stream",
    });
    if (r.status !== 200) {
      failStatus = r.status;
      failCode = (await r.json()).error?.code ?? "";
      break;
    }
  }

  assert.equal(killed, true, "expected 2 storage nodes killed after chunkCount >= 3");
  assert.equal(failStatus, 503, `expected 503 when quorum broken, got ${failStatus}`);
  assert.equal(failCode, "QUORUM_FAILED");

  const list = await (await cluster.api(COORD_B_URL, "GET", "/files?workspaceId=demo")).json();
  assert.equal(list.files.length, 0, "no corrupt file may be committed");
  assert.ok((await cluster.countDiskChunks("node-1")) >= 3, "expected partial chunks on node-1 before sweep");

  await waitFor(
    async () => (await cluster.countDiskChunks("node-1")) === 0,
    "sweeper + GC removes all partial chunks on node-1",
    15000,
  );
  console.log("PASS [5/5] Quorum broken (2/3 nodes killed) -> 503 QUORUM_FAILED, 0 committed files, sweeper removed all orphans (0 on disk)");
}

try {
  await cluster.startCore();
  await test1StorageKillWithSpare();
  await test2StorageKillDegradedAndAutoRepair();
  await test3StorageSigstopTimeoutFailover();
  await test4CoordinatorSigkillResumable();
  await test5QuorumBrokenAndOrphanSweep();
  console.log("\nALL 5 CHAOS TESTS PASSED");
} finally {
  await cluster.cleanup();
}
