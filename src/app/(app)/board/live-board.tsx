'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition, type ReactNode } from 'react';
import {
  createLiveConnection,
  type ChannelStatus,
  type LiveState,
} from '@/lib/realtime/connection';
import { createHighlights, createRefreshScheduler } from '@/lib/realtime/refresh-scheduler';
import { JOB_CHANGED_EVENT, parseJobChange } from '@/lib/realtime/topics';
import { createClient } from '@/lib/supabase/client';
import { ChangedJobsContext } from './board-card';
import { boardRetry } from './retry';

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
export function LiveBoard({
  topic,
  supabaseUrl,
  publishableKey,
  children,
}: {
  topic: string;
  // Two strings, not one object: a new object on every render would reconnect the channel.
  supabaseUrl: string;
  publishableKey: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const [state, setState] = useState<LiveState>('connecting');
  const [messages, setMessages] = useState(0);
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());

  // Pending from the call of refresh() until what the server rendered is on the screen.
  const [refreshing, startRefresh] = useTransition();
  const highlightsRef = useRef<ReturnType<typeof createHighlights>>(null);

  useEffect(() => {
    if (!refreshing) highlightsRef.current?.landed();
  }, [refreshing]);

  useEffect(() => {
    // The board is on the screen, so the next failure to load it starts its retries over.
    boardRetry.reset();

    const supabase = createClient({ url: supabaseUrl, publishableKey });
    const highlights = createHighlights(setChanged);
    highlightsRef.current = highlights;
    const scheduler = createRefreshScheduler(() => {
      highlights.requested();
      startRefresh(() => router.refresh());
    });

    async function open(report: (status: ChannelStatus) => void) {
      // The client hands out the existing channel of a topic, and one that is still being
      // left cannot be joined again.
      const stale = supabase.getChannels().find((other) => other.topic === `realtime:${topic}`);
      if (stale) await supabase.removeChannel(stale);
      // Without an argument it takes the session's token, and keeps taking the current one.
      await supabase.realtime.setAuth();

      const channel = supabase.channel(topic, { config: { private: true } });
      channel
        .on('broadcast', { event: JOB_CHANGED_EVENT }, ({ payload }) => {
          const change = parseJobChange(payload);
          if (!change) return;
          setMessages((count) => count + 1);
          highlights.mark(change.jobId);
          scheduler.schedule();
        })
        .subscribe(report);
      return () => void supabase.removeChannel(channel);
    }

    const connection = createLiveConnection({
      open: (report) =>
        open(report).catch((error: unknown) => {
          console.warn('Live updates failed:', error instanceof Error ? error.message : error);
          throw error;
        }),
      onState: setState,
      onLive: scheduler.schedule,
    });
    connection.start();

    // A page brought back from the back/forward cache shows what it showed when it was left.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) scheduler.schedule();
    };
    window.addEventListener('pageshow', onPageShow);

    return () => {
      window.removeEventListener('pageshow', onPageShow);
      connection.dispose();
      scheduler.dispose();
      highlights.dispose();
    };
  }, [topic, router, supabaseUrl, publishableKey]);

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
