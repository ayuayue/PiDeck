// Bundled by esbuild for the runner-local fixture. Re-exports the unmodified production
// desktop pairing and mobile-origin gate so the fixture uses their real behavior.
export { MobilePairing } from "../../src/main/web/MobilePairing";
export { handleMobileWebGate, isMobileWebOrigin, mobileWebCorsHeaders } from "../../src/main/web/MobileWebOrigin";
