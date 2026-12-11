import { isAddress, type Address, type Hex } from "viem";
import { broadcastRawTransaction, decodeRawTransaction, getBroadcastStatus, getNetworkStatus, isHexTransaction, type Env } from "./ethereum";
import { renderPage } from "./page";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders() });
    }

    const url = new URL(request.url);
    try {
      if (request.method === "GET" && url.pathname === "/") {
        return new Response(renderPage(readRefreshSeconds(env)), { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      if (request.method === "GET" && url.pathname === "/api/status") {
        return json(await status(env, url));
      }
      if (request.method === "POST" && url.pathname === "/api/decode") {
        return json(await decode(env, await request.json()));
      }
      if (request.method === "POST" && url.pathname === "/api/broadcast") {
        return json(await broadcast(env, await request.json()));
      }
      if (request.method === "GET" && url.pathname === "/api/tx") {
        return json(await txStatus(env, url));
      }
      return json({ error: "Not found." }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Request failed.";
      return json({ error: message }, 400);
    }
  },
};

async function status(env: Env, url: URL) {
  const address = optionalAddress(url.searchParams.get("address"));
  return getNetworkStatus(env, address);
}

async function decode(env: Env, body: unknown) {
  const raw = readRaw(body);
  const address = optionalAddress(readField(body, "address"));
  return decodeRawTransaction(env, raw, address);
}

async function broadcast(env: Env, body: unknown) {
  if (readField(body, "confirm") !== "BROADCAST") {
    throw new Error("Set confirm to exactly BROADCAST to send.");
  }
  return broadcastRawTransaction(env, readRaw(body));
}

async function txStatus(env: Env, url: URL) {
  return getBroadcastStatus(env, readHash(url.searchParams.get("hash")));
}

function readRefreshSeconds(env: Env): number {
  const parsed = Number(env.REFRESH_SECONDS);
  if (!Number.isInteger(parsed) || parsed < 1) return 1;
  return parsed;
}

function readHash(value: string | null): Hex {
  if (!value || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error("The transaction hash is not valid.");
  }
  return value as Hex;
}

function readRaw(body: unknown): Hex {
  const raw = (readField(body, "raw") ?? "").replace(/\s/g, "");
  if (!isHexTransaction(raw)) {
    throw new Error("The transaction must be an even-length hex string with a 0x prefix.");
  }
  return raw;
}

function optionalAddress(value: string | null): Address | undefined {
  if (!value) return undefined;
  if (!isAddress(value)) throw new Error("The wallet address is not valid.");
  return value;
}

function readField(body: unknown, key: string): string | null {
  if (!body || typeof body !== "object" || !(key in body)) return null;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...corsHeaders() },
  });
}

function corsHeaders(): HeadersInit {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
  };
}
