import assert from "node:assert/strict";
import dns from "node:dns";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import https from "node:https";
import { Socket } from "node:net";
import { mock } from "node:test";
import { isPrivateAddress, parsePublicHttpUrl, requestPublicText } from "../src/lib/url-guard";

const rejectedAddresses = [
  "127.0.0.1", "192.168.1.1", "10.0.0.1", "172.16.0.1", "169.254.1.1", "192.88.99.1",
  "100.64.0.1", "240.0.0.1", "::ffff:7f00:1", "::ffff:127.0.0.1", "::ffff:a00:1",
  "::ffff:ac10:1", "::ffff:c0a8:101", "0:0:0:0:0:0:0:1", "::", "::1", "fe80::1", "fc00::1",
  "2001:db8::1", "2001:2::1", "3fff::1", "2002::1",
];
const publicAddresses = [
  "8.8.8.8", "::ffff:8.8.8.8", "0:0:0:0:0:ffff:8.8.8.8", "2606:4700::6815:22e5", "2001:4860::8888",
];
const invalidUrls = [
  "http://127.0.0.1:3000/v1", "http://localhost.:9999/v1", "http://192.168.1.1/api",
  "http://10.0.0.5/api", "http://172.16.0.5/api", "http://169.254.169.254/",
  "http://100.64.0.1/v1", "http://240.0.0.1/v1", "http://[::1]:8080/v1",
  "http://[::ffff:7f00:1]:3000/v1", "http://[::ffff:127.0.0.1]:3000/v1",
  "http://[::ffff:a00:1]:3000/v1", "http://[::ffff:ac10:1]:3000/v1",
  "http://[0:0:0:0:0:0:0:1]:3000/v1", "http://[::ffff:c0a8:101]:3000/v1",
  "not a url", "ftp://example.invalid/v1", "https://user:pass@example.invalid/v1",
];
const publicUrls = ["https://open.bigmodel.cn/api/paas/v4", "https://api.openai.com/v1", "http://[2606:4700::6815:22e5]/v1"];
const opts = { headers: {}, timeoutMs: 1000 };

async function main() {
  for (const ip of rejectedAddresses) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of publicAddresses) assert.equal(isPrivateAddress(ip), false, ip);
  for (const url of invalidUrls) assert.equal(parsePublicHttpUrl(url).ok, false, url);
  for (const url of publicUrls) assert.equal(parsePublicHttpUrl(url).ok, true, url);
  console.log("PASS IPv4, IPv6, mapped addresses, protocol, and credentials");

  let connections = 0;
  const server = http.createServer();
  server.on("connection", () => connections++);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  let answers: dns.LookupAddress[] = [{ address: "127.0.0.1", family: 4 }];
  const resolver = mock.method(dns, "lookup", (_host: string, options: dns.LookupOptions, callback: (
    error: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[],
  ) => void) => {
    assert.equal(options.all, true);
    callback(null, answers);
  });
  try {
    await assert.rejects(requestPublicText(`http://127.0.0.1:${address.port}`, opts), /not allowed/);
    await assert.rejects(requestPublicText(`http://fixture.invalid:${address.port}`, opts), /not allowed/);
    answers = [{ address: "8.8.8.8", family: 4 }, { address: "::1", family: 6 }];
    await assert.rejects(requestPublicText(`http://fixture.invalid:${address.port}`, opts), /not allowed/);
    assert.equal(connections, 0);
    assert.equal(resolver.mock.callCount(), 2);
    console.log("PASS native request reaches no local socket for literals, private DNS, or mixed IPv4/IPv6 answers");

    answers = [{ address: "8.8.8.8", family: 4 }, { address: "2001:4860::8888", family: 6 }];
    const socketTargets: dns.LookupAddress[][] = [];
    const request = mock.method(https, "request", (url: URL, options: https.RequestOptions, respond: (res: http.IncomingMessage) => void) => {
      assert.equal(url.hostname, "fixture.invalid");
      assert.equal(options.agent, false);
      assert.equal(options.rejectUnauthorized, true);
      const { lookup, signal } = options;
      assert.ok(lookup && signal);
      const req = new EventEmitter();
      return Object.assign(req, { end() {
        signal.addEventListener("abort", () => req.emit("error", signal.reason), { once: true });
        lookup(url.hostname, { all: true }, (err, addresses) => {
          if (err) return req.emit("error", err);
          assert.ok(Array.isArray(addresses));
          socketTargets.push(addresses);
          if (url.pathname === "/slow") return;
          const res = new http.IncomingMessage(new Socket());
          res.statusCode = url.pathname === "/redirect" ? 302 : 200;
          if (res.statusCode === 302) res.headers.location = "https://elsewhere.invalid/page";
          respond(res);
          res.push(url.pathname === "/large" ? Buffer.alloc(5 * 1024 * 1024 + 1) : Buffer.from("synthetic public response"));
          res.push(null);
        });
      } });
    });
    assert.deepEqual(await requestPublicText("https://fixture.invalid/page", opts), { status: 200, text: "synthetic public response" });
    assert.deepEqual(socketTargets, [answers]);
    assert.equal(resolver.mock.callCount(), 3);
    answers = [{ address: "::ffff:127.0.0.1", family: 6 }];
    await assert.rejects(requestPublicText("https://fixture.invalid/page", opts), /not allowed/);
    assert.equal(socketTargets.length, 1);
    assert.equal(resolver.mock.callCount(), 4);
    console.log("PASS the connection uses exactly one verified DNS result; a changed result must pass the same policy on the next request");

    answers = [{ address: "8.8.8.8", family: 4 }];
    assert.deepEqual(await requestPublicText("https://fixture.invalid/redirect", opts), { status: 302, text: "" });
    assert.equal(request.mock.callCount(), 3);
    await assert.rejects(requestPublicText("https://fixture.invalid/large", opts), /exceeds 5 MiB/);
    const timeoutHold = setInterval(() => {}, 1000);
    try {
      await assert.rejects(requestPublicText("https://fixture.invalid/slow", { ...opts, timeoutMs: 20 }), { name: "TimeoutError" });
    } finally {
      clearInterval(timeoutHold);
    }
    console.log("PASS redirects have zero follow-up requests; oversized and timed-out responses fail");
  } finally {
    mock.restoreAll();
    server.close();
  }
}

void main();
