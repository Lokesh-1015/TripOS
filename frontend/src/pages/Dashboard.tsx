import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, Compass, FileText, Images, ListTodo, Plus, Receipt } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { buttonVariants, Button } from "@/components/ui/button";
import { Avatar, AvatarStack, BudgetBar, EmptyState, StatusBadge } from "@/components/common";
import { TripCard } from "@/components/TripCard";
import { Invitations } from "@/components/Invitations";
import { useApp } from "@/lib/store";
import { ago, balances, daysUntil, fmtDate, fmtRange, moneyWhole, todayIndex, todayISO, totalSpent, tripDays, tripStatus } from "@/lib/format";
import { sumAcross, useExchangeRates } from "@/lib/rates";
import { cn } from "@/lib/utils";
import { tidyEvents } from "@/lib/activity";

export default function Dashboard() {
  const { user, trips, notifications } = useApp((s) => s);
  const navigate = useNavigate();
  const active = trips.filter((t) => !t.archived);
  const upcoming = active.filter((t) => tripStatus(t) === "upcoming").sort((a, b) => a.startDate.localeCompare(b.startDate));
  const ongoing = active.filter((t) => tripStatus(t) === "ongoing");
  const recent = active.filter((t) => tripStatus(t) === "completed").sort((a, b) => b.endDate.localeCompare(a.endDate));
  const next = ongoing[0] ?? upcoming[0];
  const today = todayISO();

  // Home is a summary: each area shows its headline and links to its own page for the details.
  const myOpen = active.flatMap((t) => t.tasks.filter((k) => k.assignee === user.id && !k.done));
  const myTaskCount = active.reduce((n, t) => n + t.tasks.filter((k) => k.assignee === user.id).length, 0);
  const overdue = myOpen.filter((k) => k.due && k.due < today).length;
  const nextDue = [...myOpen].filter((k) => k.due && k.due >= today).sort((a, b) => a.due.localeCompare(b.due))[0];
  const expenseCount = active.reduce((n, t) => n + t.expenses.length, 0);
  const home = useApp((s) => s.settings.currency);
  const bal = active.map((t) => ({ amount: balances(t.members, t.expenses, t.settlements)[user.id] ?? 0, currency: t.currency }));
  const owe = bal.filter((b) => b.amount < -0.009);
  const owed = bal.filter((b) => b.amount > 0.009);
  // Rates are only fetched when a balance is in another currency and needs converting.
  const { data: rates } = useExchangeRates(undefined, { enabled: [...owe, ...owed].some((b) => b.currency !== home) });
  const photoCount = active.reduce((n, t) => n + t.photos.length, 0);
  const docCount = active.reduce((n, t) => n + t.documents.length, 0);
  const events = active
    .flatMap((t) => tidyEvents(t.events, (id) => t.members.find((m) => m.id === id)?.name, user.id).map((e) => ({ ...e, trip: t })))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 4);
  const people = Object.fromEntries(trips.flatMap((t) => t.members).map((m) => [m.id, m]));
  const otherTrips = [...ongoing, ...upcoming, ...recent].filter((t) => t.id !== next?.id).slice(0, 4);
  const hour = new Date().getHours();
  const greet = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  return (
    <div className="grid grid-cols-1 gap-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm text-ink-muted">{fmtDate(today, "EEEE, dd MMMM")}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-[28px]" data-testid="dashboard-welcome">{greet}, {user.name.split(" ")[0]}</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/app/explore" className={cn(buttonVariants({ variant: "outline" }), "h-10 rounded-xl")} data-testid="dashboard-explore-button"><Compass className="size-4" /> Explore</Link>
          <Link to="/app/trips/new" className={cn(buttonVariants(), "h-10 rounded-xl")} data-testid="dashboard-create-trip-button"><Plus className="size-4" /> Create trip</Link>
        </div>
      </div>

      {/* Hero: next trip */}
      {next ? (
        <section className="grid overflow-hidden rounded-3xl border border-line bg-card lg:grid-cols-[1.25fr_1fr]" data-testid="dashboard-next-trip">
          <Link to={`/app/trips/${next.id}`} className="group relative min-h-[240px] overflow-hidden">
            <img src={next.cover} alt={next.destination} className="absolute inset-0 size-full object-cover transition-transform duration-700 group-hover:scale-[1.03]" />
            <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 p-6 text-white">
              <StatusBadge status={tripStatus(next)} className="bg-white/95" />
              <h2 className="mt-3 text-2xl font-semibold tracking-tight">{next.name}</h2>
              <p className="mt-1 text-sm text-white/85">{next.destination} · {fmtRange(next.startDate, next.endDate)}</p>
            </div>
          </Link>
          <div className="flex flex-col gap-5 p-6">
            <div className="flex items-baseline gap-2">
              {tripStatus(next) === "ongoing" ? (
                <>
                  <span className="num text-5xl font-semibold tracking-tight text-forest" data-testid="dashboard-today">Day {todayIndex(next) + 1}</span>
                  <span className="text-sm text-ink-muted">of {tripDays(next)}, happening now</span>
                </>
              ) : (
                <>
                  <span className="num text-5xl font-semibold tracking-tight text-forest" data-testid="dashboard-countdown">{Math.max(0, daysUntil(next.startDate))}</span>
                  <span className="text-sm text-ink-muted">days to go</span>
                </>
              )}
            </div>
            <div>
              <div className="mb-1.5 flex justify-between text-xs text-ink-muted">
                <span>Budget used</span>
                <span className="num">{moneyWhole(totalSpent(next), next.currency)} / {moneyWhole(next.budget, next.currency)}</span>
              </div>
              <BudgetBar spent={totalSpent(next)} budget={next.budget} currency={next.currency} testId="dashboard-budget-bar" />
            </div>
            <div className="grid grid-cols-3 gap-3 text-center">
              {[
                ["Tasks left", next.tasks.filter((t) => !t.done).length],
                ["Activities", next.activities.length],
                ["Packed", `${Math.round((next.packing.filter((p) => p.packed).length / Math.max(1, next.packing.length)) * 100)}%`],
              ].map(([l, v]) => (
                <div key={l as string} className="rounded-xl bg-muted/70 px-2 py-3">
                  <p className="num text-lg font-semibold">{v}</p>
                  <p className="text-[11px] text-ink-muted">{l}</p>
                </div>
              ))}
            </div>
            <div className="mt-auto flex items-center justify-between">
              <AvatarStack people={next.members} />
              <Link to={`/app/trips/${next.id}`} className="inline-flex items-center gap-1 text-sm font-semibold text-forest hover:underline" data-testid="dashboard-open-next-trip">Open workspace <ArrowRight className="size-4" /></Link>
            </div>
          </div>
        </section>
      ) : (
        <EmptyState icon={Compass} title="No upcoming trips" body="Start planning your next adventure with your crew." action={<Button onClick={() => navigate("/app/trips/new")} data-testid="dashboard-empty-create">Create a trip</Button>} />
      )}

      <Invitations testId="dashboard-invitations" prefix="dashboard" />

      <section data-testid="dashboard-summary" aria-label="At a glance">
        <h2 className="mb-3 text-base font-semibold">At a glance</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <SummaryTile
            to="/app/expenses" icon={Receipt} label="Expenses" testId="dashboard-summary-expenses"
            value={owe.length ? sumAcross(owe.map((b) => ({ ...b, amount: -b.amount })), home, rates).text : owed.length ? sumAcross(owed, home, rates).text : expenseCount ? "Settled up" : "None yet"}
            hint={owe.length ? "You owe in total" : owed.length ? "You're owed in total" : expenseCount ? `${expenseCount} logged` : "Logged expenses show here"}
            tone={owe.length ? "owe" : owed.length ? "owed" : undefined}
          />
          <SummaryTile
            to="/app/tasks" icon={ListTodo} label="Your tasks" testId="dashboard-summary-tasks"
            value={myOpen.length ? `${myOpen.length} open` : myTaskCount ? "All done" : "No tasks yet"}
            hint={overdue ? `${overdue} overdue` : nextDue ? `Next due ${fmtDate(nextDue.due, "dd MMM")}` : myTaskCount ? "Nothing waiting on you" : "Add one from a trip"}
            tone={overdue ? "owe" : undefined}
          />
          <SummaryTile to="/app/memories" icon={Images} label="Memories" testId="dashboard-summary-memories" value={photoCount ? `${photoCount} photo${photoCount === 1 ? "" : "s"}` : "None yet"} hint="Across your trips" />
          <SummaryTile to="/app/documents" icon={FileText} label="Documents" testId="dashboard-summary-documents" value={docCount ? `${docCount} file${docCount === 1 ? "" : "s"}` : "None yet"} hint="Tickets, bookings and IDs" />
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.6fr_1fr]">
        {/* Trips */}
        <section className="min-w-0">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-semibold">Your trips</h2>
            <Link to="/app/trips" className="text-sm font-medium text-forest hover:underline" data-testid="dashboard-all-trips-link">View all</Link>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {otherTrips.map((t) => <TripCard key={t.id} trip={t} />)}
          </div>
          {otherTrips.length === 0 && <p className="rounded-2xl border border-dashed border-line px-5 py-8 text-center text-sm text-ink-muted" data-testid="dashboard-trips-empty">{next ? "Your other trips will show up here." : "Trips you create or join will show up here."}</p>}
        </section>

        {/* Activity */}
        <section className="min-w-0 self-start rounded-2xl border border-line bg-card" data-testid="dashboard-recent-activity">
          <h2 className="border-b px-5 py-4 text-base font-semibold">Recent activity</h2>
          {events.length === 0 && <p className="px-5 py-8 text-center text-sm text-ink-muted" data-testid="dashboard-activity-empty">Nothing yet. Your crew's updates will appear here.</p>}
          <ul className={cn("grid grid-cols-1 gap-4", events.length > 0 && "p-5")}>
            {events.map((e) => (
              <li key={e.id}>
                <Link to={`/app/trips/${e.trip.id}`} className="flex min-w-0 gap-3 rounded-lg hover:bg-muted/40">
                  <Avatar person={people[e.actorId]} size={28} ring={false} />
                  <p className="min-w-0 flex-1 text-[13px] leading-snug">
                    <b className="font-semibold">{e.actorId === user.id ? "You" : people[e.actorId]?.name.split(" ")[0]}</b> {e.text}
                    <span className="block truncate text-xs text-ink-muted">{e.trip.name} · {ago(e.at)}</span>
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

/** One area of the home page in a single line, linking to its own page for the details. */
function SummaryTile({ to, icon: Icon, label, value, hint, tone, testId }: { to: string; icon: LucideIcon; label: string; value: string; hint: string; tone?: "owe" | "owed"; testId: string }) {
  return (
    <Link to={to} className="group flex min-w-0 flex-col gap-2 rounded-2xl border border-line bg-card p-4 transition-[border-color,transform] duration-150 hover:-translate-y-0.5 hover:border-forest/30" data-testid={testId}>
      <span className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 text-xs font-medium text-ink-muted"><span className="grid size-7 shrink-0 place-items-center rounded-lg bg-sage text-forest"><Icon className="size-3.5" /></span><span className="truncate">{label}</span></span>
        <ArrowRight className="size-4 shrink-0 text-ink-muted transition-transform group-hover:translate-x-0.5" />
      </span>
      <span className={cn("num break-words text-lg font-semibold", tone === "owe" ? "text-[#C2462F]" : tone === "owed" ? "text-[#1E7B58]" : "text-ink")}>{value}</span>
      <span className="text-xs text-ink-muted">{hint}</span>
    </Link>
  );
}
