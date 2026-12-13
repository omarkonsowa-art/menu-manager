import TcpSocket from "react-native-tcp-socket";

const TIMEOUT_MS = 8000;

/** Writes the job's bytes to the receipt printer over raw TCP (how LAN and Wi-Fi receipt printers take jobs). */
export function writeTo(host: string, port: number, bytes: Uint8Array, timeoutMs = TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    let done = false;
    const socket = TcpSocket.createConnection({ host, port }, () => {
      socket.write(bytes as unknown as string, undefined, () => {
        socket.end();
        finish();
      });
    });
    const timer = setTimeout(() => finish(new Error(`The printer at ${host} didn't answer. Check it's on and on the same network.`)), timeoutMs);
    function finish(err?: Error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve();
    }
    socket.on("error", (e: Error) => finish(new Error(`Couldn't reach the printer at ${host}: ${e.message}`)));
  });
}
