import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { VIEWS } from "./views.js";
import { SEED, expect, test } from "./world.js";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/**
 * What axe finds on the page as it stands. One finding is left out: an open tree item holds its
 * children, so axe reads their text as text the item's own name lacks. The item's name is its
 * own label, as a tree item's must be.
 */
async function violations(page: Page): Promise<string[]> {
  const result = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  return result.violations.flatMap((found) =>
    found.nodes
      .filter(
        (node) =>
          !(
            found.id === "label-content-name-mismatch" &&
            /^<li role="treeitem"[^>]* aria-expanded="true"/.test(node.html)
          ),
      )
      .map((node) => `${found.id}: ${node.html.slice(0, 160)}`),
  );
}

interface Walked {
  /** The controls Tab stopped on that showed no focus ring. */
  readonly unmarked: string[];
  /** The controls on the page that Tab never reached. */
  readonly missed: string[];
  readonly stops: number;
}

/**
 * Presses Tab from the top of the page until focus comes round again, then compares where it
 * stopped with every control the page shows. A tree or a tab list is one stop: the arrow keys
 * move inside it, and they have tests of their own below.
 */
async function walk(page: Page): Promise<Walked> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    Object.assign(window, { tabStops: [], tabUnmarked: [] });
  });
  for (let presses = 0; presses < 300; presses++) {
    await page.keyboard.press("Tab");
    const round = await page.evaluate(() => {
      const el = document.activeElement;
      const { tabStops, tabUnmarked } = window as unknown as {
        tabStops: Element[];
        tabUnmarked: string[];
      };
      if (el === null || el === document.body) return false;
      if (tabStops.includes(el)) return tabStops[0] === el;
      tabStops.push(el);
      const ringed = (at: Element | null): boolean => {
        if (at === null) return false;
        const style = getComputedStyle(at);
        return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2;
      };
      // The ring is on the control, on a tree item's own row, or round the top search field.
      const marked =
        ringed(el) ||
        ringed(el.querySelector(":scope > .tree-row")) ||
        ringed(el.closest(".top-search"));
      if (!marked) tabUnmarked.push(el.outerHTML.slice(0, 160));
      return false;
    });
    if (round) break;
  }
  return page.evaluate(() => {
    const { tabStops, tabUnmarked } = window as unknown as {
      tabStops: Element[];
      tabUnmarked: string[];
    };
    // Under an open modal dialog the rest of the page is out of reach, as it should be.
    const within = document.querySelector("dialog[open]") ?? document;
    const controls = [
      ...within.querySelectorAll("a[href], button, input, select, textarea, [tabindex]"),
    ].filter(
      (el) =>
        el instanceof HTMLElement &&
        el.tabIndex >= 0 &&
        !el.matches(":disabled") &&
        el.getClientRects().length > 0,
    );
    return {
      unmarked: tabUnmarked,
      missed: controls
        .filter((el) => !tabStops.includes(el))
        .map((el) => el.outerHTML.slice(0, 160)),
      stops: tabStops.length,
    };
  });
}

const focusOn = (locator: Locator) => expect(locator).toBeFocused();

for (const scheme of ["dark", "light"] as const) {
  test.describe(`axe, ${scheme} theme`, () => {
    test.use({ colorScheme: scheme });
    for (const view of VIEWS) {
      test(view.name, async ({ page, world }) => {
        await view.open(page, world);
        expect(await violations(page)).toEqual([]);
      });
    }
  });
}

test.describe("keyboard reach", () => {
  for (const view of VIEWS) {
    test(view.name, async ({ page, world }) => {
      await view.open(page, world);
      const walked = await walk(page);
      expect(walked.missed).toEqual([]);
      expect(walked.unmarked).toEqual([]);
      if (view.name !== "the fresh link state") expect(walked.stops).toBeGreaterThan(3);
    });
  }
});

test.describe("keyboard use", () => {
  test("the skip link is the first stop and moves focus to the page's content", async ({
    page,
  }) => {
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to main content" });
    await focusOn(skip);
    await expect(skip).toBeInViewport();
    await page.keyboard.press("Enter");
    await focusOn(page.getByRole("main"));
  });

  test("the top bar and the page list are reached in order", async ({ page }) => {
    const nav = page.getByRole("navigation", { name: "Pages" });
    const order = [
      page.getByRole("link", { name: "Skip to main content" }),
      page.getByRole("combobox", { name: "Project" }),
      page.getByRole("searchbox", { name: "Search memory" }),
      page.getByRole("button", { name: "Refresh" }),
      nav.getByRole("link", { name: "Graph" }),
      nav.getByRole("link", { name: "Vault" }),
      nav.getByRole("link", { name: "Decisions" }),
      nav.getByRole("link", { name: /^Proposals/ }),
      nav.getByRole("link", { name: "Sessions" }),
      nav.getByRole("link", { name: "Documents" }),
      nav.getByRole("link", { name: /^Review queue/ }),
      nav.getByRole("link", { name: "System" }),
    ];
    for (const stop of order) {
      await page.keyboard.press("Tab");
      await focusOn(stop);
    }
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: "System" })).toBeVisible();
  });

  test("Ctrl K focuses the search field and Enter searches the vault", async ({ page }) => {
    await page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("link", { name: "System" })
      .click();
    await page.keyboard.press("Control+k");
    await focusOn(page.getByRole("searchbox", { name: "Search memory" }));
    await page.keyboard.type("cart totals");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/vault$/);
    await expect(page.getByRole("list", { name: "Results" })).toContainText(SEED.entry.text);
  });

  test("the vault tree opens an entry with the arrow keys and Enter", async ({ page }) => {
    const tree = page.getByRole("tree", { name: "Vault tree" });
    const shop = tree.getByRole("treeitem", { name: SEED.project });
    await shop.focus();
    await page.keyboard.press("ArrowRight");
    await expect(shop).toHaveAttribute("aria-expanded", "true");
    // The children come from the server: the next key waits until they are on the page.
    await expect(tree.getByRole("treeitem", { name: "Decisions" })).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await focusOn(tree.getByRole("treeitem", { name: "Decisions" }));
    const constraints = tree.getByRole("treeitem", { name: "Constraints" });
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
    await focusOn(constraints);
    await page.keyboard.press("ArrowRight");
    await expect(constraints).toHaveAttribute("aria-expanded", "true");
    await expect(tree.getByRole("treeitem", { name: SEED.entry.text })).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await focusOn(tree.getByRole("treeitem", { name: SEED.entry.text }));
    await page.keyboard.press("Enter");
    await expect(page.getByRole("article", { name: `Entry ${SEED.entry.id}` })).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await focusOn(constraints);
    await page.keyboard.press("ArrowLeft");
    await expect(constraints).toHaveAttribute("aria-expanded", "false");
  });

  test("tab lists move with the arrow keys", async ({ page }) => {
    await page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("link", { name: /^Review queue/ })
      .click();
    await page.getByRole("tab", { name: /^Review items/ }).focus();
    await page.keyboard.press("ArrowRight");
    await focusOn(page.getByRole("tab", { name: /^Disputes/, selected: true }));
    await page.keyboard.press("End");
    await focusOn(page.getByRole("tab", { name: /^Findings/, selected: true }));
    await expect(page.getByRole("table", { name: "Findings" })).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await focusOn(page.getByRole("tab", { name: /^Review items/, selected: true }));

    await page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("link", { name: /^Proposals/ })
      .click();
    await page.getByRole("tab", { name: /^Pending/ }).focus();
    await page.keyboard.press("ArrowRight");
    await focusOn(page.getByRole("tab", { name: /^Approved/, selected: true }));
  });

  test("the confirm dialog holds focus, closes on Escape and gives focus back", async ({
    page,
  }) => {
    await page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("link", { name: /^Proposals/ })
      .click();
    await page.getByRole("button", { name: "Open proposal p2" }).focus();
    await page.keyboard.press("Enter");
    const opener = page.getByRole("button", { name: "Approve proposal p2" });
    await opener.focus();
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog", { name: "Approve proposal p2?" });
    await focusOn(dialog.getByRole("button", { name: "Cancel" }));
    await expect(dialog).toContainText("Status: open.");
    // Tab goes round inside the dialog: nothing behind it takes focus.
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      expect(
        await page.evaluate(() => {
          const at = document.activeElement;
          return at === null || at === document.body || at.closest("dialog[open]") !== null;
        }),
      ).toBe(true);
    }
    // The fields are worked from the keyboard, and the text asked for again.
    const reason = dialog.getByRole("textbox", { name: "Reason (optional)" });
    await reason.focus();
    await page.keyboard.type("checked by keyboard");
    await expect(dialog).toContainText("checked by keyboard");

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await focusOn(opener);

    // Cancel does the same, and nothing was changed either time.
    await page.keyboard.press("Enter");
    await focusOn(dialog.getByRole("button", { name: "Cancel" }));
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await focusOn(opener);
    await expect(page.getByRole("tab", { name: "Pending (2)" })).toBeVisible();
  });

  for (const drawer of [
    { page: /^Proposals/, open: "Open proposal p2", close: "Close the proposal" },
    { page: /^Review queue/, open: "Open review item 2", close: "Close the review item" },
    {
      page: "Graph",
      open: `Details of ${SEED.entry.text}`,
      close: "Close the node details",
      list: true,
    },
  ]) {
    test(`a drawer closes from the keyboard and gives focus back: ${drawer.open}`, async ({
      page,
    }) => {
      await page
        .getByRole("navigation", { name: "Pages" })
        .getByRole("link", { name: drawer.page })
        .click();
      if (drawer.list === true) {
        await page.getByRole("combobox", { name: "Project" }).selectOption({ label: SEED.project });
        await page.getByRole("tab", { name: "List view" }).click();
      }
      const opener = page.getByRole("button", { name: drawer.open });
      await opener.focus();
      await page.keyboard.press("Enter");
      const close = page.getByRole("button", { name: drawer.close });
      await close.focus();
      await page.keyboard.press("Enter");
      await expect(close).toHaveCount(0);
      await focusOn(opener);

      await page.keyboard.press("Enter");
      await expect(close).toBeVisible();
      await close.focus();
      await page.keyboard.press("Escape");
      await expect(close).toHaveCount(0);
      await focusOn(opener);
    });
  }
});
