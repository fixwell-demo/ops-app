import Link from 'next/link';
import { Suspense } from 'react';
import { Card } from '@/components/ui/card';
import { DetailList } from '@/components/ui/detail-list';
import type { Database } from '@/lib/database.types';
import { formatDate, formatMoney } from '@/lib/format';
import { checkoutSession } from '@/lib/stripe/checkout';
import { createStripe } from '@/lib/stripe/client';
import { stripeConfig, type StripeConfig } from '@/lib/stripe/config';
import type { DepositRow } from './database';
import { CancelForm, ReleaseForm, RequestForm } from './forms';
import { isRefunded, splitDeposits, statusLabel } from './view';

type Job = Pick<Database['public']['Tables']['jobs']['Row'], 'id' | 'status'>;

type Props = {
  job: Job;
  /** Newest first. */
  deposits: DepositRow[];
  subcontractors: { id: string; name: string; stripe_account_id: string | null }[];
  canManage: boolean;
};

const LINK =
  'inline-flex min-h-11 w-full items-center justify-center rounded-md border px-4 text-sm font-semibold sm:w-auto';

/** The link and the cancel button of a deposit that waits for its payment. */
async function Waiting({
  deposit,
  config,
  canManage,
}: {
  deposit: DepositRow;
  config: StripeConfig;
  canManage: boolean;
}) {
  const lookup = await checkoutSession(createStripe(config), config, deposit);
  const session = lookup.kind === 'session' ? lookup.session : null;
  if (lookup.kind === 'stale') {
    return (
      <div className="space-y-3">
        <p>This request is more than a day old. It will be closed automatically.</p>
        {canManage && <CancelForm depositId={deposit.id} />}
      </div>
    );
  }
  if (session?.status === 'complete') {
    return <p>Waiting for the payment provider to confirm.</p>;
  }
  return (
    <div className="space-y-3">
      {session?.status === 'expired' && (
        <p>Cancelling… The deposit changes when the payment provider confirms.</p>
      )}
      {session?.status === 'open' && session.url && (
        <a
          href={session.url}
          target="_blank"
          rel="noopener noreferrer"
          className={`${LINK} border-accent bg-accent text-white hover:bg-teal-900`}
        >
          Open the payment page
        </a>
      )}
      {!session && (
        <>
          <p className="text-sm text-slate-700">
            The payment page is not available right now. A request can be closed 24 hours and 5
            minutes after it was made.
          </p>
          <Link
            href={`/jobs/${deposit.job_id}`}
            className={`${LINK} border-slate-300 bg-white text-slate-800 hover:bg-slate-100`}
          >
            Try again
          </Link>
        </>
      )}
      {canManage && <CancelForm depositId={deposit.id} />}
    </div>
  );
}

export function DepositPanel({ job, deposits, subcontractors, canManage }: Props) {
  const config = stripeConfig();
  const { current, history, inProgress } = splitDeposits(deposits);
  const nameOf = (id: string) =>
    subcontractors.find((one) => one.id === id)?.name ?? 'Former subcontractor';
  const money = (minor: number, deposit: DepositRow) => formatMoney(minor, deposit.currency);

  return (
    <Card className="space-y-4">
      <h2 className="text-lg font-semibold">Deposit</h2>
      {!config && <p>Payments are not connected in this demo yet.</p>}
      {current.map((deposit) => (
        <div key={deposit.id} className="space-y-3">
          <DetailList
            items={[
              ['Status', statusLabel(deposit)],
              ['Amount', money(deposit.amount_minor, deposit)],
              ['Platform fee', money(deposit.fee_minor, deposit)],
              ['Subcontractor receives', money(deposit.amount_minor - deposit.fee_minor, deposit)],
              ['Subcontractor', nameOf(deposit.subcontractor_id)],
            ]}
          />
          {!isRefunded(deposit) && (
            <>
              {config && deposit.status === 'pending' && (
                // The answer of Stripe can take seconds: the page does not wait for it.
                <Suspense
                  fallback={<p className="text-sm text-slate-700">Loading the payment link…</p>}
                >
                  <Waiting deposit={deposit} config={config} canManage={canManage} />
                </Suspense>
              )}
              {deposit.status === 'paid' && job.status !== 'done' && (
                <p className="text-sm text-slate-700">
                  The payout can be released when the job is done.
                </p>
              )}
              {deposit.status === 'released' && (
                <p className="text-sm text-slate-700">
                  It shows as paid out once the payment provider confirms.
                  {canManage && ' If the payout did not go through, release it again.'}
                </p>
              )}
              {config &&
                canManage &&
                ((deposit.status === 'paid' && job.status === 'done') ||
                  deposit.status === 'released') && <ReleaseForm depositId={deposit.id} />}
            </>
          )}
        </div>
      ))}
      {current.length === 0 && config && <p className="text-slate-600">No deposit yet.</p>}
      {config && canManage && !inProgress && job.status !== 'cancelled' && (
        <RequestForm
          jobId={job.id}
          subcontractors={subcontractors.map(({ id, name, stripe_account_id }) => ({
            id,
            name,
            // The account id stays on the server.
            hasAccount: stripe_account_id !== null,
          }))}
        />
      )}
      {history.length > 0 && (
        <div>
          <h3 className="font-semibold">Earlier deposits</h3>
          <ul className="divide-y divide-slate-200">
            {history.map((deposit) => (
              <li key={deposit.id} className="py-2 text-sm break-words text-slate-700">
                {money(deposit.amount_minor, deposit)} · {nameOf(deposit.subcontractor_id)} ·{' '}
                {statusLabel(deposit)} · {formatDate(deposit.created_at)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
