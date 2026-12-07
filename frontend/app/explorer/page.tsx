"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { inputClass } from "@/components/select";
import type { ChartType, Row } from "./explorer-chart";

// recharts is heavy and browser-only: keep it out of the main bundle
const ExplorerChart = dynamic(() => import("./explorer-chart"), {
  ssr: false,
  loading: () => (
    <div className="bg-surface h-full w-full animate-pulse rounded-md" />
  ),
});

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

// mirrors the allowlists in backend/app/explore.py
const STAT_FIELDS = [
  "now_cost",
  "selected_by_percent",
  "total_points",
  "event_points",
  "points_per_game",
  "bonus",
  "bps",
  "form",
  "expected_goals",
  "expected_assists",
  "expected_goal_involvements",
  "expected_goals_conceded",
  "expected_goals_per_90",
  "expected_assists_per_90",
  "ict_index",
  "influence",
  "creativity",
  "threat",
  "starts",
  "minutes",
  "goals_scored",
  "assists",
  "clean_sheets",
  "goals_conceded",
  "own_goals",
  "penalties_saved",
  "penalties_missed",
  "yellow_cards",
  "red_cards",
  "saves",
  "defensive_contribution",
  "defensive_contribution_per_90",
  "penalties_order",
  "corners_and_indirect_freekicks_order",
];

const MATCH_STAT_FIELDS = [
  "gw",
  "minutes_played",
  "goals",
  "assists",
  "xg",
  "xa",
  "xgot",
  "total_shots",
  "shots_on_target",
  "chances_created",
  "tackles",
  "tackles_won",
  "interceptions",
  "clearances",
  "blocks",
  "recoveries",
  "saves",
  "goals_conceded",
  "fouls_committed",
  "offsides",
  "touches",
  "touches_opposition_box",
  "accurate_passes",
  "accurate_crosses",
];

interface DatasetDef {
  label: string;
  /** plottable on a numeric axis / aggregatable */
  numeric: string[];
  /** group-by candidates */
  categorical: string[];
  /** color-by options (small cardinality) */
  colorBy: string[];
  /** filter-only fields (ids, names, timestamps) */
  other: string[];
  /** field the min-minutes quick filter applies to, if any */
  minutesField: string | null;
  /** initial min-minutes value (a season total only makes sense for players_current) */
  defaultMinMinutes: string;
  defaults: { chart: ChartType; x: string; y: string; color: string | null };
}

const DATASETS: Record<string, DatasetDef> = {
  players_current: {
    label: "Players (current)",
    numeric: ["team_code", "team_elo", ...STAT_FIELDS],
    categorical: ["position", "team_name"],
    colorBy: ["position", "team_name"],
    other: ["web_name"],
    minutesField: "minutes",
    defaultMinMinutes: "270",
    defaults: {
      chart: "scatter",
      x: "expected_goals",
      y: "total_points",
      color: "position",
    },
  },
  player_gameweeks: {
    label: "Player gameweeks",
    numeric: ["gw", ...STAT_FIELDS],
    categorical: ["position", "team_name", "web_name", "gw"],
    colorBy: ["position", "team_name"],
    other: [],
    minutesField: "minutes",
    defaultMinMinutes: "",
    defaults: { chart: "line", x: "gw", y: "total_points", color: null },
  },
  player_matches: {
    label: "Player matches",
    numeric: MATCH_STAT_FIELDS,
    categorical: ["position", "team_name", "web_name"],
    colorBy: ["position", "team_name"],
    other: ["match_id"],
    minutesField: "minutes_played",
    defaultMinMinutes: "",
    defaults: { chart: "scatter", x: "xg", y: "xa", color: "position" },
  },
  matches: {
    label: "Matches",
    numeric: [
      "gameweek",
      "home_team",
      "away_team",
      "home_score",
      "away_score",
      "home_team_elo",
      "away_team_elo",
      "home_expected_goals_xg",
      "away_expected_goals_xg",
      "home_possession",
      "away_possession",
      "home_total_shots",
      "away_total_shots",
      "home_shots_on_target",
      "away_shots_on_target",
      "home_big_chances",
      "away_big_chances",
      "home_corners",
      "away_corners",
    ],
    categorical: ["finished", "gameweek"],
    colorBy: ["finished"],
    other: ["match_id", "kickoff_time"],
    minutesField: null,
    defaultMinMinutes: "",
    defaults: {
      chart: "scatter",
      x: "home_expected_goals_xg",
      y: "home_score",
      color: "finished",
    },
  },
};

const OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "in"] as const;
const AGGS = ["sum", "avg", "min", "max", "count"] as const;
const CHARTS: { id: ChartType | "table"; label: string }[] = [
  { id: "scatter", label: "Scatter" },
  { id: "bar", label: "Bar" },
  { id: "line", label: "Line" },
  { id: "table", label: "Table" },
];

interface FilterRow {
  field: string;
  op: (typeof OPS)[number];
  value: string;
}

interface ExploreResponse {
  season: string;
  dataset: string;
  count: number;
  rows: Row[];
}

function Labeled({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex max-w-full min-w-0 flex-col gap-1">
      <span className="text-muted text-xs">{label}</span>
      {children}
    </label>
  );
}

function Pick({
  value,
  onChange,
  children,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  children: React.ReactNode;
  ariaLabel: string;
}) {
  return (
    <span className="relative inline-block">
      <select
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputClass} max-w-full appearance-none truncate pr-9`}
      >
        {children}
      </select>
      <svg
        className="text-muted pointer-events-none absolute top-1/2 right-3 -translate-y-1/2"
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </span>
  );
}

function formatCell(v: Row[string]): string {
  if (v === null || v === undefined) return "–";
  if (typeof v === "number")
    return Number.isInteger(v)
      ? v.toLocaleString("en-GB")
      : v.toLocaleString("en-GB", { maximumFractionDigits: 2 });
  return String(v);
}

export default function ExplorerPage() {
  const [seasons, setSeasons] = useState<string[]>([]);
  const [season, setSeason] = useState("");
  const [dataset, setDataset] = useState("players_current");
  const def = DATASETS[dataset];

  const [chart, setChart] = useState<ChartType | "table">(def.defaults.chart);
  const [xField, setXField] = useState(def.defaults.x);
  const [yField, setYField] = useState(def.defaults.y);
  const [colorField, setColorField] = useState<string>(
    def.defaults.color ?? "",
  );
  const [aggregate, setAggregate] = useState(false);
  const [groupBy, setGroupBy] = useState("team_name");
  const [agg, setAgg] = useState<(typeof AGGS)[number]>("avg");
  const [minMinutes, setMinMinutes] = useState("270");
  const [filters, setFilters] = useState<FilterRow[]>([]);
  const [limit, setLimit] = useState("1000");

  const [rows, setRows] = useState<Row[] | null>(null);
  const [count, setCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetch(`${API_URL}/api/seasons`)
      .then((r) => r.json())
      .then((d: { seasons: string[] }) => {
        setSeasons(d.seasons);
        if (d.seasons.length) setSeason(d.seasons[d.seasons.length - 1]);
      })
      .catch(() => setError(`Could not load seasons from ${API_URL}`));
  }, []);

  const run = useCallback(async () => {
    setLoading(true);
    setError(null);
    const filterList: Record<string, unknown>[] = [];
    if (def.minutesField && minMinutes.trim() !== "")
      filterList.push({
        field: def.minutesField,
        op: "gte",
        value: Number(minMinutes),
      });
    for (const f of filters) {
      if (!f.field || f.value.trim() === "") continue;
      filterList.push(
        f.op === "in"
          ? {
              field: f.field,
              op: f.op,
              value: f.value
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
            }
          : { field: f.field, op: f.op, value: f.value },
      );
    }
    const parsedLimit = Math.min(
      5000,
      Math.max(1, Number.parseInt(limit, 10) || 1000),
    );
    const body: Record<string, unknown> = {
      dataset,
      season: season || null,
      fields: null,
      filters: filterList,
      limit: parsedLimit,
      order: "desc",
    };
    if (aggregate) {
      body.group_by = groupBy;
      body.aggregations = { [yField]: agg };
      body.order_by = yField; // backend maps this to the aggregated column
    } else if (chart === "line" && def.numeric.includes(xField)) {
      body.order_by = xField;
      body.order = "asc";
    } else if (def.numeric.includes(yField)) {
      body.order_by = yField;
    }
    try {
      const res = await fetch(`${API_URL}/api/explore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const d = data?.detail;
        setError(
          typeof d === "string"
            ? d
            : Array.isArray(d)
              ? d.map((x) => x.msg ?? JSON.stringify(x)).join("; ")
              : `API error ${res.status}`,
        );
        setRows(null);
      } else {
        const r = data as ExploreResponse;
        setRows(r.rows);
        setCount(r.count);
      }
    } catch {
      setError(`Could not reach the API at ${API_URL}`);
      setRows(null);
    }
    setLoading(false);
  }, [
    aggregate,
    agg,
    chart,
    dataset,
    def,
    filters,
    groupBy,
    limit,
    minMinutes,
    season,
    xField,
    yField,
  ]);

  // run the default view as soon as the season list arrives
  const autoRan = useRef(false);
  useEffect(() => {
    if (season && !autoRan.current) {
      autoRan.current = true;
      run();
    }
  }, [season, run]);

  function switchDataset(next: string) {
    const d = DATASETS[next];
    setDataset(next);
    setChart(d.defaults.chart);
    setXField(d.defaults.x);
    setYField(d.defaults.y);
    setColorField(d.defaults.color ?? "");
    setMinMinutes(d.defaultMinMinutes);
    if (!d.categorical.includes(groupBy)) setGroupBy(d.categorical[0]);
    setRows(null);
    setError(null);
  }

  const yKey = aggregate ? `${agg}_${yField}` : yField;
  const xKey = aggregate ? groupBy : xField;
  const colorKey = !aggregate && colorField ? colorField : null;

  // union of keys, first-seen order, so the table shows every returned column
  const columns = useMemo(() => {
    const seen: string[] = [];
    for (const r of rows ?? [])
      for (const k of Object.keys(r)) if (!seen.includes(k)) seen.push(k);
    return seen;
  }, [rows]);

  const filterFields = [...def.categorical, ...def.numeric, ...def.other];
  const xFields = [...def.numeric, ...def.categorical];

  return (
    <main className="mx-auto w-full max-w-6xl min-w-0 p-4 sm:p-6">
      <h1 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
        Data explorer
      </h1>
      <p className="text-muted mt-1 text-sm">
        Query any dataset directly: pick fields, filters and a chart, or
        aggregate by team, position or gameweek.
      </p>

      <section className="border-border bg-surface mt-4 rounded-lg border p-4">
        <div className="flex flex-wrap items-end gap-3">
          <Labeled label="Season">
            <Pick ariaLabel="Season" value={season} onChange={setSeason}>
              {seasons.length === 0 && <option value="">loading…</option>}
              {seasons.map((s) => (
                <option key={s} value={s}>
                  {s.replace("-", "–")}
                </option>
              ))}
            </Pick>
          </Labeled>

          <Labeled label="Dataset">
            <Pick ariaLabel="Dataset" value={dataset} onChange={switchDataset}>
              {Object.entries(DATASETS).map(([id, d]) => (
                <option key={id} value={id}>
                  {d.label}
                </option>
              ))}
            </Pick>
          </Labeled>

          <Labeled label="Chart">
            <Pick
              ariaLabel="Chart type"
              value={chart}
              onChange={(v) => setChart(v as ChartType | "table")}
            >
              {CHARTS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Pick>
          </Labeled>

          {!aggregate && chart !== "table" && (
            <Labeled label="X field">
              <Pick ariaLabel="X field" value={xField} onChange={setXField}>
                {xFields.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </Pick>
            </Labeled>
          )}

          <Labeled label="Y field">
            <Pick ariaLabel="Y field" value={yField} onChange={setYField}>
              {def.numeric.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </Pick>
          </Labeled>

          {!aggregate && chart !== "table" && (
            <Labeled label="Color by">
              <Pick
                ariaLabel="Color by"
                value={colorField}
                onChange={setColorField}
              >
                <option value="">none</option>
                {def.colorBy.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </Pick>
            </Labeled>
          )}

          <Labeled label="Limit">
            <input
              type="number"
              min={1}
              max={5000}
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              className={`${inputClass} w-24`}
            />
          </Labeled>

          {def.minutesField && (
            <Labeled label={`Min ${def.minutesField}`}>
              <input
                type="number"
                min={0}
                value={minMinutes}
                onChange={(e) => setMinMinutes(e.target.value)}
                placeholder="any"
                className={`${inputClass} w-24`}
              />
            </Labeled>
          )}

          <label className="flex items-center gap-2 pb-2 text-sm">
            <input
              type="checkbox"
              checked={aggregate}
              onChange={(e) => setAggregate(e.target.checked)}
              className="accent-accent h-4 w-4"
            />
            Aggregate
          </label>

          {aggregate && (
            <>
              <Labeled label="Group by">
                <Pick
                  ariaLabel="Group by"
                  value={groupBy}
                  onChange={setGroupBy}
                >
                  {def.categorical.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </Pick>
              </Labeled>
              <Labeled label="Aggregation">
                <Pick
                  ariaLabel="Aggregation"
                  value={agg}
                  onChange={(v) => setAgg(v as (typeof AGGS)[number])}
                >
                  {AGGS.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </Pick>
              </Labeled>
            </>
          )}

          <button
            onClick={run}
            disabled={loading || !season}
            className="bg-accent rounded-md px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:text-neutral-900"
          >
            {loading ? "Running…" : "Run"}
          </button>
        </div>

        {/* filter builder */}
        <div className="mt-3 space-y-2">
          {filters.map((f, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <Pick
                ariaLabel="Filter field"
                value={f.field}
                onChange={(v) =>
                  setFilters(
                    filters.map((x, j) => (j === i ? { ...x, field: v } : x)),
                  )
                }
              >
                {filterFields.map((fld) => (
                  <option key={fld} value={fld}>
                    {fld}
                  </option>
                ))}
              </Pick>
              <Pick
                ariaLabel="Filter operator"
                value={f.op}
                onChange={(v) =>
                  setFilters(
                    filters.map((x, j) =>
                      j === i ? { ...x, op: v as FilterRow["op"] } : x,
                    ),
                  )
                }
              >
                {OPS.map((op) => (
                  <option key={op} value={op}>
                    {op}
                  </option>
                ))}
              </Pick>
              <input
                value={f.value}
                onChange={(e) =>
                  setFilters(
                    filters.map((x, j) =>
                      j === i ? { ...x, value: e.target.value } : x,
                    ),
                  )
                }
                placeholder={f.op === "in" ? "a, b, c" : "value"}
                className={`${inputClass} w-40`}
              />
              <button
                onClick={() => setFilters(filters.filter((_, j) => j !== i))}
                aria-label="Remove filter"
                className="text-muted hover:text-foreground px-1 text-lg leading-none"
              >
                ×
              </button>
            </div>
          ))}
          <button
            onClick={() =>
              setFilters([
                ...filters,
                { field: filterFields[0], op: "eq", value: "" },
              ])
            }
            className="text-accent text-sm font-medium hover:underline"
          >
            + Add filter
          </button>
        </div>
      </section>

      {error && (
        <p className="mt-4 rounded-lg border border-red-600/30 bg-red-600/10 p-4 text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}

      {rows && !error && (
        <section className="mt-4">
          <p className="text-muted mb-2 text-sm">
            {count.toLocaleString("en-GB")} row{count === 1 ? "" : "s"}
            {aggregate && ` · grouped by ${groupBy}`}
          </p>

          {rows.length === 0 ? (
            <p className="border-border text-muted rounded-lg border border-dashed p-8 text-center text-sm">
              No rows match these filters.
            </p>
          ) : (
            <>
              {chart !== "table" && (
                <div className="border-border bg-surface h-80 overflow-hidden rounded-lg border p-2 sm:h-96">
                  <ExplorerChart
                    type={chart}
                    rows={rows}
                    xKey={xKey}
                    yKey={yKey}
                    colorKey={colorKey}
                    xNumeric={def.numeric.includes(xKey)}
                  />
                </div>
              )}

              <div className="border-border mt-4 max-h-[480px] overflow-auto rounded-lg border">
                <table className="w-full text-xs">
                  <thead className="bg-surface sticky top-0">
                    <tr>
                      {columns.map((c) => (
                        <th
                          key={c}
                          className="text-muted border-border border-b px-3 py-2 text-left font-medium whitespace-nowrap"
                        >
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr
                        key={i}
                        className="border-border odd:bg-surface border-t"
                      >
                        {columns.map((c) => (
                          <td
                            key={c}
                            className="px-3 py-1.5 whitespace-nowrap tabular-nums"
                          >
                            {formatCell(r[c])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}
    </main>
  );
}
