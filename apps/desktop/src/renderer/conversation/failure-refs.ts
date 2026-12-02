/**
 * The request ids a provider failure's diagnostic names (DR-PX-2026-12-02-022): Modbit's own id for the failed call
 * (`request:<task>:<ordinal>`, the `x-modbit-request-id` the provider was sent) and the provider's (`provider-request:<id>`),
 * when the Core kept one. The Core checks the provider's id before it reaches the log; this only splits the refs it sent.
 */
export interface FailureRefs {
  /** Modbit's id for the failed call, or "" when the Core named none. */
  request: string;
  /** The provider's id for it, or "". */
  providerRequest: string;
  /** Every other ref, in the Core's order. */
  other: string[];
}

export function failureRefs(refs: readonly string[]): FailureRefs {
  const out: FailureRefs = { request: "", providerRequest: "", other: [] };
  for (const r of refs) {
    if (r.startsWith("request:") && !out.request) out.request = r.slice("request:".length);
    else if (r.startsWith("provider-request:") && !out.providerRequest) out.providerRequest = r.slice("provider-request:".length);
    else out.other.push(r);
  }
  return out;
}

/** The one line Copy puts on the clipboard: what a person pastes into a report. */
export function requestIdLine(f: FailureRefs): string {
  if (!f.request && !f.providerRequest) return "";
  return [f.request && `Modbit request ${f.request}`, f.providerRequest && `provider request ${f.providerRequest}`].filter(Boolean).join("; ");
}
