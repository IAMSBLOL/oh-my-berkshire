import { serve } from "@hono/node-server";
import { createBerkshireServerApp, type BerkshireServerDependencies } from "./app.ts";
import type { ServerConfig } from "./config.ts";

export interface StartBerkshireServerOptions extends BerkshireServerDependencies {
  readonly config: ServerConfig;
}

export function startBerkshireServer(options: StartBerkshireServerOptions) {
  const app = createBerkshireServerApp(options);

  return serve({
    fetch: app.fetch,
    port: options.config.port,
  });
}
