import { useQuery } from "@tanstack/react-query";
import { Link, Outlet } from "@tanstack/react-router";
import { Menu, Search as SearchIcon } from "lucide-react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { cn } from "../lib/ui";
import { NAV, type NavItem } from "./nav";
import { Search } from "./Search";
import { Sheet, SheetHeader } from "./Sheet";

const OpenSearch = createContext<() => void>(() => {});
export const useOpenSearch = () => useContext(OpenSearch);

/** The search box at the top of a page on a computer; phones have it in the bar. */
export function SearchBox() {
  return (
    <button type="button" onClick={useOpenSearch()} className="hidden w-80 shrink-0 items-center gap-2.5 rounded-lg border border-line bg-panel px-3 py-2 text-sm text-muted hover:text-fg md:flex">
      <SearchIcon className="size-4" />
      Search Atlas
      <kbd className="ml-auto font-mono text-[11px] text-faint">Ctrl K</kbd>
    </button>
  );
}

const [HOME, SECURITY] = NAV as [NavItem, NavItem];
const TAB = "flex flex-col items-center gap-1 rounded-lg py-2 text-[11px] text-muted";

function Tab({ item }: { item: NavItem }) {
  return (
    <Link to={item.to} activeOptions={{ exact: item.to === "/", includeSearch: false }} className={TAB} activeProps={{ className: "!text-fg font-semibold" }}>
      <item.icon className="size-[22px]" />
      {item.label}
    </Link>
  );
}

function TabButton({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={TAB}>
      {icon}
      {label}
    </button>
  );
}

export function Shell() {
  const me = useQuery({ queryKey: ["me"], queryFn: () => fetch("/api/me").then((r) => (r.ok ? (r.json() as Promise<{ email: string | null }>) : { email: null })), staleTime: Infinity });
  const [open, setOpen] = useState<"search" | "menu" | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen("search");
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  const close = () => setOpen(null);
  return (
    <OpenSearch value={() => setOpen("search")}>
      <div className="flex h-dvh flex-col md:flex-row">
        <aside className="hidden w-56 shrink-0 flex-col border-r border-line bg-panel md:flex">
          <div className="flex items-center gap-2.5 px-4 py-4">
            <img src="/favicon.svg" alt="" className="size-7" />
            <div>
              <div className="text-sm font-semibold leading-tight">Atlas</div>
              <div className="text-[11px] leading-tight text-faint">homelab ops &amp; security</div>
            </div>
          </div>
          <nav aria-label="Main" className="flex flex-col gap-0.5 px-2">
            {NAV.map(({ to, label, icon: Icon, ready }) => (
              <Link
                key={to}
                to={to}
                activeOptions={{ exact: to === "/", includeSearch: false }}
                className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-muted hover:bg-panel-2 hover:text-fg"
                activeProps={{ className: "bg-panel-2 !text-fg font-medium" }}
              >
                <Icon className="size-4 shrink-0" />
                <span className="flex-1">{label}</span>
                {!ready && <span className="text-[11px] text-faint">later</span>}
              </Link>
            ))}
          </nav>
          <div className="mt-auto border-t border-line px-4 py-3 text-[11px] text-faint">
            {me.data?.email && <div className="truncate text-muted" title="Signed in through Cloudflare Access">{me.data.email}</div>}
            Read-only
          </div>
        </aside>
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
        <nav aria-label="Main" className="grid shrink-0 grid-cols-4 border-t border-line bg-panel px-1.5 pt-1 pb-[calc(0.25rem+env(safe-area-inset-bottom))] md:hidden">
          <Tab item={HOME} />
          <TabButton icon={<SearchIcon className="size-[22px]" />} label="Search" onClick={() => setOpen("search")} />
          <Tab item={SECURITY} />
          <TabButton icon={<Menu className="size-[22px]" />} label="Menu" onClick={() => setOpen("menu")} />
        </nav>
      </div>
      {open === "search" && <Search onClose={close} />}
      {open === "menu" && (
        <Sheet label="Menu" onClose={close}>
          <SheetHeader title="Menu" text={me.data?.email ?? undefined} onClose={close} />
          <div className="grid grid-cols-2 gap-2">
            {NAV.map(({ to, label, icon: Icon, ready }) => (
              <Link
                key={to}
                to={to}
                onClick={close}
                activeOptions={{ exact: to === "/", includeSearch: false }}
                className={cn("flex items-center gap-2.5 rounded-xl border border-line px-3 py-3.5 text-sm", !ready && "text-faint")}
                activeProps={{ className: "bg-panel-2" }}
              >
                <Icon className="size-[18px] shrink-0" />
                <span className="flex-1">{label}</span>
                {!ready && <span className="text-[11px]">later</span>}
              </Link>
            ))}
          </div>
        </Sheet>
      )}
    </OpenSearch>
  );
}

export function Placeholder({ title }: { title: string }) {
  return (
    <div className="grid h-full place-items-center p-8 text-center">
      <div>
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="mt-1 text-sm text-muted">Comes later. Homepage keeps covering this until then.</p>
        <Link to="/" className="mt-4 inline-block rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white">
          Back to Home
        </Link>
      </div>
    </div>
  );
}
