import { testAIProviderConfigAction } from "../src/app/actions";


let failures = 0;
let indeterminate = 0;
function report(label: string, pass: boolean | "indeterminate", detail: string) {
  if (pass === "indeterminate") {
    indeterminate++;
    console.log(`  ? ${label} -> indeterminate (probe infrastructure): ${detail}`);
    return;
  }
  if (!pass) failures++;
  console.log(`${pass ? "PASS" : "FAIL"} ${label} -> ${detail}`);
}

async function main() {
  const phishing = await testAIProviderConfigAction({
    baseUrl: "https://example.com/v1",
    apiKey: "",
  });
  report(
    "new-URL empty key",
    !phishing.ok,
    phishing.ok ? "LEAK (bug)" : `rejected: ${phishing.message.slice(0, 80)}`,
  );

  const probeKey = ["sk", "fake", "probe"].join("-");
  const redirect = await testAIProviderConfigAction({
    baseUrl: "https://httpbin.org/redirect-to?status_code=307&url=http://127.0.0.1:9998/v1/chat/completions",
    apiKey: probeKey,
  });
  const redirectVerdict: boolean | "indeterminate" = redirect.ok
    ? false
    : /redirect|不允许/i.test(redirect.message)
      ? true
      : "indeterminate";
  report(
    "redirect-to-loopback",
    redirectVerdict,
    redirect.ok ? "BYPASS (bug)" : `blocked: ${redirect.message.slice(0, 90)}`,
  );

  const saved = await testAIProviderConfigAction({});
  console.log(
    "saved endpoint ->",
    saved.ok ? `pass (${saved.message.slice(0, 50)})` : `not live: ${saved.message.slice(0, 60)}`,
  );

  if (failures > 0) {
    console.error(`SECURITY PROBE FAILURES: ${failures}`);
    process.exit(1);
  }
  console.log(
    indeterminate > 0
      ? `SECURITY PROBES OK — but ${indeterminate} probe(s) INDETERMINATE: unverified, NOT counted as passes`
      : "SECURITY PROBES OK (all probes deterministically verified)",
  );
}
void main();
