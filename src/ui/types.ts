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
