'use client';

import type { RealtimeChannel } from '@supabase/supabase-js';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import {
  createHighlights,
  createRefreshScheduler,
  createStatusHandler,
  type LiveState,
} from '@/lib/realtime/refresh-scheduler';
import { JOB_CHANGED_EVENT, parseJobChange } from '@/lib/realtime/topics';
import { createClient } from '@/lib/supabase/client';
import { ChangedJobsContext } from './board-card';

const STATUS: Record<LiveState, { text: string; dot: string }> = {
  connecting: { text: 'Connecting…', dot: 'bg-slate-400' },
  live: { text: 'Live', dot: 'bg-emerald-600' },
  reconnecting: { text: 'Reconnecting…', dot: 'bg-amber-500' },
  unavailable: { text: 'Live updates unavailable', dot: 'bg-red-600' },
};

/**
 * Listens on the company's job channel and has the server render the board again. A message
 * is only a signal: what is shown always comes from the server, under row-level security.
 */
export function LiveBoard({ topic, children }: { topic: string; children: ReactNode }) {
  const router = useRouter();
  const [state, setState] = useState<LiveState>('connecting');
  const [messages, setMessages] = useState(0);
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const supabase = createClient();
    const scheduler = createRefreshScheduler(() => router.refresh());
    const highlights = createHighlights(setChanged);
    const handleStatus = createStatusHandler({
      onState: setState,
      onLive: scheduler.schedule,
    });
    let channel: RealtimeChannel | undefined;
    let disposed = false;

    async function connect() {
      // The client hands out the existing channel of a topic, and one that an earlier visit
      // to the page is still leaving cannot be joined again.
      const stale = supabase.getChannels().find((other) => other.topic === `realtime:${topic}`);
      if (stale) await supabase.removeChannel(stale);
      // Without an argument it takes the session's token, and keeps taking the current one.
      await supabase.realtime.setAuth();
      if (disposed) return;

      channel = supabase.channel(topic, { config: { private: true } });
      channel
        .on('broadcast', { event: JOB_CHANGED_EVENT }, ({ payload }) => {
          const change = parseJobChange(payload);
          if (disposed || !change) return;
          setMessages((count) => count + 1);
          highlights.mark(change.jobId);
          scheduler.schedule();
        })
        .subscribe((status) => {
          if (!disposed) handleStatus(status);
        });
    }

    connect().catch((error: unknown) => {
      console.warn('Live updates failed:', error instanceof Error ? error.message : error);
      if (!disposed) setState('unavailable');
    });

    // A page brought back from the back/forward cache shows what it showed when it was left.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) scheduler.schedule();
    };
    window.addEventListener('pageshow', onPageShow);

    return () => {
      disposed = true;
      window.removeEventListener('pageshow', onPageShow);
      scheduler.dispose();
      highlights.dispose();
      if (channel) void supabase.removeChannel(channel);
    };
  }, [topic, router]);

  return (
    <>
      <p
        aria-live="polite"
        data-testid="live-status"
        data-state={state}
        data-messages={messages}
        className="mb-4 flex items-center gap-2 text-sm text-slate-600"
      >
        <span aria-hidden="true" className={`size-2 rounded-full ${STATUS[state].dot}`} />
        {STATUS[state].text}
      </p>
      <ChangedJobsContext value={changed}>{children}</ChangedJobsContext>
    </>
  );
}
