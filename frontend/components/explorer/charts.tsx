"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { SERIES_COLORS } from "@/components/line-chart";

export type Row = Record<string, string | number | null>;

const GRID = "var(--border)";
const TICK = { fill: "var(--muted)", fontSize: 12 } as const;
const TOOLTIP_STYLE = {
  backgroundColor: "var(--surface)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  color: "var(--foreground)",
  fontSize: 12,
} as const;

function numericValues(rows: Row[], key: string): boolean {
  return rows.every((r) => r[key] === null || typeof r[key] === "number");
}

const fmtTick = (v: unknown) =>
  typeof v === "number"
    ? new Intl.NumberFormat("en-US", { notation: "compact" }).format(v)
    : String(v);

const AXIS_PROPS = { tick: TICK, tickFormatter: fmtTick };

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="border-border bg-surface rounded-lg border p-3">
      <ResponsiveContainer width="100%" height={380}>
        {children as React.ReactElement}
      </ResponsiveContainer>
    </div>
  );
}

/** Rows split by the color-by value into one series per value (top 12 by
 * size, rest merged into "other"). */
function colorGroups(rows: Row[], x: string, y: string, color: string) {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const k = String(r[color] ?? "?");
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, SERIES_COLORS.length)
    .map(([k]) => k);
  const keep = new Set(top);
  const groups = new Map<string, { x: unknown; y: unknown }[]>();
  for (const r of rows) {
    let k = String(r[color] ?? "?");
    if (!keep.has(k)) k = "other";
    const g = groups.get(k) ?? [];
    g.push({ x: r[x], y: r[y] });
    groups.set(k, g);
  }
  return top
    .map((name) => ({ name, points: groups.get(name) ?? [] }))
    .concat(
      groups.has("other")
        ? [{ name: "other", points: groups.get("other")! }]
        : [],
    );
}

export function ExplorerScatter({
  rows,
  color,
}: {
  rows: Row[];
  color: string;
}) {
  const numericX = numericValues(rows, "x");
  const groups = color
    ? colorGroups(rows, "x", "y", "color")
    : [{ name: "y", points: rows }];
  return (
    <Frame>
      <ScatterChart margin={{ top: 8, right: 16, bottom: 24, left: 8 }}>
        <CartesianGrid stroke={GRID} strokeDasharray="3 3" />
        <XAxis
          dataKey="x"
          type={numericX ? "number" : "category"}
          allowDuplicatedCategory={false}
          {...AXIS_PROPS}
        />
        <YAxis dataKey="y" width={56} {...AXIS_PROPS} />
        <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ stroke: GRID }} />
        {color && <Legend wrapperStyle={{ fontSize: 12 }} />}
        {groups.map((g, i) => (
          <Scatter
            key={g.name}
            name={g.name}
            data={g.points}
            fill={
              color ? SERIES_COLORS[i % SERIES_COLORS.length] : "var(--accent)"
            }
            fillOpacity={0.8}
          />
        ))}
      </ScatterChart>
    </Frame>
  );
}

function BarTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { payload: Row }[];
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div style={TOOLTIP_STYLE} className="rounded-lg px-3 py-2 text-xs shadow">
      <div className="font-medium">{label}</div>
      <div>
        {typeof p.y === "number" ? p.y.toLocaleString("en-GB") : String(p.y)}
      </div>
      {typeof p.n === "number" && (
        <div className="text-muted">{p.n.toLocaleString("en-GB")} rows</div>
      )}
    </div>
  );
}

export function ExplorerBar({ rows }: { rows: Row[] }) {
  return (
    <Frame>
      <BarChart data={rows} margin={{ top: 8, right: 16, bottom: 24, left: 8 }}>
        <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
        <XAxis
          dataKey="x"
          interval={rows.length > 20 ? "preserveStartEnd" : 0}
          angle={rows.length > 8 ? -35 : 0}
          textAnchor={rows.length > 8 ? "end" : "middle"}
          height={rows.length > 8 ? 70 : 30}
          {...AXIS_PROPS}
        />
        <YAxis width={56} {...AXIS_PROPS} />
        <Tooltip
          content={<BarTooltip />}
          cursor={{ fill: "var(--border)", fillOpacity: 0.3 }}
        />
        <Bar dataKey="y" fill="var(--accent)" radius={[3, 3, 0, 0]} />
      </BarChart>
    </Frame>
  );
}

export function ExplorerLine({ rows, color }: { rows: Row[]; color: string }) {
  if (!color) {
    return (
      <Frame>
        <LineChart
          data={rows}
          margin={{ top: 8, right: 16, bottom: 24, left: 8 }}
        >
          <CartesianGrid stroke={GRID} strokeDasharray="3 3" />
          <XAxis dataKey="x" {...AXIS_PROPS} />
          <YAxis width={56} {...AXIS_PROPS} />
          <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ stroke: GRID }} />
          <Line
            dataKey="y"
            stroke="var(--accent)"
            strokeWidth={2}
            dot={rows.length <= 60}
            isAnimationActive={false}
          />
        </LineChart>
      </Frame>
    );
  }
  // pivot: one y-key per color value
  const xSeen = new Map<string, Row>();
  const series: string[] = [];
  for (const r of rows) {
    const xv = String(r.x);
    const g = String(r.color ?? "?");
    if (!series.includes(g)) series.push(g);
    const row = xSeen.get(xv) ?? { x: r.x };
    row[g] = r.y;
    xSeen.set(xv, row);
  }
  const data = [...xSeen.values()];
  return (
    <Frame>
      <LineChart
        data={data}
        margin={{ top: 8, right: 16, bottom: 24, left: 8 }}
      >
        <CartesianGrid stroke={GRID} strokeDasharray="3 3" />
        <XAxis dataKey="x" {...AXIS_PROPS} />
        <YAxis width={56} {...AXIS_PROPS} />
        <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ stroke: GRID }} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        {series.map((s, i) => (
          <Line
            key={s}
            dataKey={s}
            stroke={SERIES_COLORS[i % SERIES_COLORS.length]}
            strokeWidth={2}
            dot={data.length <= 60}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </Frame>
  );
}

export function ExplorerTable({
  rows,
  total,
}: {
  rows: Row[];
  total: number | null;
}) {
  const cols = rows.length ? Object.keys(rows[0]) : [];
  const shown = rows.slice(0, 100);
  return (
    <div>
      <div className="border-border bg-surface overflow-x-auto rounded-lg border">
        <table className="w-full text-sm tabular-nums">
          <thead className="bg-background text-left">
            <tr>
              {cols.map((c) => (
                <th key={c} className="px-3 py-2 font-medium whitespace-nowrap">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              <tr
                key={i}
                className="border-border hover:bg-background border-t transition-colors"
              >
                {cols.map((c) => (
                  <td key={c} className="px-3 py-1.5 whitespace-nowrap">
                    {r[c] === null
                      ? "–"
                      : typeof r[c] === "number"
                        ? (r[c] as number).toLocaleString("en-GB")
                        : String(r[c])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-muted mt-2 text-xs">
        showing {shown.length} of{" "}
        {(total ?? rows.length).toLocaleString("en-GB")} rows
        {rows.length === 5000 ? " (query capped at 5000)" : ""}
      </p>
    </div>
  );
}
