import { createServer, connect, type Socket } from "node:net";

// A TCP pass-through to the local Supabase that adds a one-way delay to every chunk, both ways:
// the round trip a server function pays to its database in production (Vercel arn1 to Supabase
// eu-west-1 is ~30 ms), which a local stack hides. Every request on a kept-alive connection pays
// it, as in production; chunks keep their order (the same delay each).
//
//   npx tsx e2e/fakes/slow-db.ts <listen port> <target url> <one-way ms>
//
// Used by the desktop harness (playwright.desktop.config.ts, E2E_DB_RTT_MS) so the timings it
// reports count database round trips. Loopback only: it listens on and forwards to 127.0.0.1.

const [port, target, oneWay] = [Number(process.argv[2]), new URL(process.argv[3] ?? ""), Number(process.argv[4] ?? 15)];
if (!port || !["127.0.0.1", "localhost"].includes(target.hostname)) throw new Error("slow-db: a listen port and a local target are required");

function pipeSlow(from: Socket, to: Socket) {
  from.on("data", (chunk) => {
    setTimeout(() => {
      if (!to.destroyed) to.write(chunk);
    }, oneWay);
  });
  from.on("end", () => setTimeout(() => to.end(), oneWay));
  from.on("error", () => to.destroy());
}

createServer((client) => {
  client.setNoDelay(true);
  const upstream = connect({ host: "127.0.0.1", port: Number(target.port || 80) });
  upstream.setNoDelay(true);
  pipeSlow(client, upstream);
  pipeSlow(upstream, client);
  upstream.on("close", () => client.destroy());
  client.on("close", () => upstream.destroy());
}).listen(port, "127.0.0.1", () => console.log(`slow-db: 127.0.0.1:${port} -> ${target.host} (+${oneWay} ms each way)`));
