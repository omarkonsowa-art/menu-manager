// Sends a print job (ESC/POS bytes the Incoming orders screen made) to a receipt printer on the
// branch network, over raw TCP (port 9100, how LAN and Wi-Fi receipt printers take jobs).
// Plain Node, no Electron, so it is tested on its own (tests/branch-desktop-printer.test.ts).
"use strict";
const net = require("node:net");

/** Printer ports a job may go to: 9100 and its neighbours (some printers have several). */
const PORTS = { min: 9100, max: 9109 };
/** Most bytes one job may carry: a long ticket as an image is well under 1 MB. */
const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 8000;

/**
 * Only printers on the branch's own network: private IPv4 addresses (10.x, 172.16-31.x, 192.168.x)
 * or a .local name. The screen is a web page, so this keeps it from reaching anything else.
 */
function allowedHost(host) {
  if (typeof host !== "string" || host.length > 253) return false;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/i.test(host)) return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Checks a job from the page; returns { host, port, bytes } or throws with a message staff can act on. */
function checkJob(job) {
  if (!job || typeof job !== "object") throw new Error("Send a print job");
  const port = job.port === undefined ? 9100 : job.port;
  if (!allowedHost(job.host)) throw new Error("The printer must be on this branch's network (an address like 192.168.1.50)");
  if (!Number.isInteger(port) || port < PORTS.min || port > PORTS.max) throw new Error(`The printer port must be ${PORTS.min} to ${PORTS.max}`);
  if (typeof job.data !== "string" || !job.data) throw new Error("The print job is empty");
  const bytes = Buffer.from(job.data, "base64");
  if (!bytes.length || bytes.length > MAX_BYTES) throw new Error("The print job is empty or too large");
  return { host: job.host, port, bytes };
}

/** Opens a connection to the printer, writes the job and closes. Resolves once the printer took it. */
function sendJob(job, timeoutMs = TIMEOUT_MS) {
  const { host, port, bytes } = checkJob(job);
  return writeTo(host, port, bytes, timeoutMs);
}

/** Writes bytes to host:port and closes. Unchecked: callers go through sendJob. */
function writeTo(host, port, bytes, timeoutMs = TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };
    socket.setTimeout(timeoutMs, () => finish(new Error(`The printer at ${host} didn't answer. Check it's on and on the same network.`)));
    socket.on("error", (e) => finish(new Error(`Couldn't reach the printer at ${host}: ${e.code || e.message}`)));
    socket.on("connect", () => socket.end(bytes, () => finish()));
  });
}

module.exports = { allowedHost, checkJob, sendJob, writeTo };
