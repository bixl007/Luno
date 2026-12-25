/** What the logs say about an error: its name, code and HTTP status, nothing else. */
export function errorSummary(error: unknown): string {
  const { name, code, status, response } = Object(error);
  const parts = [name, code, response?.status ?? status].filter((part) => /^[\w-]+$/.test(String(part ?? "")));
  return parts.join(" ") || typeof error;
}
