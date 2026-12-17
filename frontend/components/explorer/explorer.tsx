"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as duckdb from "@duckdb/duckdb-wasm";
import { inputClass } from "@/components/select";
import { getDuckDB } from "./duckdb";
import {
  ExplorerBar,
  ExplorerLine,
  ExplorerScatter,
  ExplorerTable,
  type Row,
} from "./charts";
import {
  buildSql,
  countSql,
  isNumeric,
  isString,
  type AggFn,
  type ChartType,
  type Column,
  type FilterOp,
  type FilterRow,
} from "./sql";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "";

const DATASETS = [
  { id: "players_current", label: "Players (current GW)" },
  { id: "player_gameweeks", label: "Player gameweeks" },
  { id: "player_matches", label: "Player matches" },
  { id: "matches", label: "Matches" },
  { id: "fixtures", label: "Fixtures" },
];

const CHARTS: { id: ChartType; label: string }[] = [
  { id: "scatter", label: "Scatter" },
  { id: "bar", label: "Bar" },
  { id: "line", label: "Line" },
  { id: "table", label: "Table" },
];

const AGGS: AggFn[] = ["avg", "sum", "min", "max", "count"];
const OPS: { id: FilterOp; label: string }[] = [
  { id: "eq", label: "=" },
  { id: "ne", label: "≠" },
  { id: "gt", label: ">" },
  { id: "gte", label: "≥" },
  { id: "lt", label: "<" },
  { id: "lte", label: "≤" },
];

interface ManifestFile {
  name: string;
  dataset: string;
  season: string;
  rows: number;
  bytes: number;
  url: string;
}
interface Manifest {
  generated_at: string;
  files: ManifestFile[];
}

/** Preferred default axes: first present wins, else first numeric column. */
const X_PREFS = [
  "now_cost",
  "gameweek",
  "gw",
  "round",
  "minutes",
  "kickoff_time",
];
const Y_PREFS = [
  "total_points",
  "points",
  "xgi",
  "xG",
  "goals_scored",
  "goals",
  "value",
];
const COLOR_PREFS = ["position", "team_name", "status"];

type FilePhase =
  | { kind: "idle" }
  | { kind: "loading"; label: string }
  | { kind: "ready"; label: string }
  | { kind: "error"; message: string };

function pickDefault(
  cols: Column[],
  prefs: string[],
  numericOnly: boolean,
): string {
  const pool = numericOnly ? cols.filter((c) => isNumeric(c.type)) : cols;
  for (const p of prefs) {
    const hit = pool.find((c) => c.name === p);
    if (hit) return hit.name;
  }
  return pool[0]?.name ?? "";
}

/** Arrow values can be BigInt (BIGINT columns) — charts and JSON need plain
 * numbers/strings. */
function toRows(table: { toArray(): Record<string, unknown>[] }): Row[] {
  return table.toArray().map((r) => {
    const out: Row = {};
    for (const [k, v] of Object.entries(r)) {
      out[k] =
        typeof v === "bigint"
          ? Number(v)
          : v === null || typeof v === "number" || typeof v === "string"
            ? v
            : String(v);
    }
    return out;
  });
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-muted text-xs font-medium">{label}</span>
      {children}
    </label>
  );
}

export default function Explorer() {
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [manifestErr, setManifestErr] = useState<string | null>(null);
  const [season, setSeason] = useState("");
  const [dataset, setDataset] = useState(DATASETS[0].id);

  const [file, setFile] = useState<FilePhase>({ kind: "idle" });
  const [columns, setColumns] = useState<Column[]>([]);

  const [chart, setChart] = useState<ChartType>("scatter");
  const [x, setX] = useState("");
  const [y, setY] = useState("");
  const [color, setColor] = useState("");
  const [aggregate, setAggregate] = useState(true);
  const [agg, setAgg] = useState<AggFn>("avg");
  const [filters, setFilters] = useState<FilterRow[]>([
    { field: "", op: "gte", value: "" },
    { field: "", op: "eq", value: "" },
    { field: "", op: "eq", value: "" },
  ]);

  const [result, setResult] = useState<{
    rows: Row[];
    total: number | null;
  } | null>(null);
  const [sql, setSql] = useState("");
  const [queryErr, setQueryErr] = useState<string | null>(null);
  const [querying, setQuerying] = useState(false);

  const dbRef = useRef<duckdb.AsyncDuckDB | null>(null);
  const connRef = useRef<duckdb.AsyncDuckDBConnection | null>(null);
  const bufferCache = useRef(new Map<string, ArrayBuffer>());
  const seq = useRef(0);

  // manifest on mount
  useEffect(() => {
    let stale = false;
    fetch(`${API_BASE}/api/explore/files`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<Manifest>;
      })
      .then((m) => {
        if (stale) return;
        setManifest(m);
        const seasons = [...new Set(m.files.map((f) => f.season))].sort();
        setSeason(seasons[seasons.length - 1] ?? "");
      })
      .catch((e) => !stale && setManifestErr(String(e?.message ?? e)));
    return () => {
      stale = true;
    };
  }, []);

  const entry =
    manifest?.files.find((f) => f.dataset === dataset && f.season === season) ??
    null;

  // download + register the parquet file for the current season/dataset
  useEffect(() => {
    if (!entry) return;
    const mb = (entry.bytes / 1e6).toFixed(1);
    const label = `${entry.dataset} (${mb} MB)`;
    const mySeq = ++seq.current;
    let cancelled = false;

    // state updates live in this async continuation: the effect's job is to
    // synchronize with fetch/DuckDB, not to set state synchronously
    void Promise.resolve().then(async () => {
      if (cancelled) return;
      setFile({ kind: "loading", label: `Downloading ${label}…` });
      setResult(null);
      try {
        const db = (dbRef.current ??= await getDuckDB());
        let buf = bufferCache.current.get(entry.name);
        if (!buf) {
          const res = await fetch(
            new URL(entry.url, API_BASE || location.origin),
          );
          if (!res.ok)
            throw new Error(`HTTP ${res.status} fetching ${entry.name}`);
          buf = await res.arrayBuffer();
          bufferCache.current.set(entry.name, buf);
        }
        if (seq.current !== mySeq) return;
        setFile({ kind: "loading", label: `Loading ${label} into DuckDB…` });
        await db.registerFileBuffer(entry.name, new Uint8Array(buf));
        const conn = (connRef.current ??= await db.connect());
        await conn.query(
          `CREATE OR REPLACE VIEW data AS SELECT * FROM parquet_scan('${entry.name}')`,
        );
        const desc = toRows(
          (await conn.query("DESCRIBE data")) as unknown as {
            toArray(): Record<string, unknown>[];
          },
        );
        if (seq.current !== mySeq) return;
        const cols: Column[] = desc.map((r) => ({
          name: String(r.column_name),
          type: String(r.column_type),
        }));
        setColumns(cols);
        setX(pickDefault(cols, X_PREFS, false));
        setY(pickDefault(cols, Y_PREFS, true));
        setColor(pickDefault(cols, COLOR_PREFS, false) || "");
        setFile({
          kind: "ready",
          label: `${entry.dataset} · ${entry.rows.toLocaleString("en-GB")} rows`,
        });
      } catch (e) {
        if (!cancelled && seq.current === mySeq) {
          setFile({
            kind: "error",
            message: String(e instanceof Error ? e.message : e),
          });
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [entry]);

  const numericCols = useMemo(
    () => columns.filter((c) => isNumeric(c.type)),
    [columns],
  );
  // color-by: string columns minus obvious high-cardinality identifiers
  const colorCols = useMemo(
    () =>
      columns.filter(
        (c) =>
          isString(c.type) &&
          !/^(web_name|name|.*_name|.*_id|id)$/i.test(c.name) &&
          !["first_name", "second_name"].includes(c.name),
      ),
    [columns],
  );

  const ready = entry !== null && file.kind === "ready" && columns.length > 0;

  const runQuery = useCallback(async () => {
    if (!ready || !connRef.current || !x || (!y && chart !== "table")) return;
    const mySeq = ++seq.current;
    setQuerying(true);
    setQueryErr(null);
    const sqlText = buildSql({
      chart,
      x,
      y,
      color,
      filters,
      columns,
      aggregate,
      agg,
    });
    try {
      const conn = connRef.current;
      const table = await conn.query(sqlText);
      let total: number | null = null;
      if (chart === "table") {
        const c = await conn.query(countSql(filters, columns));
        total = Number(c.toArray()[0]?.n ?? 0);
      }
      if (seq.current !== mySeq) return;
      setResult({ rows: toRows(table), total });
      setSql(sqlText);
    } catch (e) {
      if (seq.current === mySeq) {
        setQueryErr(String(e instanceof Error ? e.message : e));
        setSql(sqlText);
        setResult(null);
      }
    } finally {
      if (seq.current === mySeq) setQuerying(false);
    }
  }, [ready, chart, x, y, color, filters, columns, aggregate, agg]);

  // debounce so typing a filter value doesn't fire a query per keystroke
  useEffect(() => {
    const t = setTimeout(runQuery, 300);
    return () => clearTimeout(t);
  }, [runQuery]);

  const setFilter = (i: number, patch: Partial<FilterRow>) =>
    setFilters((fs) => fs.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  const seasons = manifest
    ? [...new Set(manifest.files.map((f) => f.season))].sort()
    : [];
  const showColor = chart === "scatter" || chart === "line";
  const showAgg = chart === "bar";

  return (
    <main className="mx-auto max-w-6xl p-4 sm:p-6">
      <header className="mb-6">
        <h1 className="font-display text-3xl font-bold tracking-tight">
          Explorer
        </h1>
        <p className="text-muted text-sm">
          {manifest
            ? `${manifest.files.length} datasets · generated ${new Date(manifest.generated_at).toLocaleDateString("en-GB")}`
            : "Query FPL data in your browser"}
        </p>
      </header>

      {manifestErr && (
        <div className="mb-4 rounded-lg border border-red-600/40 bg-red-600/10 px-4 py-3 text-sm text-red-700 dark:text-red-400">
          Failed to load the dataset manifest: {manifestErr}
        </div>
      )}

      {!manifest && !manifestErr && (
        <p className="text-muted text-sm">Loading dataset manifest…</p>
      )}

      {manifest && (
        <>
          <div className="mb-3 flex flex-wrap items-end gap-3">
            <Field label="Season">
              <select
                className={inputClass}
                value={season}
                onChange={(e) => setSeason(e.target.value)}
              >
                {seasons.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Dataset">
              <select
                className={inputClass}
                value={dataset}
                onChange={(e) => setDataset(e.target.value)}
              >
                {DATASETS.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Chart">
              <select
                className={inputClass}
                value={chart}
                onChange={(e) => setChart(e.target.value as ChartType)}
              >
                {CHARTS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="X axis">
              <select
                className={inputClass}
                value={x}
                onChange={(e) => setX(e.target.value)}
              >
                {columns.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
            {chart !== "table" && (
              <Field label="Y axis">
                <select
                  className={inputClass}
                  value={y}
                  onChange={(e) => setY(e.target.value)}
                >
                  {numericCols.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {showColor && (
              <Field label="Color by">
                <select
                  className={inputClass}
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                >
                  <option value="">— none —</option>
                  {colorCols.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {showAgg && (
              <>
                <Field label="Aggregate">
                  <label className="flex h-9 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={aggregate}
                      onChange={(e) => setAggregate(e.target.checked)}
                      className="accent-accent h-4 w-4"
                    />
                    Group by X
                  </label>
                </Field>
                {aggregate && (
                  <Field label="of Y">
                    <select
                      className={inputClass}
                      value={agg}
                      onChange={(e) => setAgg(e.target.value as AggFn)}
                    >
                      {AGGS.map((a) => (
                        <option key={a} value={a}>
                          {a}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
              </>
            )}
          </div>

          <div className="mb-4 flex flex-wrap items-end gap-3">
            {filters.map((f, i) => (
              <div key={i} className="flex flex-wrap items-end gap-1.5">
                {i === 0 && (
                  <span className="text-muted pb-2 text-xs">Filters</span>
                )}
                <select
                  aria-label={`Filter ${i + 1} field`}
                  className={`${inputClass} w-36 truncate`}
                  value={f.field}
                  onChange={(e) => setFilter(i, { field: e.target.value })}
                >
                  <option value="">—</option>
                  {columns.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={`Filter ${i + 1} operator`}
                  className={`${inputClass} w-16`}
                  value={f.op}
                  onChange={(e) =>
                    setFilter(i, { op: e.target.value as FilterOp })
                  }
                >
                  {OPS.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={`Filter ${i + 1} value`}
                  className={`${inputClass} w-28`}
                  placeholder="value"
                  value={f.value}
                  onChange={(e) => setFilter(i, { value: e.target.value })}
                />
              </div>
            ))}
          </div>

          {manifest && season && !entry && (
            <div className="mb-4 rounded-lg border border-red-600/40 bg-red-600/10 px-4 py-3 text-sm text-red-700 dark:text-red-400">
              No {dataset} file for season {season}.
            </div>
          )}
          {file.kind === "loading" && (
            <p className="text-muted mb-4 text-sm">{file.label}</p>
          )}
          {file.kind === "error" && (
            <div className="mb-4 rounded-lg border border-red-600/40 bg-red-600/10 px-4 py-3 text-sm text-red-700 dark:text-red-400">
              {file.message}
            </div>
          )}

          {queryErr && (
            <div className="mb-4 rounded-lg border border-red-600/40 bg-red-600/10 px-4 py-3 text-sm text-red-700 dark:text-red-400">
              Query failed: {queryErr}
            </div>
          )}

          {ready && !queryErr && result && (
            <div
              className={querying ? "opacity-60 transition-opacity" : "fade-in"}
            >
              {chart === "scatter" && (
                <ExplorerScatter rows={result.rows} color={color} />
              )}
              {chart === "bar" && <ExplorerBar rows={result.rows} />}
              {chart === "line" && (
                <ExplorerLine rows={result.rows} color={color} />
              )}
              {chart === "table" && (
                <ExplorerTable rows={result.rows} total={result.total} />
              )}
              {chart !== "table" && (
                <p className="text-muted mt-2 text-xs">
                  {result.rows.length.toLocaleString("en-GB")} points
                  {result.rows.length === 5000
                    ? " (query capped at 5000)"
                    : ""}{" "}
                  · {file.label}
                </p>
              )}
            </div>
          )}

          {ready && !result && !queryErr && !querying && (
            <p className="text-muted text-sm">
              The Explorer downloads a season&apos;s data once, then runs every
              query locally in your browser with DuckDB-WASM — pick axes,
              filters and a chart type above and the SQL is generated for you.
            </p>
          )}

          {sql && (
            <details className="border-border bg-surface mt-4 rounded-lg border px-4 py-2 text-sm">
              <summary className="text-muted cursor-pointer font-medium select-none">
                Generated SQL
              </summary>
              <pre className="mt-2 overflow-x-auto text-xs">{sql}</pre>
            </details>
          )}
        </>
      )}
    </main>
  );
}
