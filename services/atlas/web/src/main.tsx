import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { NAV } from "./components/nav";
import { Placeholder, Shell } from "./components/Shell";
import "./index.css";
import { CAN_FIX } from "./lib/findings";
import { CompliancePage } from "./pages/Compliance";
import { DataPage } from "./pages/Data";
import { HardwarePage } from "./pages/Hardware";
import { HomePage } from "./pages/Home";
import { MediaPage } from "./pages/Media";
import { NetworkPage } from "./pages/Network";
import { UpdatesPage } from "./pages/Updates";
import { SecurityPage, type SecuritySearch } from "./pages/Security";

const queryClient = new QueryClient({
  defaultOptions: {
    // The collector writes every 10 minutes; show cached data instantly and
    // refresh in the background.
    queries: { staleTime: 60_000, refetchInterval: 120_000, refetchOnWindowFocus: true },
  },
});

const root = createRootRoute({ component: Shell });
const index = createRoute({ getParentRoute: () => root, path: "/", component: HomePage });
const updates = createRoute({ getParentRoute: () => root, path: "/updates", component: UpdatesPage });
// ?o= is the detail that is open.
const openOne = (s: Record<string, unknown>): { o?: string } => (typeof s.o === "string" ? { o: s.o } : {});
const hardware = createRoute({ getParentRoute: () => root, path: "/hardware", component: HardwarePage, validateSearch: openOne });
const network = createRoute({ getParentRoute: () => root, path: "/network", component: NetworkPage, validateSearch: openOne });
const data = createRoute({ getParentRoute: () => root, path: "/data", component: DataPage, validateSearch: openOne });
const media = createRoute({ getParentRoute: () => root, path: "/media", component: MediaPage, validateSearch: openOne });
const compliance = createRoute({ getParentRoute: () => root, path: "/compliance", component: CompliancePage, validateSearch: openOne });
const security = createRoute({
  getParentRoute: () => root,
  path: "/security",
  component: SecurityPage,
  // Filters and the open finding live in the URL, so views can be linked.
  validateSearch: (s: Record<string, unknown>): SecuritySearch => ({
    p: typeof s.p === "string" ? s.p : undefined,
    sev: typeof s.sev === "string" ? s.sev : undefined,
    exp: typeof s.exp === "string" ? s.exp : undefined,
    by: typeof s.by === "string" ? s.by : undefined,
    q: typeof s.q === "string" ? s.q : undefined,
    // ?fixable=true is how links to "can be fixed" looked before the groups.
    g: typeof s.g === "string" ? s.g : s.fixable === true || s.fixable === "true" ? CAN_FIX : undefined,
    image: typeof s.image === "string" ? s.image : undefined,
    f: typeof s.f === "number" ? s.f : typeof s.f === "string" && /^\d+$/.test(s.f) ? Number(s.f) : undefined,
  }),
});
const placeholders = NAV.filter((n) => !n.ready).map((n) =>
  createRoute({ getParentRoute: () => root, path: n.to, component: () => <Placeholder title={n.label} /> }),
);

const router = createRouter({ routeTree: root.addChildren([index, security, updates, hardware, network, data, media, compliance, ...placeholders]), defaultPreload: "intent" });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
