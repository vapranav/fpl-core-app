"use client";

import dynamic from "next/dynamic";

// next/dynamic is the one runtime-selected-module case: the explorer pulls in
// ~1 MB of DuckDB-WASM + recharts, so it must stay out of the shared bundle
// and only load when /explorer is visited (ssr: false — wasm/workers are
// browser-only anyway).
const Explorer = dynamic(() => import("@/components/explorer/explorer"), {
  ssr: false,
  loading: () => (
    <main className="mx-auto max-w-6xl p-4 sm:p-6">
      <p className="text-muted text-sm">Loading the Explorer…</p>
    </main>
  ),
});

export default function ExplorerPage() {
  return <Explorer />;
}
