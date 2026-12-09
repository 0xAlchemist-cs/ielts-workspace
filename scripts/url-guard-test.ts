import http from "node:http";
import { checkPublicHttpUrl, fetchPublicPage, isPrivateAddress } from "../src/lib/url-guard";


const cases: Array<[string, boolean]> = [
  ["http://127.0.0.1:3000/v1", false],
  ["http://localhost:9999/v1", false],
  ["http://192.168.1.1/api", false],
  ["http://10.0.0.5/v1", false],
  ["http://172.16.0.1/v1", false],
  ["http://169.254.169.254/latest", false],
  ["http://[::1]:8080/v1", false],
  ["http://[::ffff:7f00:1]:3000/v1", false],
  ["http://[::ffff:127.0.0.1]:3000/v1", false],
  ["http://[::ffff:a00:1]:3000/v1", false],
  ["http://[::ffff:ac10:1]:3000/v1", false],
  ["http://[0:0:0:0:0:0:0:1]:3000/v1", false],
  ["http://100.64.0.1/v1", false],
  ["http://240.0.0.1/v1", false],
  ["notaurl", false],
  ["ftp://example.com/v1", false],
  ["https://open.bigmodel.cn/api/paas/v4", true],
  ["https://api.openai.com/v1", true],
  ["http://[2606:4700::6810:85e5]/v1", true],
];

const addressCases: Array<[string, boolean]> = [
  ["::ffff:7f00:1", true],
  ["::ffff:127.0.0.1", true],
  ["::ffff:a00:1", true],
  ["::ffff:ac10:1", true],
  ["::ffff:c0a8:101", true],
  ["0:0:0:0:0:0:0:1", true],
  ["::", true],
  ["::1", true],
  ["fe80::1", true],
  ["fc00::1", true],
  ["2606:4700::6810:85e5", false],
  ["2001:4860:4860::8888", false],
];

let fails = 0;
function report(name: string, pass: boolean, detail = "") {
  if (!pass) fails++;
  console.log(pass ? "PASS" : "FAIL", name, detail);
}

async function fetchPageTests(): Promise<void> {
  const srv = http.createServer((req, res) => {
    const port = (srv.address() as { port: number }).port;
    if (req.url?.startsWith("/redirect")) {
      res.writeHead(301, { location: `http://127.0.0.1:${port}/target` });
      res.end();
    } else if (req.url?.startsWith("/loop")) {
      res.writeHead(301, { location: `http://127.0.0.1:${port}/loop` });
      res.end();
    } else {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body>public article body</body></html>");
    }
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const port = (srv.address() as { port: number }).port;
  const firstUrl = `http://127.0.0.1:${port}/redirect`;
  try {
    const r1 = await fetchPublicPage(firstUrl);
    report("fetchPublicPage: loopback blocked before any fetch", r1.ok === false);

    const stubGuard = (raw: string) =>
      raw === firstUrl ? Promise.resolve({ ok: true as const, url: raw }) : checkPublicHttpUrl(raw);
    const r2 = await fetchPublicPage(firstUrl, { guard: stubGuard });
    report("fetchPublicPage: redirect to internal address blocked at hop 2", r2.ok === false);

    const allowAll = (raw: string) => Promise.resolve({ ok: true as const, url: raw });
    const r3 = await fetchPublicPage(`http://127.0.0.1:${port}/loop`, { guard: allowAll });
    report("fetchPublicPage: endless redirect chain capped", r3.ok === false);

    const r4 = await fetchPublicPage(`http://127.0.0.1:${port}/page`, { guard: allowAll });
    report(
      "fetchPublicPage: guarded fetch returns body",
      r4.ok === true && r4.status === 200 && r4.text.includes("public article body"),
      JSON.stringify(r4.ok ? r4.status : r4.error),
    );
  } finally {
    srv.close();
  }
}

async function main() {
  for (const [ip, expectPrivate] of addressCases) {
    const got = isPrivateAddress(ip);
    report(`address ${ip} ${expectPrivate ? "private" : "public"}`, got === expectPrivate);
  }
  for (const [raw, expectOk] of cases) {
    const r = await checkPublicHttpUrl(raw);
    report(raw + " -> " + (r.ok ? r.url : r.error.slice(0, 60)), r.ok === expectOk);
  }
  const dns = await checkPublicHttpUrl("https://www.baidu.com");
  report("dns public " + (dns.ok ? dns.url : dns.error), dns.ok);

  await fetchPageTests();
  process.exit(fails === 0 ? 0 : 1);
}
void main();
