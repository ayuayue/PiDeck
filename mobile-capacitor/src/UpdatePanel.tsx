import { useEffect, useRef } from "react";
import { ArrowDownCircle, X } from "lucide-react";
import { t } from "@renderer/i18n";
import { UpdateControl } from "./updates/UpdateControl";
import { detectUpdateLocale, updateCopy } from "./updates/copy";

const label = () => updateCopy(detectUpdateLocale(document.documentElement.lang, navigator.language))("title");

export function UpdatesButton() {
  return <button type="button" data-open-updates onClick={() => window.dispatchEvent(new Event("pideck:updates"))}>
    <ArrowDownCircle size={19} aria-hidden="true" />{label()}
  </button>;
}

// Keep one controller alive while scanning, pairing, switching desktops and opening the drawer.
// A native modal keeps actions above the drawer transform and restores focus on close.
export function UpdatePanel() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const open = () => dialog.current?.showModal();
    const back = (event: Event) => {
      if (!dialog.current?.open) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      dialog.current.close();
    };
    window.addEventListener("pideck:updates", open);
    window.addEventListener("pideck:mobile-back", back, true);
    return () => {
      window.removeEventListener("pideck:updates", open);
      window.removeEventListener("pideck:mobile-back", back, true);
    };
  }, []);
  return <dialog ref={dialog} data-update-panel aria-label={label()}>
    <button type="button" aria-label={t("common.close")} onClick={() => dialog.current?.close()}><X size={21} /></button>
    <UpdateControl />
  </dialog>;
}
