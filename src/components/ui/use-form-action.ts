'use client';

import { startTransition, useActionState, type FormEvent } from 'react';
import type { ActionResult } from '@/lib/action-result';

type Action = (previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;

/**
 * useActionState for forms whose input must survive an error. React clears a form after its
 * action, so the submit is dispatched by hand; without JavaScript the action attribute posts it.
 */
export function useFormAction(action: Action) {
  const [state, dispatch, pending] = useActionState(action, null);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => dispatch(formData));
  }

  return {
    failure: state && !state.ok ? state : null,
    saved: state?.ok === true && !pending,
    pending,
    formProps: { action: dispatch, onSubmit, noValidate: true },
  };
}
