import { createHmac, timingSafeEqual } from "node:crypto";

// Signed with EXPORT_LINK_KEY (settings.ts), shared by every API instance: a link outlives a restart, and any instance
// accepts a link another handed out.
function signature(key: string, jobId: string, expires: number, dealerId = ""): string {
  return createHmac("sha256", key).update(`${dealerId}.${jobId}.${expires}`).digest("base64url");
}

/** The download path for a finished export, valid until `expires` (epoch milliseconds). */
export function signedDownloadPath(key: string, jobId: string, expires: number, dealerId = ""): string {
  return `v1/exports/${jobId}/file?tenant=${encodeURIComponent(dealerId)}&expires=${expires}&signature=${signature(key, jobId, expires, dealerId)}`;
}

/** Whether a download link was signed here, for this job, and has not run out. */
export function isValidDownloadLink(
  key: string,
  jobId: string,
  expires: string,
  given: string,
  nowMs: number,
  dealerId = "",
): boolean {
  if (typeof given !== "string" || typeof expires !== "string" || typeof dealerId !== "string") return false;
  const expiresAt = Number(expires);
  if (!Number.isSafeInteger(expiresAt) || expiresAt < nowMs) {
    return false;
  }
  const expected = Buffer.from(signature(key, jobId, expiresAt, dealerId));
  const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
