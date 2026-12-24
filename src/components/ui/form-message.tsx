/** The outcome of a form as a whole; field errors are shown by the fields. */
export function FormMessage({ error, saved }: { error?: string; saved?: boolean }) {
  if (error) {
    return (
      <p
        role="alert"
        className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800"
      >
        {error}
      </p>
    );
  }
  // Always present, so that screen readers announce the text when it appears.
  return (
    <p role="status" className="text-sm font-medium text-emerald-800 empty:hidden">
      {saved ? 'Saved.' : ''}
    </p>
  );
}
