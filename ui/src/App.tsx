import { useCallback, useEffect, useMemo, useState } from "react";
import { NavLink, Navigate, Route, Routes } from "react-router";
import type { ProjectRow } from "../../src/ui/types";
import { ApiError, connect, get } from "./api";
import { Documents } from "./pages/Documents";
import { Records } from "./pages/Records";
import { Sessions } from "./pages/Sessions";
import { Vault } from "./pages/Vault";
import { ShellContext, type Shell } from "./shell";

/** The states that replace the whole page: nothing on it can work until they are cleared. */
const FULL_PAGE: Readonly<Record<string, string>> = {
  "no-secret": "Open a fresh link: press Enter in the terminal running brain ui.",
  "store-changed": "The store changed. Restart brain ui.",
  "store-busy": "The store is busy. Retry.",
};

const PAGES = [
  { path: "/vault", label: "Vault" },
  { path: "/sessions", label: "Sessions" },
  { path: "/documents", label: "Documents" },
  { path: "/review", label: "Review queue" },
  { path: "/graph", label: "Graph" },
  { path: "/system", label: "System" },
] as const;

type Gate = { phase: "connecting" | "ready" } | { phase: "blocked"; code: string };

function Placeholder({ title }: { readonly title: string }) {
  return (
    <section>
      <h1>{title}</h1>
    </section>
  );
}

function FullPage({ code, onRetry }: { readonly code: string; readonly onRetry: () => void }) {
  const message = FULL_PAGE[code] ?? "Something went wrong. Restart brain ui.";
  return (
    <main className="full-page">
      <h1>Project Brain</h1>
      <p role="alert" className="notice">
        {message}
      </p>
      {code === "store-busy" && (
        <button type="button" onClick={onRetry}>
          Retry
        </button>
      )}
    </main>
  );
}

export function App() {
  const [gate, setGate] = useState<Gate>({ phase: "connecting" });
  const [projects, setProjects] = useState<readonly ProjectRow[]>([]);
  const [project, setProject] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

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
    if (error instanceof ApiError && error.code in FULL_PAGE) {
      setGate({ phase: "blocked", code: error.code });
    }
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
    return () => {
      live = false;
    };
  }, [gate.phase, refreshKey, report]);

  const refresh = useCallback(() => {
    setRefreshKey((n) => n + 1);
  }, []);
  const retry = useCallback(() => {
    setGate({ phase: "ready" });
    refresh();
  }, [refresh]);

  const shell = useMemo<Shell>(
    () => ({ project, refreshKey, report }),
    [project, refreshKey, report],
  );

  if (gate.phase === "connecting") {
    return (
      <main className="full-page">
        <p role="status">Connecting…</p>
      </main>
    );
  }
  if (gate.phase === "blocked") return <FullPage code={gate.code} onRetry={retry} />;

  return (
    <ShellContext value={shell}>
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <header className="topbar">
        <span className="brand">Project Brain</span>
        <div className="picker">
          <label htmlFor="project-picker">Project</label>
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
        <button type="button" onClick={refresh}>
          Refresh
        </button>
      </header>
      <div className="layout">
        <nav aria-label="Pages" className="sidebar">
          <ul>
            {PAGES.map((page) => (
              <li key={page.path}>
                <NavLink to={page.path}>{page.label}</NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <main id="main" tabIndex={-1}>
          <Routes>
            <Route path="/" element={<Navigate to="/vault" replace />} />
            <Route path="/vault/*" element={<Vault />} />
            <Route path="/sessions/:id?" element={<Sessions />} />
            <Route path="/records/:id" element={<Records />} />
            <Route path="/documents/:id?" element={<Documents />} />
            {PAGES.filter((page) => !["/vault", "/sessions", "/documents"].includes(page.path)).map(
              (page) => (
                <Route
                  key={page.path}
                  path={`${page.path}/*`}
                  element={<Placeholder title={page.label} />}
                />
              ),
            )}
            <Route path="*" element={<Placeholder title="Not found" />} />
          </Routes>
        </main>
      </div>
    </ShellContext>
  );
}
