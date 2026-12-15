import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { customProvider, defineConfig, defineScenario, expectState, runScenario } from "../dist/index.js";

function positiveInteger(name, fallback) {
  const equalArgument = process.argv.find((entry) => entry.startsWith(`--${name}=`));
  const flagIndex = process.argv.indexOf(`--${name}`);
  const argument = equalArgument === undefined && flagIndex >= 0 ? process.argv[flagIndex + 1] : equalArgument?.slice(name.length + 3);
  const value = argument === undefined ? fallback : Number(argument);
  if (!Number.isInteger(value) || value < 1 || value > 10_000) throw new Error(`--${name} must be an integer from 1 to 10000`);
  return value;
}

const runCount = positiveInteger("runs", 3);
const deliveryCount = positiveInteger("count", 1_000);
const concurrency = positiveInteger("concurrency", 32);
let requests = 0;
let inFlight = 0;
let peakInFlight = 0;
let disposals = 0;
const sockets = new Set();
const server = createServer((request, response) => {
  if (request.method !== "POST") { response.writeHead(404).end(); return; }
  requests += 1;
  inFlight += 1;
  peakInFlight = Math.max(peakInFlight, inFlight);
  request.resume();
  request.on("end", () => setTimeout(() => {
    inFlight -= 1;
    response.writeHead(204).end();
  }, 4));
});
server.on("connection", (socket) => {
  sockets.add(socket);
  socket.once("close", () => sockets.delete(socket));
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const address = server.address();
if (address === null || typeof address === "string") throw new Error("loopback server did not bind");

const memoryBefore = process.memoryUsage();
let peakRss = memoryBefore.rss;
let peakHeapUsed = memoryBefore.heapUsed;
const sampler = setInterval(() => {
  const memory = process.memoryUsage();
  peakRss = Math.max(peakRss, memory.rss);
  peakHeapUsed = Math.max(peakHeapUsed, memory.heapUsed);
}, 10);
const baseUrl = `http://127.0.0.1:${address.port}`;
const config = defineConfig({
  target: { baseUrl, defaultTimeoutMs: 10_000 },
  maxDeliveries: deliveryCount,
  maxConcurrency: concurrency,
  providers: { custom: customProvider({ id: "custom", path: "/webhook" }) },
  state: {
    soak: {
      name: "soak",
      async read() { return { requests }; },
      dispose() { disposals += 1; },
    },
  },
});
const trials = [];
const retainedMemory = [];
const suiteStarted = performance.now();
try {
  for (let run = 1; run <= runCount; run += 1) {
    const firstRequest = requests;
    const scenario = defineScenario({
      name: `local soak ${run}`,
      seed: `phase4-soak-${run}`,
      deliveries: [{
        kind: "duplicate",
        provider: "custom",
        count: deliveryCount,
        concurrency,
        event: { id: `evt_soak_${run}`, type: "webhooklab.soak", data: { run } },
      }],
      assertions: [expectState("soak", (state, check) => check.equal(state.requests - firstRequest, deliveryCount, "all deliveries reached the fixture"))],
    });
    const trial = await (async () => {
      const started = performance.now();
      const result = await runScenario(scenario, config);
      const durationMs = Math.round(performance.now() - started);
      const actualRequests = requests - firstRequest;
      if (result.status !== "passed" || actualRequests !== deliveryCount || result.attempts.length !== deliveryCount) {
        throw new Error(`soak run ${run} failed its delivery and state invariants`);
      }
      return { run, deliveries: actualRequests, durationMs, deliveriesPerSecond: Math.round(actualRequests / (durationMs / 1_000)) };
    })();
    trials.push(trial);
    const gc = Reflect.get(globalThis, "gc");
    if (typeof gc === "function") gc();
    // Let GC and native Fetch keep-alive bookkeeping settle outside the measured trial.
    await sleep(25);
    const retained = process.memoryUsage();
    retainedMemory.push({ run, rssMiB: Math.round(retained.rss / 1024 / 1024 * 100) / 100, heapMiB: Math.round(retained.heapUsed / 1024 / 1024 * 100) / 100 });
  }
} finally {
  clearInterval(sampler);
  server.closeAllConnections();
  const socketCleanup = Promise.all([...sockets].map((socket) => new Promise((resolveClose) => {
    if (socket.destroyed) { resolveClose(); return; }
    socket.once("close", resolveClose);
    socket.destroy();
  })));
  await new Promise((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
  await socketCleanup;
  const cleanupDeadline = Date.now() + 1_000;
  while (sockets.size > 0 && Date.now() < cleanupDeadline) await sleep(5);
}

const memoryAfter = process.memoryUsage();
const memoryMiB = (bytes) => Math.round(bytes / 1024 / 1024 * 100) / 100;
const totalDeliveries = requests;
const totalDurationMs = Math.round(performance.now() - suiteStarted);
const cleanup = { adapterDisposals: disposals, expectedDisposals: runCount, openSocketsAfterClose: sockets.size, serverClosed: !server.listening, inFlightAfterClose: inFlight };
if (disposals !== runCount || sockets.size !== 0 || server.listening || inFlight !== 0) {
  throw new Error(`soak resource cleanup invariant failed (disposals=${disposals}/${runCount}, openSockets=${sockets.size}, serverListening=${server.listening}, inFlight=${inFlight})`);
}
process.stdout.write(`${JSON.stringify({
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  runs: runCount,
  deliveriesPerRun: deliveryCount,
  totalDeliveries,
  concurrencyLimit: concurrency,
  observedPeakConcurrency: peakInFlight,
  totalDurationMs,
  totalDeliveriesPerSecond: Math.round(totalDeliveries / (totalDurationMs / 1_000)),
  trials,
  memoryMiB: {
    rssBefore: memoryMiB(memoryBefore.rss), rssPeak: memoryMiB(peakRss), rssAfter: memoryMiB(memoryAfter.rss),
    heapBefore: memoryMiB(memoryBefore.heapUsed), heapPeak: memoryMiB(peakHeapUsed), heapAfter: memoryMiB(memoryAfter.heapUsed),
    afterEachRunAndOptionalGc: retainedMemory,
  },
  cleanup,
}, null, 2)}\n`);
