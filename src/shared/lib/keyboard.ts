const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const EDITABLE_ROLES_SELECTOR = '[role="textbox"], [role="searchbox"], [role="combobox"]';

const OPEN_MODAL_DIALOG_SELECTOR = [
  'dialog[open]:not([aria-modal="false"])',
  '[role="dialog"][aria-modal="true"]',
  '[role="alertdialog"][aria-modal="true"]',
  '[role="dialog"][data-state="open"]:not([aria-modal="false"])',
  '[role="alertdialog"][data-state="open"]:not([aria-modal="false"])',
].join(", ");

function resolveElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== "object") {
    return null;
  }

  if (typeof Element !== "undefined" && target instanceof Element) {
    return target;
  }

  if ("nodeType" in target && target.nodeType === 3 && "parentElement" in target) {
    const parent = (target as Text).parentElement;
    return parent ?? null;
  }

  return null;
}

/**
 * Returns `true` when an event target is an editable form control,
 * a contenteditable host/descendant (respecting explicit `contenteditable="false"`),
 * or an ARIA text input control (`textbox`, `searchbox`, `combobox`).
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  const element = resolveElement(target);
  if (!element) {
    return false;
  }

  if (EDITABLE_TAGS.has(element.tagName.toUpperCase())) {
    return true;
  }

  if (element.closest(EDITABLE_ROLES_SELECTOR) !== null) {
    return true;
  }

  const contentEditableHost = element.closest("[contenteditable]");
  if (contentEditableHost) {
    const attr = contentEditableHost.getAttribute("contenteditable")?.trim().toLowerCase();
    if (attr === "" || attr === "true" || attr === "plaintext-only") {
      return true;
    }
    if (attr === "false") {
      return false;
    }
  }

  if ("isContentEditable" in element && (element as HTMLElement).isContentEditable === true) {
    return true;
  }

  return false;
}

function getOpenModalDialogs(root?: Document | Element | null): Element[] {
  const container = root === undefined ? (typeof document !== "undefined" ? document : null) : root;
  if (!container) {
    return [];
  }

  const candidates = Array.from(container.querySelectorAll(OPEN_MODAL_DIALOG_SELECTOR));
  return candidates.filter((el) => {
    if (el.getAttribute("data-state") === "closed") {
      return false;
    }
    if (el.getAttribute("aria-hidden") === "true" || el.closest('[aria-hidden="true"]') !== null) {
      return false;
    }
    if (el.hasAttribute("hidden") || el.closest("[hidden]") !== null) {
      return false;
    }
    return true;
  });
}

/**
 * Returns `true` if at least one open modal dialog (`<dialog open>`, ARIA modal
 * `dialog`/`alertdialog`, or Radix `data-state="open"` dialog) is mounted under `root`.
 */
export function hasOpenModalDialog(root?: Document | Element | null): boolean {
  return getOpenModalDialogs(root).length > 0;
}

/**
 * Returns `true` only when `dialogEl` is the topmost open modal dialog in DOM stack order.
 * Prevents background dialogs from handling Escape or keyboard shortcuts while a nested
 * or confirmation modal is open above them.
 */
export function isTopmostModalDialog(
  dialogEl: Element | null,
  root?: Document | Element | null,
): boolean {
  if (!dialogEl) {
    return false;
  }
  const openDialogs = getOpenModalDialogs(root);
  return openDialogs.length > 0 && openDialogs[openDialogs.length - 1] === dialogEl;
}

/**
 * Returns `true` when any platform navigation modifier (`metaKey`, `ctrlKey`, or `altKey`)
 * is pressed, leaving `shiftKey` distinct so handlers can avoid hijacking browser/OS navigation
 * shortcuts such as `Alt+ArrowLeft` or `Cmd+ArrowLeft`.
 */
export function hasNavigationModifier(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey">,
): boolean {
  return event.metaKey || event.ctrlKey || event.altKey;
}
