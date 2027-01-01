import { describe, expect, it } from "vite-plus/test";

import { isLegalDocumentUrl, LEGAL_URL } from "./legal-document-url";

describe("isLegalDocumentUrl", () => {
  it.each(["https://example.com/legal"])(
    "rejects a URL outside the legal-document allowlist: %s",
    (url) => {
      expect(isLegalDocumentUrl(url)).toBe(false);
    },
  );

  it.each([
    "https://wjq1024.github.io/legal",
    "https://wjq1024.github.io/privacy-policy",
    "https://wjq1024.github.io/terms-of-service",
    "https://wjq1024.github.io/security-policy",
  ])("accepts a rendered fork legal route: %s", (url) => {
    expect(isLegalDocumentUrl(url)).toBe(true);
  });

  it.each([
    "https://github.com/Wjq1024/t3code/blob/trulyopen/apps/marketing/src/pages/privacy-policy.astro",
    "https://wjq1024.github.io/privacy-policy.astro",
  ])("rejects raw source or legacy .astro legal links: %s", (url) => {
    expect(isLegalDocumentUrl(url)).toBe(false);
  });

  it("opens the rendered fork legal index by default", () => {
    expect(LEGAL_URL).toBe("https://wjq1024.github.io/legal");
  });
});
