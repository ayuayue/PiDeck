/**
 * Integration seam for the shared mobile client owned outside this shell.
 * The candidate's /api/pair/exchange requires native HTTP without an Origin
 * header, and pdm_ devices require bearer headers even for SSE. Browser
 * fetch/EventSource cannot implement that contract. Do not substitute the
 * legacy Web ?token= flow for device pairing.
 */
export interface MobilePairingService {
  /** Exchange a validated pideck://pair invitation through native HTTP. */
  pair(invitation: string, deviceName: string): Promise<void>;
  /** Revoke the device server-side before removing its secure credentials. */
  revoke(): Promise<void>;
  /** Reconcile state/history and restart authenticated streams after resume. */
  resume(): Promise<void>;
}
