import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { chromiumPath } from "../scripts/perf-menu";

/**
 * Keyboard behaviour of the dashboard's real dialog components (audit retest P2 #7: keep the catalog
 * restore and multi-branch publish checks, and extend them to the other dialogs). The confirmation
 * pop-up (archive, discard, rename), the form dialog every add/edit screen uses, a select inside a
 * dialog, and the dish drawer, drawn with the dashboard's own React components in Chromium.
 * The last block checks every dialog in the dashboard's source is drawn so these rules reach it.
 */
let browser: Browser;
let page: Page;

const active = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent?.trim() || document.activeElement?.tagName);
const dialogs = () => page.locator(".dialog").count();

beforeAll(async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./fixtures/dialogs-app.tsx", import.meta.url))],
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', __CLIENT_JS__: '""' },
    loader: { ".css": "empty" },
    logLevel: "silent",
  });
  browser = await chromium.launch({ executablePath: chromiumPath() });
  page = await browser.newPage();
  // The dashboard's styles, so visibility checks (offsetParent) behave as they do in the app.
  const css = readFileSync(new URL("../apps/dashboard/src/styles.css", import.meta.url), "utf8");
  await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body><div id="root"></div></body></html>`);
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
  await page.waitForSelector("#archive");
});

afterAll(async () => {
  await browser?.close();
});

describe("the confirmation pop-up", () => {
  it("opens modal and labelled, with focus inside", async () => {
    await page.focus("#archive");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".confirm-dialog");
    expect(await page.getAttribute(".dialog", "aria-modal")).toBe("true");
    expect(await page.getAttribute(".dialog", "role")).toBe("dialog");
    expect(await page.getAttribute(".dialog", "aria-label")).toBe("Archive this item?");
    expect(await active()).toBe("Cancel");
  });

  it("keeps Tab inside, both ways", async () => {
    await page.keyboard.press("Tab");
    expect(await active()).toBe("Archive");
    await page.keyboard.press("Tab");
    expect(await active()).toBe("Cancel");
    await page.keyboard.press("Shift+Tab");
    expect(await active()).toBe("Archive");
  });

  it("Escape backs out (no answer) and focus returns to the trigger", async () => {
    await page.keyboard.press("Escape");
    expect(await dialogs()).toBe(0);
    expect(await page.evaluate(() => window.answers.at(-1))).toBeNull();
    await expect.poll(active).toBe("archive");
  });

  it("Enter on the confirm button answers, and focus returns", async () => {
    await page.keyboard.press("Enter");
    await page.waitForSelector(".confirm-dialog");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    expect(await dialogs()).toBe(0);
    expect(await page.evaluate(() => window.answers.at(-1))).toBe("ok");
    await expect.poll(active).toBe("archive");
  });

  it("a question with a field puts focus in the field and Enter sends the text", async () => {
    await page.focus("#rename");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".confirm-dialog input");
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("INPUT");
    await page.keyboard.press("End");
    await page.keyboard.type(" & Charcoal");
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.answers.at(-1))).toBe("Grills & Charcoal");
    await expect.poll(active).toBe("rename");
  });
});

describe("the add/edit form dialog", () => {
  it("puts focus in its first field", async () => {
    await page.focus("#new-dish");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".dialog");
    expect(await active()).toBe("dish-name");
    expect(await page.getAttribute(".dialog", "aria-label")).toBe("New dish");
  });

  it("Escape in an open select closes only the select", async () => {
    await page.keyboard.press("Tab");
    expect(await active()).toBe("Section");
    await page.keyboard.press("ArrowDown");
    await page.waitForSelector('[role="listbox"]');
    await page.keyboard.press("Escape");
    expect(await page.locator('[role="listbox"]').count()).toBe(0);
    expect(await dialogs()).toBe(1);
    expect(await active()).toBe("Section");
  });

  it("then Escape closes the dialog and focus returns to its button", async () => {
    await page.keyboard.press("Escape");
    expect(await dialogs()).toBe(0);
    await expect.poll(active).toBe("new-dish");
  });

  it("wraps Tab from the last control to the first", async () => {
    await page.keyboard.press("Enter");
    await page.waitForSelector(".dialog");
    await page.keyboard.press("Shift+Tab");
    expect(await active()).toBe("Add");
    await page.keyboard.press("Tab");
    expect(await active()).toBe("dish-name");
    await page.keyboard.press("Escape");
    await expect.poll(active).toBe("new-dish");
  });
});

describe("the dish drawer", () => {
  it("opens modal with focus in its first field and keeps Tab inside", async () => {
    await page.focus("#edit-dish");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".drawer");
    expect(await page.getAttribute(".drawer", "aria-modal")).toBe("true");
    expect(await active()).toBe("drawer-name");
    await page.keyboard.press("Shift+Tab");
    expect(await active()).toBe("drawer-close");
    await page.keyboard.press("Tab");
    expect(await active()).toBe("drawer-name");
  });

  it("is closed by its own Escape once (it may ask about unsaved changes), and focus returns", async () => {
    // The drawer's own Escape handler, as ItemDrawer has; the shared one leaves the drawer to it.
    await page.evaluate(() => document.addEventListener("keydown", (e) => e.key === "Escape" && !e.defaultPrevented && !document.querySelector('.drawer [aria-haspopup][aria-expanded="true"]') && (document.querySelector(".drawer-scrim") as HTMLElement | null)?.click()));
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowDown");
    await page.waitForSelector('[role="listbox"]');
    await page.keyboard.press("Escape");
    expect(await page.locator(".drawer").count()).toBe(1);
    await page.keyboard.press("Escape");
    expect(await page.locator(".drawer").count()).toBe(0);
    expect(await page.evaluate(() => window.closedDrawer)).toBe(1);
    await expect.poll(active).toBe("edit-dish");
  });
});

describe("every dialog in the dashboard", () => {
  const src = fileURLToPath(new URL("../apps/dashboard/src", import.meta.url));
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".tsx") ? [join(dir, e.name)] : []));
  // Each backdrop with the dialog drawn inside it: the backdrop's line, then the next few lines.
  const found = files(src).flatMap((f) => {
    const code = readFileSync(f, "utf8");
    return [...code.matchAll(/<div className="dialog-backdrop"/g)].map((m) => {
      const rest = code.slice(m.index);
      return { where: `${f.slice(src.length + 1)}:${code.slice(0, m.index).split("\n").length}`, backdrop: rest.slice(0, rest.indexOf("\n")), inside: rest.slice(0, 700) };
    });
  });

  it("finds them all", () => {
    expect(found.length).toBeGreaterThanOrEqual(19);
    expect(found.filter((d) => !/className="dialog[ "]/.test(d.inside)).map((d) => d.where)).toEqual([]);
  });

  it("closes on a backdrop click, so Escape closes it", () => {
    expect(found.filter((d) => !/onClick=/.test(d.backdrop)).map((d) => d.where)).toEqual([]);
  });

  it("keeps clicks inside from closing it", () => {
    expect(found.filter((d) => !/onClick=\{\(e\) => e\.stopPropagation\(\)\}/.test(d.inside)).map((d) => d.where)).toEqual([]);
  });

  it("has a name for screen readers: its own label or a heading to take it from", () => {
    expect(found.filter((d) => !/aria-label=/.test(d.inside) && !/<h2/.test(d.inside)).map((d) => d.where)).toEqual([]);
  });
});
