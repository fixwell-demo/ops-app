/**
 * Text somebody else wrote (a customer, a draft, a note), as text: nothing in it becomes an
 * element or a link.
 */
export function TextBlock({ text }: { text: string }) {
  return (
    <p className="mt-2 rounded-md border border-slate-200 bg-slate-50 p-3 whitespace-pre-wrap wrap-anywhere">
      {text}
    </p>
  );
}
