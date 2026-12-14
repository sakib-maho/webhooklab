import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";

export interface FixtureState {
  readonly effects: Map<string, number>;
  requests: number;
}

export function createFixtureServer(secret: string, state: FixtureState): Server {
  let requests = 0;
  return createServer((request: IncomingMessage, response: ServerResponse) => {
    requests += 1;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      const supplied = request.headers["x-signature"];
      const expected = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
      const suppliedBuffer = Buffer.from(typeof supplied === "string" ? supplied : "");
      const expectedBuffer = Buffer.from(expected);
      if (suppliedBuffer.length !== expectedBuffer.length || !timingSafeEqual(suppliedBuffer, expectedBuffer)) {
        response.writeHead(401).end("invalid signature");
        return;
      }
      const eventId = request.headers["x-event-id"];
      const eventKey = typeof eventId === "string" ? eventId : "unknown";
      state.effects.set(eventKey, (state.effects.get(eventKey) ?? 0) + 1);
      const parsed = JSON.parse(body.toString("utf8")) as { data?: { delayMs?: number; failFirst?: boolean } };
      const delay = parsed.data?.delayMs ?? 0;
      if (parsed.data?.failFirst === true && state.effects.get(`${eventKey}:fail`) === undefined) state.effects.set(`${eventKey}:fail`, 1);
      const finish = (): void => { response.writeHead(200, { "content-type": "application/json" }).end("{\"ok\":true}"); };
      if (delay > 0) setTimeout(finish, delay);
      else finish();
    });
  }).on("request", () => { state.requests = requests; });
}

export async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("fixture server address unavailable");
  return `http://127.0.0.1:${address.port}`;
}
