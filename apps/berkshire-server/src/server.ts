import { serve } from "@hono/node-server";
import type { Runtime } from "dsh-runtime";
import { createBerkshireServerApp } from "./app.ts";
import type { ServerConfig } from "./config.ts";

export interface StartBerkshireServerOptions {
  readonly runtime: Runtime;
  readonly config: ServerConfig;
}

export function startBerkshireServer(options: StartBerkshireServerOptions) {
  const app = createBerkshireServerApp({ runtime: options.runtime });

  return serve({
    fetch: app.fetch,
    port: options.config.port,
  });
}
