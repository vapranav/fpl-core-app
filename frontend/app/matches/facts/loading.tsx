export default function LoadingMatchFacts() {
  return (
    <main className="mx-auto w-full max-w-3xl space-y-5 p-4 sm:p-6">
      <p className="text-muted text-sm" role="status">
        Loading match facts…
      </p>
      <div className="bg-surface border-border h-52 animate-pulse rounded-lg border" />
      <div className="bg-surface border-border h-96 animate-pulse rounded-lg border" />
    </main>
  );
}
