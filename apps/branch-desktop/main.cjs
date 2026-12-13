// Crumb Branch for Windows: the Incoming orders screen in its own window, with silent printing to
// the branch's receipt printer, sound that plays without a tap, and the screen kept awake.
"use strict";
const { app, BrowserWindow, ipcMain, powerSaveBlocker, shell, Menu } = require("electron");
const { sendJob } = require("./printer.cjs");

const fs = require("node:fs");
const path = require("node:path");

const LIVE = "https://admin.crumblabs.app";
const STAGING = "https://admin-test.crumblabs.app";
/** The app's own choice of live or staging, kept beside its other data on this PC. */
const configFile = () => path.join(app.getPath("userData"), "crumb-branch.json");
function savedUrl() {
  try {
    return JSON.parse(fs.readFileSync(configFile(), "utf8")).url || null;
  } catch {
    return null;
  }
}
function saveUrl(url) {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify({ url }));
}
/** Where the dashboard lives: --url= or CRUMB_URL, else what the menu last chose, else live. */
const start = () => (process.argv.find((a) => a.startsWith("--url=")) || "").slice(6) || process.env.CRUMB_URL || savedUrl() || LIVE;
let HOME = new URL(LIVE);
/** Pages that stay in the app: the dashboard and the console, live or staging. Anything else opens in the browser. */
const OWN = /^(admin|dispatch)(-test)?\.crumblabs\.app$/;
const isOwn = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? OWN.test(u.hostname) : u.hostname === HOME.hostname;
  } catch {
    return false;
  }
};

// The new-order chime must play on its own, with nobody tapping first.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

function open() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: "#f3eee6",
    title: "Crumb Branch",
    autoHideMenuBar: true,
    webPreferences: { preload: require("node:path").join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isOwn(url)) void shell.openExternal(url);
    return { action: isOwn(url) ? "allow" : "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!isOwn(url)) {
      e.preventDefault();
      void shell.openExternal(url);
    }
  });
  // Opens the dashboard, which remembers the branch; Incoming orders is one tap away in its menu.
  HOME = new URL(start());
  void win.loadURL(HOME.href);
  return win;
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Crumb Branch",
        submenu: [
          { role: "reload" },
          { role: "togglefullscreen" },
          { type: "separator" },
          { label: "Use live (admin.crumblabs.app)", click: () => switchTo(LIVE) },
          { label: "Use staging (admin-test)", click: () => switchTo(STAGING) },
          { type: "separator" },
          { role: "quit" },
        ],
      },
    ]),
  );
  // Only the app's own pages may print.
  ipcMain.handle("crumb-branch:print", (event, job) => {
    if (!isOwn(event.senderFrame.url)) throw new Error("Printing is only for Crumb pages");
    return sendJob(job);
  });
  powerSaveBlocker.start("prevent-display-sleep");
  open();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) open();
  });
});

function switchTo(url) {
  saveUrl(url);
  HOME = new URL(url);
  for (const w of BrowserWindow.getAllWindows()) void w.loadURL(url);
}

app.on("window-all-closed", () => app.quit());
