'use client';

export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <main>
      <h1 className="text-3xl font-bold tracking-tight">Something went wrong</h1>
      <p className="mt-3 text-slate-700">This page could not be shown.</p>
      <button
        type="button"
        onClick={() => retry()}
        className="mt-6 rounded-md bg-accent px-4 py-2 font-medium text-white"
      >
        Try again
      </button>
    </main>
  );
}
