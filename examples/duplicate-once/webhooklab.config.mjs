import { customProvider, defineConfig } from "../../packages/webhooklab/dist/index.js";

const secret = process.env.WEBHOOKLAB_EXAMPLE_SECRET;
if (secret === undefined || secret.length === 0) throw new Error("WEBHOOKLAB_EXAMPLE_SECRET must be set");
const port = Number(process.env.WEBHOOKLAB_EXAMPLE_PORT ?? "43127");
const baseUrl = `http://127.0.0.1:${port}`;

export default defineConfig({
  target: { baseUrl },
  providers: {
    custom: customProvider({ id: "custom", path: "/webhooks", hmac: { secret, header: "x-signature", prefix: "sha256=" } }),
  },
  state: {
    app: {
      name: "app",
      async read() {
        const response = await fetch(`${baseUrl}/__state`);
        if (!response.ok) throw new Error("fixture state endpoint failed");
        return await response.json();
      },
    },
  },
});
