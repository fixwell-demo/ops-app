'use client';

import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { boardRetry } from './retry';

/** For the board alone, so the shell stays. A retry that succeeds brings the board back. */
export default function BoardError({ retry }: { retry: () => void }) {
  useEffect(() => {
    const timer = setTimeout(retry, boardRetry.next());
    return () => clearTimeout(timer);
  }, [retry]);

  return (
    <div role="alert">
      <h1 className="text-2xl font-bold tracking-tight">Board</h1>
      <p className="mt-2 mb-4 text-slate-700">The board could not be loaded. Retrying…</p>
      <Button type="button" variant="secondary" onClick={() => retry()}>
        Try again
      </Button>
    </div>
  );
}
