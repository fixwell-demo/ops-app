'use client';

import { useEffect } from 'react';

/** Marks the document once client scripts have run, so a CSP that blocks them is detectable. */
export function HydrationMarker() {
  useEffect(() => {
    document.documentElement.dataset.hydrated = 'true';
  }, []);

  return null;
}
