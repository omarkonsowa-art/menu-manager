// What the Incoming orders screen sees of the app: window.crumbBranch. The screen checks for it and,
// when it's there, prints straight to the branch's receipt printer instead of opening the print dialog.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("crumbBranch", {
  version: 1,
  platform: "windows",
  /** job: { host: "192.168.1.50", port?: 9100, data: base64 ESC/POS bytes } */
  print: (job) => ipcRenderer.invoke("crumb-branch:print", job),
});
