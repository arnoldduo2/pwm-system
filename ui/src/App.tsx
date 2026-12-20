import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { NavLink, Navigate, Route, Routes, useNavigate } from "react-router";
import type { ProjectRow } from "../../src/ui/types";
import { ApiError, connect, get } from "./api";
import {
  BrainMark,
  DecisionIcon,
  DocumentIcon,
  GraphIcon,
  ProposalIcon,
  RefreshIcon,
  ReviewIcon,
  SearchIcon,
  SessionIcon,
  SystemIcon,
  VaultIcon,
} from "./components/icons";
import { Decisions } from "./pages/Decisions";
import { Documents } from "./pages/Documents";
import { Proposals } from "./pages/Proposals";
import { Records } from "./pages/Records";
import { Review } from "./pages/Review";
import { Sessions } from "./pages/Sessions";
import { System } from "./pages/System";
import { Vault } from "./pages/Vault";
import { ShellContext, type Shell } from "./shell";

/** The graph page brings cytoscape with it, so it is fetched only when it is opened. */
const Graph = lazy(() => import("./pages/Graph").then((m) => ({ default: m.Graph })));

/** The states that replace the whole page: nothing on it can work until they are cleared. */
const FULL_PAGE: Readonly<Record<string, string>> = {
  "no-secret": "Open a fresh link: press Enter in the terminal running brain ui.",
  "store-changed": "The store changed. Restart brain ui.",
};

type Badge = "proposals" | "review";

interface PageLink {
  readonly path: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly badge?: Badge;
}

const PAGES: readonly PageLink[] = [
  { path: "/graph", label: "Graph", icon: <GraphIcon /> },
  { path: "/vault", label: "Vault", icon: <VaultIcon /> },
  { path: "/decisions", label: "Decisions", icon: <DecisionIcon /> },
  {
    path: "/proposals",
    label: "Proposals",
    icon: <ProposalIcon />,
    badge: "proposals",
  },
  { path: "/sessions", label: "Sessions", icon: <SessionIcon /> },
  { path: "/documents", label: "Documents", icon: <DocumentIcon /> },
  { path: "/review", label: "Review queue", icon: <ReviewIcon />, badge: "review" },
  { path: "/system", label: "System", icon: <SystemIcon /> },
];

/** The open counts `/api/status` reports; a badge is shown only for a real number above zero. */
function badgesOf(status: unknown): Readonly<Record<Badge, number | null>> {
  const learning =
    typeof status === "object" && status !== null && "learning" in status
      ? (status.learning as { openProposals?: unknown; reviewItems?: unknown } | null)
      : null;
  const count = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
  return { proposals: count(learning?.openProposals), review: count(learning?.reviewItems) };
}

type Gate = { phase: "connecting" | "ready" } | { phase: "blocked"; code: string };

function Placeholder({ title, note }: { readonly title: string; readonly note: string }) {
  return (
    <section className="page page-plain">
      <h1>{title}</h1>
      <p className="pane-note">{note}</p>
    </section>
  );
}

/** The search field in the top bar: it opens the vault with the words searched. Ctrl K focuses it. */
function TopSearch() {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    const q = draft.trim();
    if (q === "") return;
    // The words travel in the router's state, not in the address.
    void navigate("/vault", { state: { q } });
  };

  return (
    <form role="search" aria-label="Search memory" className="top-search" onSubmit={submit}>
      <SearchIcon />
      <label htmlFor="top-search" className="visually-hidden">
        Search memory
      </label>
      <input
        id="top-search"
        ref={input}
        type="search"
        placeholder="Search memory…"
        aria-keyshortcuts="Control+K"
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
        }}
      />
      <kbd aria-hidden="true">Ctrl K</kbd>
    </form>
  );
}

function FullPage({ code }: { readonly code: string }) {
  const message = FULL_PAGE[code] ?? "Something went wrong. Restart brain ui.";
  return (
    <main className="full-page">
      <h1>Project Brain</h1>
      <p role="alert" className="notice">
        {message}
      </p>
    </main>
  );
}

export function App() {
  const [gate, setGate] = useState<Gate>({ phase: "connecting" });
  const [projects, setProjects] = useState<readonly ProjectRow[]>([]);
  const [project, setProject] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [status, setStatus] = useState<unknown>(null);
  const [said, setSaid] = useState("");
  // A busy store passes: it is said in the pane, and whatever is open or typed stays.
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    connect().then(
      () => {
        if (live) setGate((was) => (was.phase === "connecting" ? { phase: "ready" } : was));
      },
      (err: unknown) => {
        if (live)
          setGate({ phase: "blocked", code: err instanceof ApiError ? err.code : "internal" });
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const report = useCallback((error: unknown) => {
    if (!(error instanceof ApiError)) return;
    if (error.code in FULL_PAGE) setGate({ phase: "blocked", code: error.code });
    else if (error.code === "store-busy") setBusy(true);
  }, []);

  useEffect(() => {
    if (gate.phase !== "ready") return;
    let live = true;
    get<ProjectRow[]>("/api/projects").then(
      (rows) => {
        if (live) setProjects(rows);
      },
      (err: unknown) => {
        if (live) report(err);
      },
    );
    get<unknown>("/api/status").then(
      (reply) => {
        if (live) setStatus(reply);
      },
      (err: unknown) => {
        if (live) report(err);
      },
    );
    return () => {
      live = false;
    };
  }, [gate.phase, refreshKey, report]);

  const refresh = useCallback(() => {
    // Every view loads again, and one that still finds the store busy says so again.
    setBusy(false);
    setRefreshKey((n) => n + 1);
  }, []);

  const announce = useCallback((message: string) => {
    setSaid(message);
  }, []);

  const shell = useMemo<Shell>(
    () => ({ project, refreshKey, report, refresh, announce }),
    [project, refreshKey, report, refresh, announce],
  );

  const badges = badgesOf(status);

  if (gate.phase === "connecting") {
    return (
      <main className="full-page">
        <p role="status">Connecting…</p>
      </main>
    );
  }
  if (gate.phase === "blocked") return <FullPage code={gate.code} />;

  return (
    <ShellContext value={shell}>
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <header className="topbar">
        <span className="brand">
          <span className="brand-mark">
            <BrainMark />
          </span>
          Project Brain
        </span>
        <div className="picker">
          <label htmlFor="project-picker" className="visually-hidden">
            Project
          </label>
          <select
            id="project-picker"
            value={project ?? ""}
            onChange={(e) => {
              setProject(e.target.value === "" ? null : e.target.value);
            }}
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.private ? `${p.name} (private)` : p.name}
              </option>
            ))}
          </select>
        </div>
        <TopSearch />
        <button type="button" className="btn-quiet" onClick={refresh}>
          <RefreshIcon />
          Refresh
        </button>
        <span className="who">
          <span className="dot tone-ok" aria-hidden="true" />
          owner · local
        </span>
      </header>
      <div className="layout">
        <nav aria-label="Pages" className="sidebar">
          <ul>
            {PAGES.map((page) => {
              const count = page.badge === undefined ? null : badges[page.badge];
              return (
                <li key={page.path}>
                  <NavLink to={page.path}>
                    {page.icon}
                    <span className="nav-label">{page.label}</span>
                    {/* The count is read with the label: "Proposals 2 open". */}
                    {count !== null && (
                      <>
                        {" "}
                        <span className="nav-badge">
                          {count} <span className="visually-hidden">open</span>
                        </span>
                      </>
                    )}
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </nav>
        <main id="main" tabIndex={-1}>
          {busy && (
            <div className="busy-note">
              <p role="alert" className="notice">
                The store is busy.
              </p>
              <button type="button" onClick={refresh}>
                Retry
              </button>
            </div>
          )}
          <Routes>
            <Route path="/" element={<Navigate to="/vault" replace />} />
            <Route path="/vault/*" element={<Vault />} />
            <Route path="/sessions/:id?" element={<Sessions />} />
            <Route path="/records/:id" element={<Records />} />
            <Route path="/documents/:id?" element={<Documents />} />
            <Route path="/decisions/:id?" element={<Decisions />} />
            <Route path="/proposals" element={<Proposals />} />
            <Route
              path="/graph/:nodeId?"
              element={
                <Suspense
                  fallback={
                    <p role="status" className="pane-note graph-note">
                      Loading the graph…
                    </p>
                  }
                >
                  <Graph />
                </Suspense>
              }
            />
            <Route path="/system" element={<System />} />
            <Route path="/review" element={<Review />} />
            <Route
              path="*"
              element={<Placeholder title="Not found" note="There is no page at this address." />}
            />
          </Routes>
        </main>
      </div>
      {/* What a change did, said once: it stays on screen until the next one or until dismissed. */}
      <div role="status" aria-live="polite" className={said === "" ? "visually-hidden" : "toast"}>
        {said !== "" && (
          <>
            <span>{said}</span>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setSaid("");
              }}
            >
              Dismiss
            </button>
          </>
        )}
      </div>
    </ShellContext>
  );
}
