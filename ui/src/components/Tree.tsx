import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { ProjectRow, Ref, TreeNode } from "../../../src/ui/types";
import { get } from "../api";
import { describeError } from "../errors";
import { useShell } from "../shell";

/** The server sends this many leaves a fetch; a full page means there may be more. */
const PAGE_SIZE = 50;
/** Joins path segments; a store id never holds it. */
const SEP = "\u001f";

export interface TreeProps {
  /** How the tree is arranged. */
  readonly by: "kind" | "source";
  /** The project whose tree is shown; null lists every project as the first level. */
  readonly project: string | null;
  /** The entry open on the page, marked as selected. */
  readonly selectedId?: string | undefined;
  /** An item with a pointer was chosen (Enter, or a click on a leaf). */
  readonly onOpen: (ref: Ref) => void;
}

type Load =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | {
      readonly status: "ready";
      readonly nodes: readonly TreeNode[];
      /** The last page fetched; 0 for lists that are not paged. */
      readonly page: number;
      readonly more: boolean;
      readonly moreLoading: boolean;
      readonly moreError: string | null;
    };

interface NodeRow {
  readonly kind: "node";
  readonly path: string;
  readonly parent: string;
  readonly node: TreeNode;
  readonly level: number;
  /** The project this item belongs to. */
  readonly project: string;
  /** A first-level project item (all-projects mode): its children are the project's top. */
  readonly isProject: boolean;
}
interface MoreRow {
  readonly kind: "more";
  readonly path: string;
  readonly parent: string;
  readonly level: number;
  readonly project: string;
  readonly nodeKey: string;
}
type Row = NodeRow | MoreRow;

const expandable = (row: NodeRow): boolean =>
  row.isProject || row.node.lazy === true || (row.node.children?.length ?? 0) > 0;

const childPath = (parent: string, key: string): string =>
  parent === "" ? key : parent + SEP + key;

const projectNode = (p: ProjectRow): TreeNode => ({
  key: `project:${p.id}`,
  label: p.name,
  count: p.entries,
  lazy: true,
  ...(p.private
    ? { ref: { id: p.id, kind: "project" as const, label: p.name, private: true as const } }
    : {}),
});

function TreeView({ by, project, selectedId, onOpen }: TreeProps) {
  const { report } = useShell();
  const uid = useId();
  const [loads, setLoads] = useState<Readonly<Record<string, Load>>>({});
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [focused, setFocused] = useState<string | null>(null);
  const alive = useRef(true);
  const items = useRef(new Map<string, HTMLElement>());

  const settle = (path: string, load: Load): void => {
    if (alive.current) setLoads((was) => ({ ...was, [path]: load }));
  };
  const fail = (path: string, error: unknown): void => {
    report(error);
    settle(path, { status: "error", message: describeError(error) });
  };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    const done = (nodes: readonly TreeNode[]): void => {
      if (live) {
        setLoads({
          "": { status: "ready", nodes, page: 0, more: false, moreLoading: false, moreError: null },
        });
      }
    };
    const failed = (error: unknown): void => {
      if (live) fail("", error);
    };
    if (project === null) {
      get<ProjectRow[]>("/api/projects").then((rows) => {
        done(rows.map(projectNode));
      }, failed);
    } else {
      get<TreeNode[]>(`/api/tree?${new URLSearchParams({ project, by }).toString()}`).then(
        done,
        failed,
      );
    }
    return () => {
      live = false;
    };
    // The wrapper remounts this view when `by`, `project` or the refresh signal change.
  }, []);

  const urlFor = (row: { project: string }, nodeKey: string | null, page: number): string => {
    const params = new URLSearchParams({ project: row.project, by });
    if (nodeKey !== null) {
      params.set("node", nodeKey);
      params.set("page", String(page));
    }
    return `/api/tree?${params.toString()}`;
  };

  const fetchChildren = (row: NodeRow): void => {
    if (row.node.children !== undefined) {
      settle(row.path, {
        status: "ready",
        nodes: row.node.children,
        page: 0,
        more: false,
        moreLoading: false,
        moreError: null,
      });
      return;
    }
    settle(row.path, { status: "loading" });
    const key = row.isProject ? null : row.node.key;
    get<TreeNode[]>(urlFor(row, key, 1)).then(
      (nodes) => {
        settle(row.path, {
          status: "ready",
          nodes,
          page: 1,
          more: key !== null && nodes.length >= PAGE_SIZE,
          moreLoading: false,
          moreError: null,
        });
      },
      (error: unknown) => {
        fail(row.path, error);
      },
    );
  };

  const fetchMore = (row: MoreRow): void => {
    const current = loads[row.parent];
    if (current?.status !== "ready") return;
    setLoads((was) => ({
      ...was,
      [row.parent]: { ...current, moreLoading: true, moreError: null },
    }));
    const page = current.page + 1;
    get<TreeNode[]>(urlFor(row, row.nodeKey, page)).then(
      (nodes) => {
        if (!alive.current) return;
        setLoads((was) => {
          const now = was[row.parent];
          if (now?.status !== "ready") return was;
          const seen = new Set(now.nodes.map((n) => n.key));
          return {
            ...was,
            [row.parent]: {
              ...now,
              nodes: [...now.nodes, ...nodes.filter((n) => !seen.has(n.key))],
              page,
              more: nodes.length >= PAGE_SIZE,
              moreLoading: false,
            },
          };
        });
      },
      (error: unknown) => {
        report(error);
        if (!alive.current) return;
        setLoads((was) => {
          const now = was[row.parent];
          if (now?.status !== "ready") return was;
          return {
            ...was,
            [row.parent]: { ...now, moreLoading: false, moreError: describeError(error) },
          };
        });
      },
    );
  };

  /** The rows that can be reached by arrow keys, top to bottom. */
  const rows: Row[] = [];
  const walk = (parent: string, level: number, inherited: string | null): void => {
    const load = loads[parent];
    if (load?.status !== "ready") return;
    for (const node of load.nodes) {
      const isProject = parent === "" && project === null;
      const owner = isProject ? node.key.slice("project:".length) : (inherited ?? project ?? "");
      const path = childPath(parent, node.key);
      const row: NodeRow = { kind: "node", path, parent, node, level, project: owner, isProject };
      rows.push(row);
      if (open.has(path)) walk(path, level + 1, owner);
    }
    if (load.more && parent !== "") {
      const key = parentKey(parent);
      rows.push({
        kind: "more",
        path: parent + SEP + "more",
        parent,
        level,
        project: inherited ?? project ?? "",
        nodeKey: key,
      });
    }
  };
  walk("", 1, null);

  const rowAt = (path: string): Row | undefined => rows.find((r) => r.path === path);
  const active = focused !== null && rowAt(focused) !== undefined ? focused : rows[0]?.path;

  const moveTo = (path: string | undefined): void => {
    if (path === undefined) return;
    setFocused(path);
    items.current.get(path)?.focus();
  };

  const expand = (row: NodeRow): void => {
    setOpen((was) => new Set(was).add(row.path));
    const load = loads[row.path];
    if (load === undefined || load.status === "error") fetchChildren(row);
  };
  const collapse = (row: NodeRow): void => {
    setOpen((was) => {
      const next = new Set(was);
      next.delete(row.path);
      return next;
    });
  };
  const toggle = (row: NodeRow): void => {
    if (open.has(row.path)) collapse(row);
    else expand(row);
  };
  const openRow = (row: NodeRow): void => {
    if (row.node.ref !== undefined && row.node.ref.kind !== "project") onOpen(row.node.ref);
    else if (expandable(row)) toggle(row);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, row: Row): void => {
    if (event.target !== event.currentTarget) return;
    const index = rows.findIndex((r) => r.path === row.path);
    const go = (path: string | undefined): void => {
      event.preventDefault();
      moveTo(path);
    };
    switch (event.key) {
      case "ArrowDown":
        go(rows[index + 1]?.path);
        break;
      case "ArrowUp":
        go(rows[index - 1]?.path);
        break;
      case "Home":
        go(rows[0]?.path);
        break;
      case "End":
        go(rows[rows.length - 1]?.path);
        break;
      case "ArrowRight":
        if (row.kind !== "node" || !expandable(row)) break;
        event.preventDefault();
        if (!open.has(row.path)) expand(row);
        else if (loads[row.path]?.status === "ready") go(rows[index + 1]?.path);
        break;
      case "ArrowLeft":
        event.preventDefault();
        if (row.kind === "node" && open.has(row.path)) collapse(row);
        else if (row.parent !== "") go(row.parent);
        break;
      case "Enter":
        event.preventDefault();
        if (row.kind === "more") fetchMore(row);
        else openRow(row);
        break;
      default:
        break;
    }
  };

  const onClick = (event: MouseEvent<HTMLElement>, row: Row): void => {
    // A click inside a nested group belongs to that group's own item.
    if (!(event.target instanceof Element)) return;
    if (event.target.closest('[role="treeitem"]') !== event.currentTarget) return;
    setFocused(row.path);
    if (row.kind === "more") fetchMore(row);
    else if (row.node.lazy === true || row.isProject) toggle(row);
    else openRow(row);
  };

  const onDoubleClick = (event: MouseEvent<HTMLElement>, row: Row): void => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest('[role="treeitem"]') !== event.currentTarget) return;
    if (row.kind === "node" && row.node.ref !== undefined && row.node.ref.kind !== "project") {
      onOpen(row.node.ref);
    }
  };

  const idOf = (path: string, part: string): string => `${uid}-${encodeURIComponent(path)}-${part}`;

  const attach = (path: string) => (el: HTMLElement | null) => {
    if (el === null) items.current.delete(path);
    else items.current.set(path, el);
  };

  const renderGroup = (parent: string, level: number): ReactNode => {
    const load = loads[parent];
    if (load === undefined || load.status === "loading") {
      return (
        <li role="none" className="tree-note">
          <span role="status">Loading…</span>
        </li>
      );
    }
    if (load.status === "error") {
      return (
        <li role="none" className="tree-note">
          <span role="alert">{load.message}</span>
        </li>
      );
    }
    if (load.nodes.length === 0) {
      return (
        <li role="none" className="tree-note">
          Nothing here yet.
        </li>
      );
    }
    const mine = rows.filter((r) => r.parent === parent && r.level === level);
    return mine.map((row) => {
      if (row.kind === "more") {
        return (
          <li
            key={row.path}
            role="treeitem"
            aria-level={row.level}
            aria-selected={false}
            tabIndex={active === row.path ? 0 : -1}
            ref={attach(row.path)}
            className="tree-item tree-more"
            onKeyDown={(e) => {
              onKeyDown(e, row);
            }}
            onClick={(e) => {
              onClick(e, row);
            }}
          >
            <div className="tree-row">
              <span className="tree-label">Show more</span>
              {load.moreLoading && <span role="status"> Loading…</span>}
              {load.moreError !== null && <span role="alert"> {load.moreError}</span>}
            </div>
          </li>
        );
      }
      const isOpen = open.has(row.path);
      const canOpen = expandable(row);
      const ref = row.node.ref;
      const labelled = [
        idOf(row.path, "label"),
        ...(ref?.private === true ? [idOf(row.path, "tag")] : []),
      ];
      return (
        <li
          key={row.path}
          role="treeitem"
          aria-level={row.level}
          aria-expanded={canOpen ? isOpen : undefined}
          aria-selected={ref?.kind === "entry" && ref.id === selectedId}
          aria-labelledby={labelled.join(" ")}
          tabIndex={active === row.path ? 0 : -1}
          ref={attach(row.path)}
          className="tree-item"
          onKeyDown={(e) => {
            onKeyDown(e, row);
          }}
          onClick={(e) => {
            onClick(e, row);
          }}
          onDoubleClick={(e) => {
            onDoubleClick(e, row);
          }}
        >
          <div className="tree-row">
            <span className="tree-twisty" aria-hidden="true">
              {canOpen ? (isOpen ? "▾" : "▸") : ""}
            </span>
            <span className="tree-label" id={idOf(row.path, "label")}>
              {row.node.label}
            </span>
            {row.node.count > 0 && <span className="tree-count">({row.node.count})</span>}
            {ref?.private === true && " "}
            {ref?.private === true && (
              <span className="tag tag-private" id={idOf(row.path, "tag")}>
                private
              </span>
            )}
          </div>
          {canOpen && isOpen && <ul role="group">{renderGroup(row.path, row.level + 1)}</ul>}
        </li>
      );
    });
  };

  const root = loads[""];
  if (root === undefined || root.status === "loading") {
    return (
      <p role="status" className="pane-note">
        Loading the tree…
      </p>
    );
  }
  if (root.status === "error") {
    return (
      <p role="alert" className="pane-note pane-error">
        {root.message}
      </p>
    );
  }
  if (root.nodes.length === 0) return <p className="pane-note">Nothing here yet.</p>;
  return (
    <ul role="tree" aria-label="Vault tree" className="tree">
      {renderGroup("", 1)}
    </ul>
  );
}

/** The key a group's fetch is made with: the last segment of its path. */
function parentKey(path: string): string {
  const at = path.lastIndexOf(SEP);
  return at === -1 ? path : path.slice(at + 1);
}

/** The vault tree. It starts over when its arrangement, project or the refresh signal changes. */
export function Tree(props: TreeProps) {
  const { refreshKey } = useShell();
  return <TreeView key={`${props.by}|${props.project ?? ""}|${String(refreshKey)}`} {...props} />;
}
