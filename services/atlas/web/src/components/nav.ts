import { Boxes, Database, Film, LayoutDashboard, ListChecks, Network, PackageCheck, Server, ShieldExclamationPoint, TriangleExclamationPoint } from "lucide-react";
import type { ComponentType } from "react";

export interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  /** Without it the page is listed as "later". */
  ready?: boolean;
}

export const NAV: NavItem[] = [
  { to: "/", label: "Home", icon: LayoutDashboard, ready: true },
  { to: "/security", label: "Security", icon: ShieldExclamationPoint, ready: true },
  { to: "/updates", label: "Updates", icon: PackageCheck, ready: true },
  { to: "/hardware", label: "Hardware", icon: Server, ready: true },
  { to: "/network", label: "Network", icon: Network, ready: true },
  { to: "/data", label: "Data", icon: Database, ready: true },
  { to: "/media", label: "Media", icon: Film, ready: true },
  { to: "/inventory", label: "Inventory", icon: Boxes },
  { to: "/risks", label: "Risks", icon: TriangleExclamationPoint },
  { to: "/compliance", label: "Compliance", icon: ListChecks, ready: true },
];
