// Jump to an app, a page or a node, or look a word up in the flaws (Ctrl K).
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Search as SearchIcon, Server, ShieldExclamationPoint } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { api } from "../lib/api";
import { searchAll } from "../lib/home";
import { cn } from "../lib/ui";
import { AppIcon } from "./AppIcon";
import { NAV } from "./nav";
import { Sheet } from "./Sheet";

interface Hit {
  key: string;
  icon: ReactNode;
  label: string;
  kind: string;
  open: () => void;
}

export function Search({ onClose }: { onClose: () => void }) {
  const home = useQuery({ queryKey: ["home"], queryFn: api.home });
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const word = q.trim();
  const found = searchAll(word, home.data, NAV.filter((n) => n.ready));
  const go = (to: string, search?: Record<string, string>) => () => {
    onClose();
    void navigate({ to, search: search as never });
  };
  const hits: Hit[] = [
    ...found.apps.map((a) => ({
      key: `a:${a.name}`,
      icon: <AppIcon app={a} dot={false} className="size-7" />,
      label: a.name,
      kind: word ? "App" : "Favourite",
      open: () => {
        window.open(a.url, "_blank", "noopener,noreferrer");
        onClose();
      },
    })),
    ...found.pages.map((n) => ({ key: `p:${n.to}`, icon: <n.icon className="m-1 size-5" />, label: n.label, kind: "Page", open: go(n.to) })),
    ...found.nodes.map((n) => ({ key: `n:${n.name}`, icon: <Server className="m-1 size-5" />, label: n.name, kind: [n.cpu !== null && `CPU ${n.cpu}%`, n.memory !== null && `memory ${n.memory}%`].filter(Boolean).join(", ") || "Node", open: go("/") })),
    ...(word ? [{ key: "flaws", icon: <ShieldExclamationPoint className="m-1 size-5" />, label: `Find “${word}” in flaws, packages and images`, kind: "", open: go("/security", { q: word }) }] : []),
  ];
  const active = Math.min(at, hits.length - 1);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setAt((active + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % Math.max(hits.length, 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      hits[active]?.open();
    }
  };
  return (
    <Sheet label="Search" onClose={onClose} full>
      <div className="mb-2 flex items-center gap-2.5 border-b border-line pb-3">
        <SearchIcon className="size-5 shrink-0 text-muted" />
        {/* 16px: iOS zooms the page into smaller inputs. */}
        <input
          autoFocus
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setAt(0);
          }}
          onKeyDown={onKey}
          placeholder="Search apps, flaws, nodes"
          aria-label="Search"
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-faint"
        />
        <button type="button" onClick={onClose} className="px-1 py-2 text-sm text-muted hover:text-fg">
          Close
        </button>
      </div>
      <ul>
        {hits.map((h, i) => (
          <li key={h.key}>
            <button type="button" onClick={h.open} onMouseMove={() => setAt(i)} className={cn("flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left text-sm", i === active && "md:bg-panel-2")}>
              {h.icon}
              <span className="min-w-0 flex-1 break-words">{h.label}</span>
              <span className="shrink-0 text-xs text-faint">{h.kind}</span>
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
