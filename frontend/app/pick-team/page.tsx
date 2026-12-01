import type { Metadata } from "next";
import { PickTeam } from "@/components/pick-team";

export const metadata: Metadata = {
  title: "Pick Team · FPL Core",
  description: "Choose your starting XI, bench order and captain",
};

export default function PickTeamPage() {
  return (
    <main className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
      <header>
        <h1 className="font-display text-3xl font-bold tracking-tight">
          Pick Team
        </h1>
        <p className="text-muted text-sm">
          Set your starting XI, bench order and captain for the next deadline.
        </p>
      </header>
      <PickTeam />
    </main>
  );
}
