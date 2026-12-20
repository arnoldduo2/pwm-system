import type { Page } from "@playwright/test";
import { SEED, expect, type World } from "./world.js";

const nav = (page: Page, name: string | RegExp) =>
  page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name });

/**
 * Every page and state of the UI, reached the way the owner reaches it. A page cannot be opened
 * by its address: a load without a code holds no secret. Each ends on something only the loaded
 * view shows.
 */
export const VIEWS: readonly {
  readonly name: string;
  open(page: Page, world: World): Promise<void>;
}[] = [
  {
    name: "vault, tree open",
    async open(page) {
      const tree = page.getByRole("tree", { name: "Vault tree" });
      await tree.getByRole("treeitem", { name: SEED.project }).click();
      await tree.getByRole("treeitem", { name: "Constraints" }).click();
      await expect(tree.getByRole("treeitem", { name: SEED.entry.text })).toBeVisible();
    },
  },
  {
    name: "vault, an entry page",
    async open(page) {
      const tree = page.getByRole("tree", { name: "Vault tree" });
      await tree.getByRole("treeitem", { name: SEED.project }).click();
      await tree.getByRole("treeitem", { name: "Constraints" }).click();
      await tree.getByRole("treeitem", { name: SEED.entry.text }).click();
      await expect(page.getByRole("article", { name: `Entry ${SEED.entry.id}` })).toBeVisible();
    },
  },
  {
    name: "vault, a sensitive entry page",
    async open(page) {
      const tree = page.getByRole("tree", { name: "Vault tree" });
      await tree.getByRole("treeitem", { name: SEED.project }).click();
      await tree.getByRole("treeitem", { name: "Facts" }).click();
      await tree.getByRole("treeitem", { level: 3 }).first().click();
      await expect(page.getByRole("button", { name: "Show text" })).toBeVisible();
    },
  },
  {
    name: "vault, search results",
    async open(page) {
      await page.getByRole("searchbox", { name: "Search entries" }).fill("cart totals");
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await expect(page.getByRole("list", { name: "Results" })).toContainText(SEED.entry.text);
    },
  },
  {
    name: "vault, list",
    async open(page) {
      await page.getByRole("button", { name: "List", exact: true }).click();
      await expect(page.getByRole("list", { name: "Results" })).toContainText(SEED.entry.text);
    },
  },
  {
    name: "decisions, a decision open",
    async open(page) {
      await nav(page, "Decisions").click();
      await page.getByRole("link", { name: SEED.decision.text }).click();
      await expect(page.getByRole("article", { name: `Entry ${SEED.decision.id}` })).toBeVisible();
    },
  },
  {
    name: "proposals, a proposal open",
    async open(page) {
      await nav(page, /^Proposals/).click();
      await page.getByRole("button", { name: "Open proposal p2" }).click();
      await expect(page.getByRole("region", { name: "Proposal p2" })).toBeVisible();
    },
  },
  {
    name: "the confirm dialog",
    async open(page) {
      await nav(page, /^Proposals/).click();
      await page.getByRole("button", { name: "Open proposal p2" }).click();
      await page.getByRole("button", { name: "Approve proposal p2" }).click();
      await expect(page.getByRole("dialog")).toContainText("Status: open.");
    },
  },
  {
    name: "sessions, a session open",
    async open(page) {
      await nav(page, "Sessions").click();
      await page
        .getByRole("table", { name: "Sessions" })
        .getByRole("link", { name: SEED.record })
        .click();
      await expect(page.getByRole("article", { name: SEED.record })).toContainText(SEED.checkpoint);
    },
  },
  {
    name: "sessions, search results",
    async open(page) {
      await nav(page, "Sessions").click();
      await page.getByRole("searchbox", { name: "Search session records" }).fill("checkout");
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await expect(page.getByRole("list", { name: "Search results" })).toContainText(SEED.record);
    },
  },
  {
    name: "a session record page",
    async open(page) {
      await nav(page, "Sessions").click();
      await page.getByRole("searchbox", { name: "Search session records" }).fill("checkout");
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await page.getByRole("list", { name: "Search results" }).getByRole("link").click();
      await expect(page.getByRole("heading", { name: "Session record" })).toBeVisible();
      await expect(page.getByRole("article", { name: SEED.record })).toContainText(SEED.document);
    },
  },
  {
    name: "documents, a document open",
    async open(page) {
      await nav(page, "Documents").click();
      await page.getByRole("link", { name: SEED.document }).click();
      await expect(page.getByRole("article", { name: SEED.document })).toContainText(
        "Use SQLite with immutable revisions.",
      );
    },
  },
  {
    name: "review queue, an item open",
    async open(page) {
      await nav(page, /^Review queue/).click();
      await page.getByRole("button", { name: "Open review item 2" }).click();
      await expect(page.getByRole("region", { name: "Review item 2" })).toContainText(
        "Where it came from",
      );
    },
  },
  {
    name: "review queue, a finding open",
    async open(page) {
      await nav(page, /^Review queue/).click();
      await page.getByRole("tab", { name: /^Findings/ }).click();
      await page.getByRole("button", { name: "Open finding p2" }).click();
      await expect(page.getByRole("button", { name: /^Close/ })).toBeVisible();
    },
  },
  {
    name: "system",
    async open(page) {
      await nav(page, "System").click();
      await expect(page.getByRole("table", { name: "Store" })).toBeVisible();
    },
  },
  {
    name: "graph, drawn",
    async open(page) {
      await nav(page, "Graph").click();
      await page.getByRole("combobox", { name: "Project" }).selectOption({ label: SEED.project });
      await expect(page.getByRole("img", { name: /^Graph of \d+ nodes/ })).toBeVisible();
    },
  },
  {
    name: "graph, list view with a node open",
    async open(page) {
      await nav(page, "Graph").click();
      await page.getByRole("combobox", { name: "Project" }).selectOption({ label: SEED.project });
      await page.getByRole("tab", { name: "List view" }).click();
      await page.getByRole("button", { name: `Details of ${SEED.entry.text}` }).click();
      await expect(page.getByRole("button", { name: "Close the node details" })).toBeVisible();
    },
  },
  {
    name: "the fresh link state",
    async open(page) {
      await page.reload();
      await expect(page.getByRole("alert")).toContainText("Open a fresh link");
    },
  },
];
