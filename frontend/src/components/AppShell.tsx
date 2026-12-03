import { Suspense, useState } from "react";
import { PageLoading } from "@/components/PageLoading";
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { motion, useReducedMotion } from "motion/react";
import {
  Compass, Flag, Newspaper, Users, FileText, HelpCircle, Home, Images, LogOut, Map as MapIcon, Menu, MoreHorizontal, Plus, Receipt, Search, Settings, CheckSquare, ChevronsUpDown, User,
} from "lucide-react";
import { toast } from "sonner";
import { apiErrorMessage } from "@/lib/api";
import LiveLocationBanner from "@/components/LiveLocationBanner";
import WhatsNewDialog from "@/components/WhatsNewDialog";
import { actions, useApp } from "@/lib/store";
import { Avatar, Logo } from "@/components/common";
import { NotificationsBell } from "@/components/Notifications";
import { useOwnProfile } from "@/lib/social";
import TermsDialog from "@/components/TermsDialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { buttonVariants } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { AppSkeleton } from "@/components/PageLoading";
import { GlobalSearch } from "@/components/GlobalSearch";

const NAV = [
  { to: "/app", label: "Overview", icon: Home, end: true },
  { to: "/app/trips", label: "My Trips", icon: MapIcon },
  { to: "/app/explore", label: "Explore", icon: Compass },
  { to: "/app/feed", label: "Feed", icon: Newspaper },
  { to: "/app/people", label: "People", icon: Users },
  { to: "/app/expenses", label: "Expenses", icon: Receipt },
  { to: "/app/tasks", label: "Tasks", icon: CheckSquare },
  { to: "/app/memories", label: "Memories", icon: Images },
  { to: "/app/documents", label: "Shared Documents", icon: FileText },
  { to: "/app/settings", label: "Settings", icon: Settings },
];

/** Everything not in the phone's bottom bar, one tap away under "More". */
const MORE = [
  { to: "/app/feed", label: "Feed", icon: Newspaper },
  { to: "/app/people", label: "People", icon: Users },
  { to: "/app/expenses", label: "Expenses", icon: Receipt },
  { to: "/app/tasks", label: "Tasks", icon: CheckSquare },
  { to: "/app/memories", label: "Memories", icon: Images },
  { to: "/app/documents", label: "Documents", icon: FileText },
  { to: "/app/settings", label: "Settings", icon: Settings },
];

const TITLES: [RegExp, string][] = [
  [/^\/app\/trips\/new/, "Create trip"],
  [/^\/app\/trips\/.+/, "Trip workspace"],
  [/^\/app\/trips/, "My Trips"],
  [/^\/app\/explore/, "Explore"],
  [/^\/app\/people/, "People"],
  [/^\/app\/feed/, "Feed"],
  [/^\/app\/posts\//, "Post"],
  [/^\/app\/u\//, "Profile"],
  [/^\/app\/admin/, "Reports"],
  [/^\/app\/expenses/, "Expenses"],
  [/^\/app\/tasks/, "Tasks"],
  [/^\/app\/memories/, "Memories"],
  [/^\/app\/documents/, "Shared Documents"],
  [/^\/app\/settings/, "Settings"],
  [/^\/app/, "Overview"],
];

/** Only appears for accounts allowed to review reports. */
function AdminMenuItem() {
  const navigate = useNavigate();
  const { data } = useOwnProfile();
  if (!data?.isAdmin) return null;
  return <DropdownMenuItem onClick={() => navigate("/app/admin/reports")} data-testid="account-menu-reports"><Flag /> Reports</DropdownMenuItem>;
}

function AccountMenu({ onHelp, compact = false }: { onHelp: () => void; compact?: boolean }) {
  const user = useApp((s) => s.user);
  const navigate = useNavigate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn("flex w-full items-center gap-3 rounded-xl p-2 text-left transition-colors duration-150", compact ? "w-auto p-1 hover:bg-muted" : "hover:bg-white/10")}
        data-testid={compact ? "header-account-menu-button" : "sidebar-account-menu-button"}
        aria-label="Account menu"
      >
        <Avatar person={user} size={compact ? 32 : 36} ring={false} />
        {!compact && (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-white">{user.name}</span>
              <span className="block truncate text-xs text-[#A2BEB4]">{user.email}</span>
            </span>
            <ChevronsUpDown className="size-4 text-[#A2BEB4]" />
          </>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={compact ? "end" : "start"} side={compact ? "bottom" : "top"} className="w-56">
        <DropdownMenuGroup><DropdownMenuLabel>{user.name}</DropdownMenuLabel></DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => navigate("/app/settings")} data-testid="account-menu-profile"><User /> Profile & settings</DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate("/app/people")} data-testid="account-menu-people"><Users /> People</DropdownMenuItem>
        <AdminMenuItem />
        <DropdownMenuItem onClick={onHelp} data-testid="account-menu-help"><HelpCircle /> Help & support</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          onClick={() => void actions.signOut()}
          data-testid="account-menu-sign-out"
        >
          <LogOut /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SideNav({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav className="grid gap-0.5" aria-label="Primary">
      {NAV.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              "group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors duration-150 [@media(max-height:820px)]:py-1.5",
              isActive ? "bg-sidebar-accent text-white" : "text-[#C5D6CF] hover:bg-white/5 hover:text-white",
            )
          }
          data-testid={`nav-${label.toLowerCase().replace(/\s+/g, "-")}`}
        >
          {({ isActive }) => (
            <>
              {isActive && <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-coral" />}
              <Icon className="size-[18px]" />
              {label}
            </>
          )}
        </NavLink>
      ))}
    </nav>
  );
}

export default function AppShell() {
  const { waking, mustConfirmEmail, loading, offline, offlineCopy, authed, onboarded, emailVerified, emailEnabled, email } = useApp((s) => ({ waking: s.waking, mustConfirmEmail: s.mustConfirmEmail, loading: s.loading, offline: s.offline, offlineCopy: s.offlineCopy, authed: s.authed, onboarded: s.onboarded, emailVerified: s.emailVerified, emailEnabled: s.emailEnabled, email: s.user.email }));
  const location = useLocation();
  const inTrip = /^\/app\/trips\/(?!new(?:\/|$))[^/]+(?:\/(?!replay)[^/]+)?\/?$/.test(location.pathname);
  const navigate = useNavigate();
  const reduce = useReducedMotion();
  const [drawer, setDrawer] = useState(false);
  const [more, setMore] = useState(false);
  const [help, setHelp] = useState(false);
  const [whatsNew, setWhatsNew] = useState(false);
  const [searching, setSearching] = useState(false);
  // Inside a trip, the breadcrumb names it.
  const tripCrumb = useApp((s) => { const m = /^\/app\/trips\/([^/]+)/.exec(location.pathname); return m && m[1] !== "new" ? s.trips.find((t) => t.id === m[1]) : undefined; });

  if (loading) {
    return (
      <AppSkeleton message={waking ? "Waking TripOS up. This can take up to a minute." : undefined} />
    );
  }
  if (!authed) return <Navigate to="/login" replace />;
  if (mustConfirmEmail) return <Navigate to="/confirm-email" replace />;
  if (!onboarded) return <Navigate to="/onboarding" replace />;

  const title = TITLES.find(([re]) => re.test(location.pathname))?.[1] ?? "TripOS";


  const sectionKey = location.pathname.split("/").slice(0, 4).join("/");

  return (
    <TooltipProvider>
      <div className="min-h-dvh bg-background">
        {/* Desktop sidebar */}
        <aside className="fixed inset-y-0 left-0 z-30 hidden w-[260px] flex-col bg-sidebar px-4 py-5 lg:flex" data-testid="desktop-sidebar">
          <Link to="/app" className="px-2" aria-label="TripOS home"><Logo light /></Link>
          <Link to="/app/trips/new" className={cn(buttonVariants({ size: "lg" }), "mt-6 h-11 w-full rounded-xl bg-coral text-white hover:bg-[#e97a56] [@media(max-height:820px)]:mt-4 [@media(max-height:820px)]:h-10")} data-testid="sidebar-create-trip-button">
            <Plus className="size-4" /> Create trip
          </Link>
          <div className="mt-6 min-h-0 flex-1 overflow-y-auto no-scrollbar [@media(max-height:820px)]:mt-3"><SideNav /></div>
          {/* On short screens Help lives in the account menu below, so Settings never falls out of view. */}
          <button onClick={() => setHelp(true)} className="mb-2 flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-[#C5D6CF] transition-colors hover:bg-white/5 hover:text-white [@media(max-height:760px)]:hidden" data-testid="sidebar-help-button">
            <HelpCircle className="size-[18px]" /> Help & support
          </button>
          <div className="border-t border-sidebar-border pt-3"><AccountMenu onHelp={() => setHelp(true)} /></div>
        </aside>

        <div className="lg:pl-[260px]">
          {/* Header */}
          <header className="sticky top-0 z-20 border-b border-line/80 bg-background/85 backdrop-blur-md">
            <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-3 px-4 sm:px-6 lg:px-8">
              <Link to="/app" className="lg:hidden" aria-label="TripOS home"><Logo /></Link>
              <div className="hidden min-w-0 lg:block">
                <p className="truncate text-xs text-ink-muted" data-testid="header-breadcrumb">
                  {tripCrumb ? (
                    <><Link to="/app/trips" className="hover:text-ink">My Trips</Link> <span className="mx-1">/</span> <span className="text-ink">{tripCrumb.name}</span></>
                  ) : (
                    <>TripOS <span className="mx-1">/</span> <span className="text-ink">{title}</span></>
                  )}
                </p>
              </div>
              <GlobalSearch className="ml-auto hidden max-w-sm md:block" />
              <div className="ml-auto flex items-center gap-1 md:ml-0">
                <button className="grid size-10 place-items-center rounded-xl hover:bg-muted md:hidden" onClick={() => setSearching(true)} aria-label="Search" data-testid="mobile-search-button">
                  <Search className="size-5" />
                </button>
                <NotificationsBell />
                <div className="hidden lg:block"><AccountMenu compact onHelp={() => setHelp(true)} /></div>
                <button className="grid size-10 place-items-center rounded-xl hover:bg-muted lg:hidden" onClick={() => setDrawer(true)} aria-label="Open menu" data-testid="mobile-menu-button">
                  <Menu className="size-5" />
                </button>
              </div>
            </div>
          </header>

          {offline && <p className="bg-coral-soft px-4 py-2 text-center text-sm font-medium text-[#8A3B22]" role="status" data-testid="offline-banner">{offlineCopy ? "You're offline, viewing what was last saved on this device." : "You're offline."} Your changes will be saved when you reconnect, so keep this app open.</p>}
          <LiveLocationBanner />
          {!emailVerified && emailEnabled && (
            <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-sage px-4 py-2 text-center text-sm text-forest" role="status" data-testid="verify-email-banner">
              <span>Check {email} for a link to verify your email. You'll need it to accept or send email invites.</span>
              <button className="font-semibold underline" onClick={() => void actions.resendVerification().then(() => toast.success("Verification email sent"), (e) => toast.error(apiErrorMessage(e)))} data-testid="verify-email-resend">Send it again</button>
            </p>
          )}
          <main className="mx-auto max-w-[1440px] px-4 pb-28 pt-6 sm:px-6 lg:px-8 lg:pb-12">
            <motion.div
              key={sectionKey}
              initial={reduce ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
            >
              <Suspense fallback={<PageLoading />}><Outlet /></Suspense>
            </motion.div>
          </main>
        </div>

        {/* Mobile bottom navigation */}
        {/* Inside a trip, the trip's own bar takes this place. */}
        {!inTrip && <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden" aria-label="Mobile" data-testid="mobile-bottom-nav">
          <div className={cn("mx-auto grid h-16 max-w-md items-center", location.pathname === "/app/trips/new" ? "grid-cols-4" : "grid-cols-5")}>
            {[
              { to: "/app", label: "Home", icon: Home, end: true },
              { to: "/app/trips", label: "Trips", icon: MapIcon },
              { to: "/app/trips/new", label: "Create", icon: Plus, primary: true },
              { to: "/app/explore", label: "Explore", icon: Compass },
            ].filter(({ primary }) => !(primary && location.pathname === "/app/trips/new")).map(({ to, label, icon: Icon, end, primary }) =>
              primary ? (
                <Link key={to} to={to} className="mx-auto grid size-12 -translate-y-3 place-items-center rounded-2xl bg-coral text-white shadow-lg shadow-coral/30 transition-transform active:scale-95" aria-label="Create trip" data-testid="mobile-nav-create">
                  <Icon className="size-5" />
                </Link>
              ) : (
                <NavLink
                  key={to}
                  to={to}
                  end={end || to === "/app/trips"}
                  className={({ isActive }) => cn("flex min-w-0 flex-col items-center gap-1 text-[11px] font-medium transition-colors", isActive ? "text-forest" : "text-ink-muted")}
                  data-testid={`mobile-nav-${label.toLowerCase()}`}
                >
                  <Icon className="size-5" />
                  {label}
                </NavLink>
              ),
            )}
            <button
              onClick={() => setMore(true)}
              className={cn("flex min-w-0 flex-col items-center gap-1 text-[11px] font-medium transition-colors", MORE.some(({ to }) => location.pathname.startsWith(to)) ? "text-forest" : "text-ink-muted")}
              aria-haspopup="dialog"
              data-testid="mobile-nav-more"
            >
              <MoreHorizontal className="size-5" />
              More
            </button>
          </div>
        </nav>}

        <Sheet open={more} onOpenChange={setMore}>
          <SheetContent side="bottom" className="rounded-t-3xl pb-[calc(1rem+env(safe-area-inset-bottom))]" data-testid="mobile-more-sheet">
            <SheetHeader><SheetTitle>More</SheetTitle></SheetHeader>
            <div className="grid grid-cols-3 gap-2 px-4">
              {MORE.map(({ to, label, icon: Icon }) => (
                <NavLink key={to} to={to} onClick={() => setMore(false)} className={({ isActive }) => cn("flex flex-col items-center gap-2 rounded-2xl border p-3 text-center text-xs font-medium", isActive ? "border-forest bg-sage text-forest" : "border-line")} data-testid={`mobile-more-${label.toLowerCase().replace(/\s+/g, "-")}`}>
                  <Icon className="size-5" />
                  {label}
                </NavLink>
              ))}
              <button onClick={() => { setMore(false); setHelp(true); }} className="flex flex-col items-center gap-2 rounded-2xl border border-line p-3 text-center text-xs font-medium" data-testid="mobile-more-help">
                <HelpCircle className="size-5" />
                Help
              </button>
            </div>
          </SheetContent>
        </Sheet>

        <Sheet open={drawer} onOpenChange={setDrawer}>
          <SheetContent side="left" className="w-[290px] border-0 bg-sidebar p-5 text-white" data-testid="mobile-drawer">
            <SheetHeader className="p-0">
              <SheetTitle><Logo light /></SheetTitle>
            </SheetHeader>
            <div className="mt-4"><SideNav onNavigate={() => setDrawer(false)} /></div>
            <div className="mt-auto border-t border-sidebar-border pt-3"><AccountMenu onHelp={() => setHelp(true)} /></div>
          </SheetContent>
        </Sheet>

        <Dialog open={help} onOpenChange={setHelp}>
          <DialogContent data-testid="help-dialog">
            <DialogHeader>
              <DialogTitle>Help & support</DialogTitle>
              <DialogDescription>Quick tips to get the most out of TripOS.</DialogDescription>
            </DialogHeader>
            <ul className="grid gap-3 text-sm">
              <li><b>Create a trip</b> from the sidebar, then invite friends from the trip header.</li>
              <li><b>Split expenses</b> equally or by custom amounts - the Settle up view suggests the fewest transfers.</li>
              <li><b>Drag activities</b> in the itinerary to reorder your day.</li>
              <li><b>Everything stays in sync.</b> Changes your crew makes appear on your screen as they happen.</li>
            </ul>
            <button type="button" className={cn(buttonVariants({ variant: "outline" }), "mt-2")} onClick={() => { setHelp(false); setWhatsNew(true); }} data-testid="help-whats-new-button">See what's new</button>
            <Link to="/contact" className={buttonVariants({ variant: "outline" })} onClick={() => setHelp(false)} data-testid="help-contact-link">Contact us</Link>
          </DialogContent>
        </Dialog>
        <TermsDialog />
        <WhatsNewDialog reopened={whatsNew} onClose={() => setWhatsNew(false)} />
      </div>
      <Dialog open={searching} onOpenChange={setSearching}>
        <DialogContent className="top-6 translate-y-0 sm:max-w-lg" data-testid="mobile-search-dialog">
          <DialogHeader><DialogTitle>Search</DialogTitle></DialogHeader>
          <GlobalSearch autoFocus onDone={() => setSearching(false)} />
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  );
}
