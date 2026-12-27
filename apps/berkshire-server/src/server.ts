import { serve } from "@hono/node-server";
import { createBerkshireServerApp, type BerkshireServerDependencies } from "./app.ts";
import type { ServerConfig } from "./config.ts";

export interface StartBerkshireServerOptions extends BerkshireServerDependencies {
  readonly config: ServerConfig;
}

export type BerkshireServerShutdownResource = "http_server" | "runtime" | "store";

export class BerkshireServerShutdownError extends Error {
  readonly code = "shutdown_failure" as const;
  readonly failedResources: readonly BerkshireServerShutdownResource[];

  constructor(failedResources: readonly BerkshireServerShutdownResource[]) {
    super("Berkshire Server shutdown failed");
    this.name = "BerkshireServerShutdownError";
    this.failedResources = failedResources;
  }
}

const shutdowns = new WeakMap<object, Promise<void>>();

export function startBerkshireServer(options: StartBerkshireServerOptions) {
  const app = createBerkshireServerApp(options);

  return serve({
    fetch: app.fetch,
    port: options.config.port,
  });
}

export function closeBerkshireServer(
  server: ReturnType<typeof serve> | undefined,
  dependencies: BerkshireServerDependencies,
): Promise<void> {
  const shutdownKey = server ?? dependencies.runtime;
  const previousShutdown = shutdowns.get(shutdownKey);
  if (previousShutdown !== undefined) return previousShutdown;

  const shutdown = (async () => {
    const failedResources: BerkshireServerShutdownResource[] = [];
    if (server !== undefined) {
      try {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error !== undefined) {
              reject(error);
              return;
            }
            resolve();
          });
        });
      } catch {
        failedResources.push("http_server");
      }
    }

    const [runtimeClose, storeClose] = await Promise.allSettled([
      Promise.resolve().then(() => dependencies.runtime.close()),
      Promise.resolve().then(() => dependencies.store.close()),
    ]);
    if (runtimeClose.status === "rejected") failedResources.push("runtime");
    if (storeClose.status === "rejected") failedResources.push("store");

    if (failedResources.length > 0) {
      throw new BerkshireServerShutdownError(failedResources);
    }
  })();

  shutdowns.set(shutdownKey, shutdown);
  return shutdown;
}
