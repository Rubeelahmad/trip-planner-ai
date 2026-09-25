export default function ResultsSkeleton() {
  return (
    <div className="space-y-4 animate-pulse">
      <div className="h-16 rounded-2xl border border-border bg-surface" />
      <div className="h-40 rounded-2xl border border-border bg-surface" />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="h-48 rounded-2xl border border-border bg-surface" />
        <div className="h-48 rounded-2xl border border-border bg-surface" />
      </div>
      <div className="h-32 rounded-2xl border border-border bg-surface" />
    </div>
  );
}
