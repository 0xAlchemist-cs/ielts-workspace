import dns from "node:dns";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";

const INVALID =
  "Base URL must be a valid public http(s) address — internal or loopback hosts are not allowed（必须是可公网访问的 http(s) 地址，不支持内网/本机地址）";
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

function isPrivateV4(ip: string): boolean {
  const [a, b, c] = ip.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && (b === 168 || (b === 88 && c === 99) || (b === 0 && (c === 0 || c === 2)))) return true;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true;
  return a === 203 && b === 0 && c === 113;
}

function isPrivateV6(ip: string): boolean {
  if (ip.includes("%")) return true;
  const host = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  const [head, second] = host.split(":").map((part) => Number.parseInt(part || "0", 16));
  if (host.startsWith("::ffff:")) {
    const [high, low] = host.slice(7).split(":").map((part) => Number.parseInt(part, 16));
    return isPrivateV4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return (head & 0xe000) !== 0x2000 ||
    (head === 0x2001 && (second < 0x200 || second === 0xdb8)) ||
    head === 0x2002 || head === 0x3ffe || (head === 0x3fff && second < 0x1000);
}

function addressHost(host: string): string {
  return host.replace(/^\[|\]$/g, "");
}

export function isPrivateAddress(raw: string): boolean {
  const ip = addressHost(raw);
  const kind = isIP(ip);
  if (kind === 4) return isPrivateV4(ip);
  if (kind === 6) return isPrivateV6(ip);
  return true;
}

export function parsePublicHttpUrl(raw: string | URL): { ok: true; url: URL } | { ok: false; error: string } {
  let url: URL;
  try {
    url = raw instanceof URL ? raw : new URL(raw.trim());
  } catch {
    return { ok: false, error: INVALID };
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
    return { ok: false, error: INVALID };
  }
  const host = addressHost(url.hostname).replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".internal") || (isIP(host) !== 0 && isPrivateAddress(host))) {
    return { ok: false, error: INVALID };
  }
  return { ok: true, url };
}

const lookupPublic: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { all: true }, (error, addresses) => {
    if (error) return callback(error, "");
    const [first] = addresses;
    if (!first || addresses.some(({ address }) => isPrivateAddress(address))) {
      return callback(new Error(INVALID), "");
    }
    if (options.all) return callback(null, addresses);
    callback(null, first.address, first.family);
  });
};

export async function requestPublicText(
  raw: string | URL,
  { headers, body, timeoutMs }: {
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
  },
): Promise<{ status: number; text: string }> {
  const target = parsePublicHttpUrl(raw);
  if (!target.ok) throw new Error(target.error);
  const { url } = target;
  const client = url.protocol === "https:" ? https : http;
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = client.request(url, {
      agent: false,
      lookup: lookupPublic,
      rejectUnauthorized: true,
      method: body === undefined ? "GET" : "POST",
      headers: { ...headers, "Accept-Encoding": "identity" },
      signal: AbortSignal.timeout(timeoutMs),
    }, resolve);
    req.on("error", reject);
    req.end(body);
  });
  const status = res.statusCode;
  if (status === undefined) {
    res.destroy();
    throw new Error("Missing HTTP response status");
  }
  if (status >= 300 && status < 400) {
    res.destroy();
    return { status, text: "" };
  }
  const encoding = res.headers["content-encoding"];
  if (encoding && encoding.toLowerCase() !== "identity") {
    res.destroy();
    throw new Error("Unsupported HTTP response encoding");
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of res) {
    bytes += chunk.length;
    if (bytes > MAX_RESPONSE_BYTES) throw new Error("HTTP response exceeds 5 MiB");
    chunks.push(chunk);
  }
  return { status, text: Buffer.concat(chunks).toString("utf8") };
}
