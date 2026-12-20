import type { Page } from "@playwright/test";
import { SEED, connect, expect, origin, test } from "./world.js";

const FRESH_LINK = "Open a fresh link: press Enter in the terminal running brain ui.";

const nav = (page: Page, name: string | RegExp) =>
  page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name });

/** The count in a row of one of the System page's tables. */
const count = (page: Page, table: string, row: string) =>
  page.getByRole("table", { name: table }).getByRole("row", { name: row }).getByRole("cell");

test("the link's code is spent on arrival and nothing is kept in the browser", async ({ page }) => {
  expect(new URL(page.url()).hash).toBe("");
  expect(new URL(page.url()).search).toBe("");
  const kept = await page.evaluate(() => ({
    local: window.localStorage.length,
    session: window.sessionStorage.length,
    cookie: document.cookie,
  }));
  expect(kept).toEqual({ local: 0, session: 0, cookie: "" });
  expect(await page.context().cookies()).toEqual([]);
});

test("the vault tree loads and an entry opens from it", async ({ page }) => {
  await expect(page).toHaveURL(/\/vault$/);
  const tree = page.getByRole("tree", { name: "Vault tree" });
  await tree.getByRole("treeitem", { name: SEED.project }).click();
  await tree.getByRole("treeitem", { name: "Constraints" }).click();
  await tree.getByRole("treeitem", { name: SEED.entry.text }).click();

  await expect(page).toHaveURL(new RegExp(`/vault/entry/${SEED.entry.id}$`));
  const entry = page.getByRole("article", { name: `Entry ${SEED.entry.id}` });
  await expect(entry).toContainText(SEED.entry.text);
  await expect(entry.getByRole("list", { name: "Triggers" })).toContainText("cart totals");
  await expect(tree.getByRole("treeitem", { name: SEED.entry.text })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("a sensitive entry stays hidden until it is shown", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Vault tree" });
  await tree.getByRole("treeitem", { name: SEED.project }).click();
  await tree.getByRole("treeitem", { name: "Facts" }).click();
  await expect(page.getByRole("main")).not.toContainText("marmalade");
});

test("session search finds a seeded record and opens it", async ({ page, world }) => {
  await nav(page, "Sessions").click();
  await expect(
    page.getByRole("table", { name: "Sessions" }).getByRole("link", { name: SEED.record }),
  ).toBeVisible();

  await page.getByRole("searchbox", { name: "Search session records" }).fill("checkout");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const found = page.getByRole("list", { name: "Search results" }).getByRole("link");
  await expect(found).toHaveText([SEED.record]);

  await found.click();
  await expect(page).toHaveURL(new RegExp(`/records/${world.recordId}$`));
  const record = page.getByRole("article", { name: SEED.record });
  await expect(record.getByRole("list", { name: "Entries" })).toContainText(SEED.entry.text);
  await expect(record.getByRole("list", { name: "Documents" })).toContainText(SEED.document);
});

test("a session page and a document page open from their lists", async ({ page, world }) => {
  await nav(page, "Sessions").click();
  await page
    .getByRole("table", { name: "Sessions" })
    .getByRole("link", { name: SEED.record })
    .click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${world.session}$`));
  await expect(
    page.getByRole("article", { name: SEED.record }).getByRole("list", { name: "Checkpoints" }),
  ).toContainText(SEED.checkpoint);

  await nav(page, "Documents").click();
  await page.getByRole("link", { name: SEED.document }).click();
  await expect(page).toHaveURL(new RegExp(`/documents/${world.documentId}$`));
  await expect(page.getByRole("article", { name: SEED.document })).toContainText(
    "Use SQLite with immutable revisions.",
  );
});

test("the decisions page lists the seeded decision", async ({ page }) => {
  await nav(page, "Decisions").click();
  await page.getByRole("link", { name: SEED.decision.text }).click();
  await expect(page).toHaveURL(new RegExp(`/decisions/${SEED.decision.id}$`));
  await expect(page.getByRole("article", { name: `Entry ${SEED.decision.id}` })).toBeVisible();
});

test("the graph page draws the chosen project", async ({ page }) => {
  await nav(page, "Graph").click();
  await expect(page.getByRole("tabpanel", { name: "Graph" })).toContainText("Choose a project");
  await page.getByRole("combobox", { name: "Project" }).selectOption({ label: SEED.project });

  const stage = page.getByRole("img", { name: /^Graph of \d+ nodes and \d+ links\./ });
  await expect(stage).toBeVisible();
  const label = (await stage.getAttribute("aria-label")) ?? "";
  const [nodes, links] = (/Graph of (\d+) nodes and (\d+) links/.exec(label) ?? [])
    .slice(1)
    .map(Number);
  expect(nodes).toBeGreaterThanOrEqual(8);
  expect(links).toBeGreaterThanOrEqual(7);
  // Drawn, not only mounted: some pixel of the canvases cytoscape made is painted.
  await expect
    .poll(() =>
      stage.evaluate((box) =>
        [...box.querySelectorAll("canvas")].some((canvas) => {
          const pixels = canvas
            .getContext("2d")
            ?.getImageData(0, 0, canvas.width, canvas.height).data;
          return pixels !== undefined && pixels.some((value, i) => i % 4 === 3 && value !== 0);
        }),
      ),
    )
    .toBe(true);

  // The same content as tables, for anyone who cannot use the drawing.
  await page.getByRole("tab", { name: "List view" }).click();
  const list = page.getByRole("tabpanel", { name: "List view" });
  await expect(list.getByRole("table").first()).toContainText(SEED.entry.text);
  await expect(list.getByRole("table").first()).toContainText(SEED.record);
});

test("the system page shows the seeded counts", async ({ page }) => {
  await nav(page, "System").click();
  await expect(count(page, "Store", "Entries, in force")).toHaveText("4");
  await expect(count(page, "Store", "Documents")).toHaveText("1");
  await expect(count(page, "Store", "Session records")).toHaveText("1");
  await expect(count(page, "Store", "Proposals, open")).toHaveText("2");
  await expect(count(page, "Store", "Review items, open")).toHaveText("2");
  await expect(
    page.getByRole("table", { name: "Hosts" }).getByRole("row", { name: "Claude Code" }),
  ).toContainText("seen");
  await expect(
    page.getByRole("table", { name: "Hosts" }).getByRole("row", { name: "Codex" }),
  ).toContainText("not seen here");
  await expect(page.getByRole("img", { name: /^System flow\./ })).toBeVisible();
});

test("a reload without a code shows the fresh link state", async ({ page }) => {
  await page.reload();
  await expect(page.getByRole("alert")).toHaveText(FRESH_LINK);
  await expect(page.getByRole("navigation", { name: "Pages" })).toHaveCount(0);
});

test("a link works once, and using one cancels every other unused link", async ({
  page,
  browser,
  world,
}) => {
  const first = world.ui.link();
  const other = world.ui.link();
  const context = await browser.newContext();
  try {
    const second = await context.newPage();
    await second.goto(first);
    await expect(second.getByRole("navigation", { name: "Pages" })).toBeVisible();

    // The spent link, and the one that was still out when it was used, are both refused.
    for (const link of [first, other]) {
      const third = await context.newPage();
      await third.goto(link);
      await expect(third.getByRole("alert")).toHaveText(FRESH_LINK);
      await third.close();
    }

    // A link asked for afterwards connects a second browser, and the first one still works.
    const fourth = await context.newPage();
    await connect(fourth, world);
    await nav(page, "System").click();
    await expect(count(page, "Store", "Documents")).toHaveText("1");
  } finally {
    await context.close();
  }
});

test("cutting connections off sends a working page to the fresh link state", async ({
  page,
  world,
}) => {
  await nav(page, "System").click();
  await expect(count(page, "Store", "Documents")).toHaveText("1");

  world.ui.revoke();
  const refused = page.waitForResponse((r) => r.url().includes("/api/") && r.status() === 401);
  await page.getByRole("button", { name: "Refresh" }).click();
  expect(await (await refused).json()).toEqual({ error: "no-secret" });
  await expect(page.getByRole("alert")).toHaveText(FRESH_LINK);

  // The server itself still runs: a link asked for after the cut connects again.
  await connect(page, world);
  await expect(page).toHaveURL(`${origin(world)}/vault`);
});

// Last of the tests that read the store: it is the one that changes it.
test("a proposal is approved through the confirm dialog and leaves the queue", async ({ page }) => {
  await expect(nav(page, "Proposals 2 open")).toBeVisible();
  await nav(page, /^Proposals/).click();
  const pending = page.getByRole("table", { name: "Proposals" });
  await expect(pending.getByRole("row")).toHaveCount(3);
  await page.getByRole("button", { name: "Open proposal p1" }).click();
  await page.getByRole("button", { name: "Approve proposal p1" }).click();

  const dialog = page.getByRole("dialog", { name: "Approve proposal p1?" });
  await expect(dialog).toContainText(`Text: "${SEED.proposal}"`);
  await expect(dialog).toContainText("Recorded in the audit log as owner-ui.");
  const changed = page.waitForResponse(
    (r) => r.url().endsWith("/api/changes") && r.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "Approve proposal p1" }).click();
  expect((await changed).status()).toBe(200);

  await expect(dialog).toBeHidden();
  await expect(page.getByRole("tab", { name: "Pending (1)" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Approved (1)" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open proposal p1" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open proposal p2" })).toBeVisible();
  await expect(nav(page, "Proposals 1 open")).toBeVisible();

  // What it became: an entry in the vault, counted on the system page.
  await page.getByRole("tab", { name: "Approved (1)" }).click();
  await expect(page.getByRole("table", { name: "Proposals" })).toContainText(SEED.proposal);
  await nav(page, "System").click();
  await expect(count(page, "Store", "Entries, in force")).toHaveText("5");
  await expect(count(page, "Store", "Proposals, open")).toHaveText("1");
});
