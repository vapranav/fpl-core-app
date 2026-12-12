import type { Metadata } from "next";
import { ExpectedVsActual } from "@/components/expected-vs-actual";

export const metadata: Metadata = {
  title: "xP vs Actual · FPL Core",
  description:
    "Your team's expected points before each gameweek kicked off, against the points it scored",
};

export default function ExpectedPage() {
  return (
    <main className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
      <header>
        <h1 className="font-display text-3xl font-bold tracking-tight">
          Expected vs actual
        </h1>
        <p className="text-muted text-sm">
          Your team&apos;s expected points just before each gameweek kicked off,
          against what it actually scored.
        </p>
      </header>
      <ExpectedVsActual />
    </main>
  );
}
