export function PageSkeleton({ variant = "admin" }: { variant?: "admin" | "patient" }) {
  if (variant === "patient") {
    return (
      <div role="status" aria-busy="true" className="min-h-screen bg-background">
        <span className="sr-only">Loading page…</span>
        <header className="border-b bg-card">
          <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-5 sm:px-8">
            <div className="ui-skeleton h-5 w-36 rounded-md" />
            <div className="flex items-center gap-2">
              <div className="ui-skeleton h-8 w-20 rounded-lg" />
              <div className="ui-skeleton h-8 w-20 rounded-lg" />
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-5xl space-y-6 px-5 py-7 sm:px-8 sm:py-8">
          <div className="space-y-2.5">
            <div className="ui-skeleton h-3 w-28 rounded" />
            <div className="ui-skeleton h-8 w-64 max-w-full rounded-md" />
            <div className="ui-skeleton h-4 w-96 max-w-full rounded" />
          </div>
          <div className="ui-panel space-y-4">
            <div className="ui-skeleton h-5 w-44 rounded" />
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="ui-skeleton h-20 rounded-lg" />
              <div className="ui-skeleton h-20 rounded-lg" />
            </div>
            <div className="ui-skeleton h-10 w-40 rounded-lg" />
          </div>
        </main>
      </div>
    );
  }

  return (
    <div role="status" aria-busy="true" className="min-h-screen bg-background">
      <span className="sr-only">Loading workspace…</span>
      <header className="border-b bg-card">
        <div className="mx-auto flex h-16 max-w-[1500px] items-center justify-between gap-4 px-5 sm:px-8">
          <div className="ui-skeleton h-5 w-40 rounded-md" />
          <div className="ui-skeleton h-9 w-24 rounded-lg" />
        </div>
        <div className="mx-auto flex max-w-[1500px] gap-4 overflow-hidden px-5 py-3 sm:px-8">
          <div className="ui-skeleton h-4 w-20 rounded" />
          <div className="ui-skeleton h-4 w-20 rounded" />
          <div className="ui-skeleton h-4 w-24 rounded" />
          <div className="ui-skeleton h-4 w-28 rounded" />
          <div className="ui-skeleton h-4 w-20 rounded" />
        </div>
      </header>
      <main className="mx-auto max-w-[1500px] space-y-6 px-5 py-7 sm:px-8 sm:py-8">
        <div className="space-y-2.5">
          <div className="ui-skeleton h-3 w-32 rounded" />
          <div className="ui-skeleton h-8 w-56 max-w-full rounded-md" />
          <div className="ui-skeleton h-4 w-80 max-w-full rounded" />
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <div className="ui-panel space-y-3">
            <div className="ui-skeleton h-4 w-32 rounded" />
            <div className="ui-skeleton h-7 w-24 rounded" />
            <div className="ui-skeleton h-3 w-48 max-w-full rounded" />
          </div>
          <div className="ui-panel space-y-3">
            <div className="ui-skeleton h-4 w-36 rounded" />
            <div className="ui-skeleton h-7 w-20 rounded" />
            <div className="ui-skeleton h-3 w-44 max-w-full rounded" />
          </div>
          <div className="ui-panel space-y-3 md:col-span-2 xl:col-span-1">
            <div className="ui-skeleton h-4 w-28 rounded" />
            <div className="ui-skeleton h-7 w-32 rounded" />
            <div className="ui-skeleton h-3 w-52 max-w-full rounded" />
          </div>
        </div>
        <div className="ui-panel space-y-3">
          <div className="ui-skeleton h-5 w-44 rounded" />
          <div className="ui-skeleton h-14 w-full rounded-lg" />
          <div className="ui-skeleton h-14 w-full rounded-lg" />
        </div>
      </main>
    </div>
  );
}
