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

export type ChartType = "scatter" | "bar" | "line";

export type Row = Record<string, string | number | boolean | null>;

const TOOLTIP = {
  contentStyle: {
    background: "var(--color-surface)",
    border: "1px solid var(--color-border)",
    borderRadius: "0.375rem",
    color: "var(--color-foreground)",
    fontSize: 12,
  },
  labelStyle: { color: "var(--color-foreground)" },
  itemStyle: { color: "var(--color-muted)" },
};

const TICK = { fill: "var(--color-muted)", fontSize: 12 };
const AXIS_PROPS = { tick: TICK, stroke: "var(--color-border)" };

function xLabel(value: string) {
  return {
    value,
    position: "insideBottom" as const,
    offset: -4,
    fill: "var(--color-muted)",
    fontSize: 12,
  };
}

function yLabel(value: string) {
  return {
    value,
    angle: -90,
    position: "insideLeft" as const,
    offset: 8,
    fill: "var(--color-muted)",
    fontSize: 12,
  };
}

const groupName = (v: unknown) => String(v ?? "–");

/** Pivot rows to wide format so each color-by group becomes its own series. */
function pivot(
  rows: Row[],
  xKey: string,
  yKey: string,
  colorKey: string | null,
): { data: Row[]; groups: string[] } {
  if (!colorKey) return { data: rows, groups: [yKey] };
  const groups = [...new Set(rows.map((r) => groupName(r[colorKey])))];
  const byX = new Map<string, Row>();
  for (const r of rows) {
    const key = groupName(r[xKey]);
    let wide = byX.get(key);
    if (!wide) byX.set(key, (wide = { [xKey]: r[xKey] }));
    wide[groupName(r[colorKey])] = r[yKey];
  }
  return { data: [...byX.values()], groups };
}

const color = (i: number) => SERIES_COLORS[i % SERIES_COLORS.length];

/**
 * Recharts renderer for the explorer. Loaded via next/dynamic with
 * ssr:false so recharts stays out of the main bundle and never touches SSR.
 */
export default function ExplorerChart({
  type,
  rows,
  xKey,
  yKey,
  colorKey,
  xNumeric,
}: {
  type: ChartType;
  rows: Row[];
  xKey: string;
  yKey: string;
  colorKey: string | null;
  xNumeric: boolean;
}) {
  const margin = { top: 8, right: 16, bottom: 48, left: 8 };

  if (type === "scatter") {
    const ck = colorKey ?? "";
    const groups = colorKey
      ? [...new Set(rows.map((r) => groupName(r[ck])))]
      : [null];
    return (
      <ResponsiveContainer width="100%" height="100%">
        <ScatterChart margin={margin}>
          <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" />
          <XAxis
            dataKey={xKey}
            type={xNumeric ? "number" : "category"}
            domain={xNumeric ? ["auto", "auto"] : undefined}
            label={xLabel(xKey)}
            {...AXIS_PROPS}
          />
          <YAxis
            dataKey={yKey}
            type="number"
            label={yLabel(yKey)}
            {...AXIS_PROPS}
          />
          <Tooltip cursor={{ strokeDasharray: "3 3" }} {...TOOLTIP} />
          {colorKey && (
            <Legend wrapperStyle={{ fontSize: 12, paddingTop: 20 }} />
          )}
          {groups.map((g, i) => (
            <Scatter
              key={g ?? yKey}
              name={g ?? yKey}
              data={
                g === null ? rows : rows.filter((r) => groupName(r[ck]) === g)
              }
              fill={color(i)}
              fillOpacity={0.85}
            />
          ))}
        </ScatterChart>
      </ResponsiveContainer>
    );
  }

  const { data, groups } = pivot(rows, xKey, yKey, colorKey);

  if (type === "bar") {
    return (
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={margin}>
          <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" />
          <XAxis dataKey={xKey} label={xLabel(xKey)} {...AXIS_PROPS} />
          <YAxis label={yLabel(yKey)} {...AXIS_PROPS} />
          <Tooltip
            cursor={{ fill: "var(--color-border)", fillOpacity: 0.25 }}
            {...TOOLTIP}
          />
          {colorKey && (
            <Legend wrapperStyle={{ fontSize: 12, paddingTop: 20 }} />
          )}
          {groups.map((g, i) => (
            <Bar key={g} dataKey={g} name={g} fill={color(i)} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    );
  }

  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={margin}>
        <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" />
        <XAxis dataKey={xKey} label={xLabel(xKey)} {...AXIS_PROPS} />
        <YAxis label={yLabel(yKey)} {...AXIS_PROPS} />
        <Tooltip {...TOOLTIP} />
        {colorKey && <Legend wrapperStyle={{ fontSize: 12, paddingTop: 20 }} />}
        {groups.map((g, i) => (
          <Line
            key={g}
            type="monotone"
            dataKey={g}
            name={g}
            stroke={color(i)}
            strokeWidth={2}
            dot={{ r: 2 }}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}
