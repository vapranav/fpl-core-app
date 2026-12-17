/** SQL generation for the Explorer: controls in, one query string out. The
 * generated SQL is shown to the user verbatim, so keep it readable. */

export type ChartType = "scatter" | "bar" | "line" | "table";
export type FilterOp = "eq" | "ne" | "gt" | "gte" | "lt" | "lte";
export type AggFn = "avg" | "sum" | "min" | "max" | "count";

export interface FilterRow {
  field: string;
  op: FilterOp;
  value: string;
}

export interface Column {
  name: string;
  /** DuckDB type as reported by DESCRIBE, e.g. BIGINT, DOUBLE, VARCHAR, DATE */
  type: string;
}

export const SQL_OPS: Record<FilterOp, string> = {
  eq: "=",
  ne: "!=",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
};

const NUMERIC = /INT|DOUBLE|FLOAT|REAL|DECIMAL|NUMERIC/i;
const STRING = /VARCHAR|TEXT|STRING/i;

export const isNumeric = (t: string) => NUMERIC.test(t);
export const isString = (t: string) => STRING.test(t);

/** Quote an identifier; column names come from our own schema but stay safe. */
const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Single-quote a string literal. */
const str = (value: string) => `'${value.replace(/'/g, "''")}'`;

function filterClauses(filters: FilterRow[], columns: Column[]): string[] {
  const numericByName = new Map(
    columns.filter((c) => isNumeric(c.type)).map((c) => [c.name, true]),
  );
  const out: string[] = [];
  for (const f of filters) {
    if (!f.field || f.value.trim() === "") continue;
    const raw = f.value.trim();
    const literal =
      numericByName.has(f.field) && !Number.isNaN(Number(raw)) ? raw : str(raw);
    out.push(`${ident(f.field)} ${SQL_OPS[f.op]} ${literal}`);
  }
  return out;
}

function where(clauses: string[]): string {
  return clauses.length ? `\nWHERE ${clauses.join("\n  AND ")}` : "";
}

export function buildSql(opts: {
  chart: ChartType;
  x: string;
  y: string;
  color: string;
  filters: FilterRow[];
  columns: Column[];
  aggregate: boolean;
  agg: AggFn;
}): string {
  const { chart, x, y, color, filters, columns, aggregate, agg } = opts;
  const clauses = filterClauses(filters, columns);

  if (chart === "table") {
    return `SELECT *\nFROM data${where(clauses)}\nLIMIT 5000`;
  }

  clauses.push(`${ident(x)} IS NOT NULL`, `${ident(y)} IS NOT NULL`);

  if (chart === "bar" && aggregate) {
    const expr =
      agg === "count"
        ? `COUNT(${ident(y)})`
        : `${agg.toUpperCase()}(${ident(y)})`;
    return (
      `SELECT ${ident(x)} AS x, ${expr} AS y, COUNT(*) AS n\nFROM data` +
      where(clauses) +
      `\nGROUP BY ${ident(x)}\nORDER BY y DESC\nLIMIT 40`
    );
  }

  const cols = [`${ident(x)} AS x`, `${ident(y)} AS y`];
  if ((chart === "scatter" || chart === "line") && color) {
    cols.push(`${ident(color)} AS color`);
  }
  const order = chart === "line" || chart === "bar" ? `\nORDER BY x` : "";
  return `SELECT ${cols.join(", ")}\nFROM data${where(clauses)}${order}\nLIMIT 5000`;
}

export function countSql(filters: FilterRow[], columns: Column[]): string {
  return `SELECT COUNT(*) AS n\nFROM data${where(filterClauses(filters, columns))}`;
}
