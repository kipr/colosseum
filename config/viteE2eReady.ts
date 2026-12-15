/**
 * Dev-only Vite plugin for the Playwright suite: an endpoint that answers once
 * the whole client module graph has been transformed.
 *
 * Spec files run in parallel workers, and their first navigations would
 * otherwise make Vite compile the app on demand from several browsers at once.
 * Answering an HTTP request for a module is not enough to know that is over:
 * Vite starts pre-transforming a module's static imports without waiting for
 * them before it responds. `waitForRequestsIdle()` does not help either, as it
 * resolves once the first crawl after startup has gone idle and immediately
 * on every call after that.
 *
 * So the endpoint walks the module graph itself, from the entry modules down
 * through `importedModules` (which includes dynamic imports, so `React.lazy`
 * routes are covered), and awaits `transformRequest` for every module. Vite
 * shares in-flight transforms, so this joins work already under way instead of
 * repeating it.
 */
import type { DevEnvironment, Plugin } from 'vite';

export interface E2eReadyOptions {
  /** Path the endpoint is served at. */
  path: string;
  /** Module URLs the client loads first, e.g. the script in index.html. */
  entries: string[];
}

/** Re-walk the graph at most this often if dependency optimisation re-runs. */
const MAX_ROUNDS = 3;

/** Transform every module reachable from `entries`. Returns how many there were. */
async function transformGraph(
  env: DevEnvironment,
  entries: string[],
): Promise<number> {
  const seen = new Set(entries);
  let frontier = entries;
  while (frontier.length > 0) {
    await Promise.all(frontier.map((url) => env.transformRequest(url)));
    const next: string[] = [];
    for (const url of frontier) {
      const mod = await env.moduleGraph.getModuleByUrl(url);
      if (!mod) continue;
      for (const imported of mod.importedModules) {
        if (!seen.has(imported.url)) {
          seen.add(imported.url);
          next.push(imported.url);
        }
      }
    }
    frontier = next;
  }
  return seen.size;
}

/**
 * Transform the graph, then wait for dependencies the optimiser discovered
 * along the way. If it re-bundled them (the browser hash changed), importers
 * were invalidated, so walk again.
 */
async function waitUntilReady(
  env: DevEnvironment,
  entries: string[],
): Promise<number> {
  let modules = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const hashBefore = env.depsOptimizer?.metadata.browserHash;
    modules = await transformGraph(env, entries);
    const discovered = Object.values(
      env.depsOptimizer?.metadata.discovered ?? {},
    );
    await Promise.all(discovered.map((dep) => dep.processing));
    if (env.depsOptimizer?.metadata.browserHash === hashBefore) {
      return modules;
    }
  }
  return modules;
}

export function e2eReadyPlugin(options: E2eReadyOptions): Plugin {
  return {
    name: 'colosseum-e2e-ready',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(options.path, (req, res, next) => {
        if (req.method !== 'GET') {
          next();
          return;
        }
        waitUntilReady(server.environments.client, options.entries).then(
          (modules) => {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ modules }));
          },
          (error: unknown) => {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'text/plain');
            res.end(error instanceof Error ? error.message : String(error));
          },
        );
      });
    },
  };
}
