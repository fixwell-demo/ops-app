// Next's built-in 404 page uses inline styles, which the Content-Security-Policy blocks.
export default function NotFound() {
  return (
    <main>
      <h1 className="text-3xl font-bold tracking-tight">Page not found</h1>
      <p className="mt-3 text-slate-700">There is nothing at this address.</p>
    </main>
  );
}
