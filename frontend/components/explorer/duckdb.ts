import * as duckdb from "@duckdb/duckdb-wasm";

let instance: Promise<duckdb.AsyncDuckDB> | null = null;

/** One shared in-browser DuckDB. Uses the jsDelivr CDN bundles: bundling the
 * wasm/worker assets through Turbopack is fragile, and the CDN lets the
 * browser cache them across deploys. */
export function getDuckDB(): Promise<duckdb.AsyncDuckDB> {
  instance ??= (async () => {
    const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles());
    // Worker scripts must be same-origin; wrap the CDN worker in a blob that
    // importScripts it (jsDelivr sends CORS headers, the nested pthread
    // worker loads the same way).
    const workerUrl = URL.createObjectURL(
      new Blob([`importScripts("${bundle.mainWorker}");`], {
        type: "text/javascript",
      }),
    );
    const worker = new Worker(workerUrl);
    const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
    await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
    URL.revokeObjectURL(workerUrl);
    return db;
  })();
  return instance;
}
