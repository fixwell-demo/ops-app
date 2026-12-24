import { Button } from '@/components/ui/button';

const plannedAreas = [
  {
    title: 'Inquiries',
    description: 'Requests from customers, collected in one place and turned into jobs.',
  },
  {
    title: 'Jobs',
    description: 'A board of repair and maintenance work, from booking to completion.',
  },
  {
    title: 'Approvals',
    description: 'Drafted customer replies that a person checks before anything is sent.',
  },
  {
    title: 'Deposits',
    description: 'Customer deposits and subcontractor payouts, using test payments only.',
  },
];

export default function HomePage() {
  return (
    <main>
      <p className="text-sm font-semibold tracking-wide text-accent uppercase">
        Fixwell Home Services
      </p>
      <h1 className="mt-2 text-3xl font-bold tracking-tight">Operations</h1>
      <p className="mt-3 max-w-2xl text-slate-700">
        The back-office app for home repair and maintenance in the town of Northbay. It is being
        built step by step; these are the planned areas.
      </p>
      <div className="mt-5 flex flex-wrap gap-3">
        <Button href="/login">Sign in</Button>
        <Button href="/demo/rls" variant="secondary">
          See tenant isolation checked live
        </Button>
      </div>
      <ul className="mt-8 grid gap-4 sm:grid-cols-2">
        {plannedAreas.map((area) => (
          <li key={area.title} className="rounded-lg border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-semibold">{area.title}</h2>
              <span className="rounded-full border border-accent px-2 py-0.5 text-xs font-medium text-accent">
                Coming
              </span>
            </div>
            <p className="mt-2 text-sm text-slate-600">{area.description}</p>
          </li>
        ))}
      </ul>
    </main>
  );
}
