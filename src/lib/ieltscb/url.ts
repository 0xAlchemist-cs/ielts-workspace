
export interface IeltscbReportParams {
  paperId: number;
  classify: number;
  chaptersId: number;
  pType: number;
  tid: number;
}

export type IeltscbUrlParseResult =
  | { ok: true; params: IeltscbReportParams; host: string }
  | { ok: false; code: "INVALID_URL" | "UNSUPPORTED_URL" | "INVALID_PARAMS"; message: string };

const REQUIRED: { key: keyof IeltscbReportParams; names: string[] }[] = [
  { key: "paperId", names: ["paper_id"] },
  { key: "classify", names: ["classify"] },
  { key: "chaptersId", names: ["chapters_id"] },
  { key: "pType", names: ["p_type"] },
  { key: "tid", names: ["tid"] },
];

export function parseIeltscbReportUrl(input: string): IeltscbUrlParseResult {
  const trimmed = (input ?? "").trim();
  if (!trimmed) return { ok: false, code: "INVALID_URL", message: "URL is empty." };

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, code: "INVALID_URL", message: "Not a valid URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, code: "INVALID_URL", message: "Only http(s) URLs are supported." };
  }
  const host = url.hostname.toLowerCase();
  if (host !== "www.ieltscb.com" && host !== "ieltscb.com") {
    return { ok: false, code: "UNSUPPORTED_URL", message: "Only ieltscb.com report links are supported." };
  }
  if (!url.pathname.toLowerCase().startsWith("/report/")) {
    return { ok: false, code: "UNSUPPORTED_URL", message: "Link must be an ieltscb.com /Report/ page." };
  }

  const params = {} as Partial<IeltscbReportParams>;
  for (const { key, names } of REQUIRED) {
    const raw = names.map((n) => url.searchParams.get(n)).find((v) => v != null);
    if (raw == null || raw === "") {
      return { ok: false, code: "INVALID_PARAMS", message: `Missing required parameter: ${names[0]}.` };
    }
    const num = Number(raw);
    if (!Number.isInteger(num) || num <= 0) {
      return { ok: false, code: "INVALID_PARAMS", message: `Parameter ${names[0]} must be a positive integer.` };
    }
    params[key] = num;
  }

  return { ok: true, params: params as IeltscbReportParams, host };
}

export function ieltscbApiUrl(p: IeltscbReportParams): string {
  return `https://www.ieltscb.com/Report/show?classify=${p.classify}&chapters_id=${p.chaptersId}&paper_id=${p.paperId}&p_type=${p.pType}&tid=${p.tid}`;
}
