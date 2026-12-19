import type { BrainService } from "../service/brain-service.js";
import type { ReadDb } from "./read-db.js";

/** What a route is given. `db` is a read-only connection opened for this one request. */
export interface RouteContext {
  readonly db: ReadDb;
  readonly service: BrainService;
  readonly url: URL;
  /** The parsed JSON body of a POST; undefined for a GET. */
  readonly body: unknown;
  /** The `:name` segments of the route pattern. */
  readonly params: Readonly<Record<string, string>>;
}

/** A route returns what is sent back as JSON, or throws. */
export type Route = (ctx: RouteContext) => unknown;

export interface UiServerOptions {
  readonly service: BrainService;
  /** 0 or absent: any free port. */
  readonly port?: number | undefined;
  /** Where the built front end lives. Nothing is served from it yet. */
  readonly staticDir: string;
  readonly now: () => Date;
}

export interface UiServer {
  readonly port: number;
  /** A link carrying a fresh one-time code. */
  link(): string;
  close(): Promise<void>;
}

/** What `brain ui` asks the host process to start. */
export interface StartUiOptions {
  readonly port: number | undefined;
  readonly open: boolean;
}

/** A pointer to something else in the store, as the UI shows and follows it. */
export interface Ref {
  readonly id: string;
  readonly kind: "entry" | "session" | "record" | "document" | "proposal" | "project";
  /** What to call it. `"sensitive entry"` for a sensitive item: its words never travel here. */
  readonly label: string;
  /** The row is gone or was forgotten: a dangling link. */
  readonly missing?: true;
  /** It belongs to a private project. */
  readonly private?: true;
}

export type EntryRowState = "active" | "archived" | "superseded" | "disputed";

export interface EntryRow {
  readonly id: string;
  readonly type: string;
  readonly scope: string;
  readonly projectId: string | null;
  readonly state: EntryRowState;
  readonly critical: boolean;
  readonly unconfirmed: boolean;
  readonly sensitive: boolean;
  readonly private: boolean;
  /** Null when the entry is sensitive: the text leaves only through the reveal route. */
  readonly text: string | null;
  readonly confidence: number;
  readonly updatedAt: string;
  readonly source: { readonly host: string | null; readonly sessionId: string | null };
}

export interface EntryPage extends EntryRow {
  readonly triggers: string[];
  readonly revisions: { revision: number; at: string; reason: string | null }[];
  readonly evidence: { kind: string; pointer: string | null; ref?: Ref }[];
  readonly replaces: Ref[];
  readonly replacedBy: Ref | null;
  readonly variantOf: Ref | null;
  readonly dependsOn: Ref[];
  readonly disputes: Ref[];
  readonly linkedFrom: Ref[];
  readonly decision: unknown;
  readonly skill: unknown;
}
