import { useId, type ComponentProps, type ReactNode } from 'react';

type Shared = { label: string; name: string; error?: string[]; hint?: string };

type FieldProps = Shared &
  (
    | ({ as?: 'input' } & ComponentProps<'input'>)
    | ({ as: 'select'; children: ReactNode } & ComponentProps<'select'>)
    | ({ as: 'textarea' } & ComponentProps<'textarea'>)
  );

const CONTROL =
  'mt-1 block min-h-11 w-full rounded-md border border-slate-400 bg-white px-3 py-2 text-base text-slate-900 aria-invalid:border-red-700';

/** `as` picks the element and is not an attribute of it. */
function withoutAs<T extends { as?: string }>(props: T): Omit<T, 'as'> {
  const rest = { ...props };
  delete rest.as;
  return rest;
}

export function Field({ label, error, hint, ...props }: FieldProps) {
  const generated = useId();
  const id = props.id ?? generated;
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const invalid = error !== undefined && error.length > 0;
  const control = {
    id,
    className: `${CONTROL} ${props.className ?? ''}`,
    'aria-invalid': invalid || undefined,
    'aria-describedby': [hint && hintId, invalid && errorId].filter(Boolean).join(' ') || undefined,
  };

  function renderControl() {
    if (props.as === 'select') return <select {...withoutAs(props)} {...control} />;
    if (props.as === 'textarea') return <textarea rows={4} {...withoutAs(props)} {...control} />;
    return <input {...withoutAs(props)} {...control} />;
  }

  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-slate-800">
        {label}
      </label>
      {renderControl()}
      {hint && (
        <p id={hintId} className="mt-1 text-sm text-slate-600">
          {hint}
        </p>
      )}
      {invalid && (
        <p id={errorId} className="mt-1 text-sm text-red-700">
          {error.join(' ')}
        </p>
      )}
    </div>
  );
}
