import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import https from "node:https";
import { Socket } from "node:net";
import { mock } from "node:test";
import { testAIProviderConfigAction } from "../src/app/actions";
import { getAIProviderStatus } from "../src/lib/ai";
import { fetchIeltscbReport } from "../src/lib/ieltscb/client";

async function main() {
  process.env.AI_BASE_URL = "https://saved.invalid/v1";
  process.env.AI_API_KEY = "fixture-saved-key";
  assert.equal(getAIProviderStatus().baseUrl, process.env.AI_BASE_URL);
  let status = 307;
  const send = mock.method(https, "request", (url: URL, opts: https.RequestOptions, respond: (res: http.IncomingMessage) => void) => {
    if (opts.method === "POST") {
      assert.equal(url.href, "https://fixture.invalid/v1/chat/completions");
    } else {
      assert.equal(opts.method, "GET");
      assert.equal(url.origin, "https://www.ieltscb.com");
      assert.equal(url.pathname, "/Report/show");
    }
    const res = new http.IncomingMessage(new Socket());
    res.statusCode = status;
    if (status === 307) res.headers.location = "http://127.0.0.1/fixture";
    return Object.assign(new EventEmitter(), {
      end() {
        respond(res);
        if (status === 200) {
          res.push(Buffer.from(JSON.stringify({ e: "9999", data: { question_list: [] } })));
          res.push(null);
        }
      },
    });
  });
  try {
    const missing = await testAIProviderConfigAction({ baseUrl: "https://fixture.invalid/v1", apiKey: "" });
    assert.equal(missing.ok, false);
    assert.match(missing.message, /Enter the API key/);
    assert.equal(send.mock.callCount(), 0);
    console.log("PASS a different endpoint without its own key makes no request");

    const redirected = await testAIProviderConfigAction({ baseUrl: "https://fixture.invalid/v1", apiKey: "fixture-key" });
    assert.equal(redirected.ok, false);
    assert.match(redirected.message, /redirect/);
    assert.equal(send.mock.callCount(), 1);
    console.log("PASS the Settings connection test rejects redirects without forwarding the request");

    const params = { classify: 1, chaptersId: 2, paperId: 3, pType: 4, tid: 5 };
    const reportRedirect = await fetchIeltscbReport(params);
    assert.equal(reportRedirect.ok ? null : reportRedirect.code, "AUTH_REQUIRED");
    assert.equal(send.mock.callCount(), 2);
    status = 200;
    assert.equal((await fetchIeltscbReport(params)).ok, true);
    assert.equal(send.mock.callCount(), 3);
    console.log("PASS IELTSCB uses only its fixed report path, rejects redirects, and reads a successful envelope");
  } finally {
    mock.restoreAll();
  }
}

void main();
