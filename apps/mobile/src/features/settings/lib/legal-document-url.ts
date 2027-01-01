const DEFAULT_LEGAL_DOCUMENT_BASE_URL = "https://wjq1024.github.io";

function resolveLegalDocumentBaseUrl(override: string | undefined): URL {
  try {
    const url = new URL(override?.trim() || DEFAULT_LEGAL_DOCUMENT_BASE_URL);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return new URL(DEFAULT_LEGAL_DOCUMENT_BASE_URL);
    }

    url.search = "";
    url.hash = "";
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
    return url;
  } catch {
    return new URL(DEFAULT_LEGAL_DOCUMENT_BASE_URL);
  }
}

const LEGAL_DOCUMENT_BASE_URL = resolveLegalDocumentBaseUrl(
  process.env.EXPO_PUBLIC_LEGAL_DOCUMENT_BASE_URL ?? process.env.EXPO_PUBLIC_MARKETING_SITE_URL,
);

function legalDocumentUrl(path: string): string {
  return new URL(path, LEGAL_DOCUMENT_BASE_URL).toString();
}

const PRIVACY_POLICY_URL = legalDocumentUrl("privacy-policy");
const SECURITY_POLICY_URL = legalDocumentUrl("security-policy");
const TERMS_OF_SERVICE_URL = legalDocumentUrl("terms-of-service");
export const LEGAL_URL = legalDocumentUrl("legal");

const ALLOWED_LEGAL_DOCUMENT_URLS = [
  LEGAL_URL,
  PRIVACY_POLICY_URL,
  TERMS_OF_SERVICE_URL,
  SECURITY_POLICY_URL,
] as const;

function webDocumentIdentity(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;

    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    return `${url.origin}${pathname}`;
  } catch {
    return null;
  }
}

const ALLOWED_LEGAL_DOCUMENT_IDENTITIES = new Set(
  ALLOWED_LEGAL_DOCUMENT_URLS.map(webDocumentIdentity).filter(
    (value): value is string => value !== null,
  ),
);

export function isLegalDocumentUrl(value: string): boolean {
  const identity = webDocumentIdentity(value);
  return identity !== null && ALLOWED_LEGAL_DOCUMENT_IDENTITIES.has(identity);
}
