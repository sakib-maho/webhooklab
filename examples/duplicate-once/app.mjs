import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const secret = process.env.WEBHOOKLAB_EXAMPLE_SECRET;
if (secret === undefined || secret.length === 0) throw new Error("WEBHOOKLAB_EXAMPLE_SECRET must be set");
const port = Number(process.env.WEBHOOKLAB_EXAMPLE_PORT ?? "43127");
let effects = 0;

const server = createServer((request, response) => {
  if (request.method === "GET" && request.url === "/__state") {
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ effects }));
    return;
  }
  if (request.method !== "POST" || request.url !== "/webhooks") {
    response.writeHead(404).end();
    return;
  }
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks);
    const signature = request.headers["x-signature"];
    const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
    const supplied = Buffer.from(typeof signature === "string" ? signature : "");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      response.writeHead(401).end();
      return;
    }
    effects += 1;
    response.writeHead(200, { "content-type": "application/json" }).end("{\"ok\":true}");
  });
});

server.listen(port, "127.0.0.1", () => process.stdout.write(`Fixture app listening on 127.0.0.1:${port}\n`));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
