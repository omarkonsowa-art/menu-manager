import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";
import { chromiumPath } from "../scripts/perf-menu";

/**
 * Keyboard behaviour of the dashboard's in-page dialogs (audit P2 #6), in Chromium: focus moves in on
 * open, Tab stays inside, Escape closes, and focus goes back to the button that opened it.
 */
let browser: Browser;
let page: Page;

// A dialog drawn the way the dashboard draws them: a backdrop that closes on click, a .dialog inside.
const HTML = `<!doctype html><body>
<button id="open">Put the catalog back to this</button><button id="other">Other</button>
<script>
document.getElementById("open").addEventListener("click", () => {
  const back = document.createElement("div");
  back.className = "dialog-backdrop";
  back.innerHTML = '<div class="dialog"><h2>Put the catalog back?</h2><p>Text</p><button class="ghost" id="cancel">Cancel</button><button id="ok">Put it back</button></div>';
  back.addEventListener("click", () => back.remove());
  back.querySelector(".dialog").addEventListener("click", (e) => e.stopPropagation());
  back.querySelector("#cancel").addEventListener("click", () => back.remove());
  document.body.append(back);
});
</script></body>`;

const active = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);

beforeAll(async () => {
  const bundle = await build({
    stdin: { contents: `import { installDialogFocus } from "./apps/dashboard/src/dialogFocus"; installDialogFocus();`, resolveDir: fileURLToPath(new URL("..", import.meta.url)), loader: "ts" },
    bundle: true,
    write: false,
    format: "iife",
  });
  browser = await chromium.launch({ executablePath: chromiumPath() });
  page = await browser.newPage();
  await page.setContent(HTML);
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
});

afterAll(async () => {
  await browser?.close();
});

describe("dashboard dialogs and the keyboard", () => {
  it("moves focus into the dialog and marks it modal", async () => {
    await page.focus("#open");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".dialog");
    expect(await active()).toBe("cancel");
    expect(await page.getAttribute(".dialog", "aria-modal")).toBe("true");
    expect(await page.getAttribute(".dialog", "role")).toBe("dialog");
    expect(await page.getAttribute(".dialog", "aria-label")).toBe("Put the catalog back?");
  });

  it("keeps Tab and Shift+Tab inside it", async () => {
    await page.keyboard.press("Tab");
    expect(await active()).toBe("ok");
    await page.keyboard.press("Tab");
    expect(await active()).toBe("cancel");
    await page.keyboard.press("Shift+Tab");
    expect(await active()).toBe("ok");
  });

  it("closes on Escape and gives focus back to the button that opened it", async () => {
    await page.keyboard.press("Escape");
    expect(await page.locator(".dialog").count()).toBe(0);
    await expect.poll(active).toBe("open");
  });

  it("gives focus back after Cancel too", async () => {
    await page.keyboard.press("Enter");
    await page.waitForSelector(".dialog");
    await page.click("#cancel");
    expect(await page.locator(".dialog").count()).toBe(0);
    await expect.poll(active).toBe("open");
  });
});
