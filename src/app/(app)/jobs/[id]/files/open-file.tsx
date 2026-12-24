'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { getJobFileUrl } from './actions';

/** How long the link stays on the page: as long as it works. */
const LINK_MS = 60_000;

/** Asks for a signed link when pressed, so that none exists before somebody wants the file. */
export function OpenFile({ id, name }: { id: string; name: string }) {
  const [pending, setPending] = useState(false);
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!url) return;
    const timer = setTimeout(() => setUrl(undefined), LINK_MS);
    return () => clearTimeout(timer);
  }, [url]);

  async function open() {
    setPending(true);
    setUrl(undefined);
    setError(undefined);
    const form = new FormData();
    form.set('id', id);
    try {
      const result = await getJobFileUrl(null, form);
      if (result.ok) {
        setUrl(result.url);
        window.open(result.url, '_blank', 'noopener,noreferrer');
      } else {
        setError(result.error);
      }
    } catch {
      setError('Something went wrong. Please try again.');
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-2">
      <Button variant="secondary" disabled={pending} onClick={open} aria-label={`Open ${name}`}>
        Open
      </Button>
      <FormMessage error={error} />
      {/* For browsers that block a window opened after waiting for the server. */}
      {url && (
        <p className="text-sm">
          Nothing opened?{' '}
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-accent underline"
          >
            Open the file
          </a>
        </p>
      )}
    </div>
  );
}
