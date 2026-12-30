import { afterEach, describe, expect, it } from "vitest";
import {
  hasNavigationModifier,
  hasOpenModalDialog,
  isEditableTarget,
  isTopmostModalDialog,
} from "../keyboard";

describe("Keyboard & Modal Stacking Utilities (src/shared/lib/keyboard.ts)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  describe("isEditableTarget", () => {
    it("returns false for null, non-Element targets, and non-editable elements", () => {
      expect(isEditableTarget(null)).toBe(false);
      expect(isEditableTarget(window)).toBe(false);
      expect(isEditableTarget(document)).toBe(false);

      const button = document.createElement("button");
      const div = document.createElement("div");
      const link = document.createElement("a");
      expect(isEditableTarget(button)).toBe(false);
      expect(isEditableTarget(div)).toBe(false);
      expect(isEditableTarget(link)).toBe(false);
    });

    it("returns true for native input, textarea, and select controls", () => {
      expect(isEditableTarget(document.createElement("input"))).toBe(true);
      expect(isEditableTarget(document.createElement("textarea"))).toBe(true);
      expect(isEditableTarget(document.createElement("select"))).toBe(true);
    });

    it("detects contenteditable elements, descendants, plaintext-only, and explicit false overrides", () => {
      const editor = document.createElement("div");
      editor.setAttribute("contenteditable", "true");
      const nestedSpan = document.createElement("span");
      const textNode = document.createTextNode("typing");
      nestedSpan.appendChild(textNode);
      editor.appendChild(nestedSpan);

      const nonEditableIsland = document.createElement("span");
      nonEditableIsland.setAttribute("contenteditable", "false");
      editor.appendChild(nonEditableIsland);

      const emptyAttrEditor = document.createElement("div");
      emptyAttrEditor.setAttribute("contenteditable", "");

      const plainTextEditor = document.createElement("div");
      plainTextEditor.setAttribute("contenteditable", "plaintext-only");

      document.body.append(editor, emptyAttrEditor, plainTextEditor);

      expect(isEditableTarget(editor)).toBe(true);
      expect(isEditableTarget(nestedSpan)).toBe(true);
      expect(isEditableTarget(textNode)).toBe(true);
      expect(isEditableTarget(nonEditableIsland)).toBe(false);
      expect(isEditableTarget(emptyAttrEditor)).toBe(true);
      expect(isEditableTarget(plainTextEditor)).toBe(true);
    });

    it("detects ARIA textbox, searchbox, and combobox controls and their descendants", () => {
      const textbox = document.createElement("div");
      textbox.setAttribute("role", "textbox");
      const child = document.createElement("span");
      textbox.appendChild(child);

      const combobox = document.createElement("div");
      combobox.setAttribute("role", "combobox");

      document.body.append(textbox, combobox);

      expect(isEditableTarget(textbox)).toBe(true);
      expect(isEditableTarget(child)).toBe(true);
      expect(isEditableTarget(combobox)).toBe(true);
    });

    it("detects ARIA editable controls nested inside a contenteditable='false' container", () => {
      const wrapper = document.createElement("div");
      wrapper.setAttribute("contenteditable", "false");
      const textbox = document.createElement("div");
      textbox.setAttribute("role", "textbox");
      const innerSpan = document.createElement("span");
      textbox.appendChild(innerSpan);
      wrapper.appendChild(textbox);
      document.body.appendChild(wrapper);

      expect(isEditableTarget(textbox)).toBe(true);
      expect(isEditableTarget(innerSpan)).toBe(true);
      expect(isEditableTarget(wrapper)).toBe(false);
    });
  });

  describe("hasOpenModalDialog & isTopmostModalDialog", () => {
    it("returns false when no modal dialogs are open or when dialogs are closed/hidden", () => {
      expect(hasOpenModalDialog()).toBe(false);
      expect(isTopmostModalDialog(null)).toBe(false);

      const closedNative = document.createElement("dialog");
      const closedRadix = document.createElement("div");
      closedRadix.setAttribute("role", "dialog");
      closedRadix.setAttribute("aria-modal", "true");
      closedRadix.setAttribute("data-state", "closed");

      const hiddenDialog = document.createElement("div");
      hiddenDialog.setAttribute("role", "dialog");
      hiddenDialog.setAttribute("aria-modal", "true");
      hiddenDialog.setAttribute("hidden", "");

      const nonModalNative = document.createElement("dialog");
      nonModalNative.setAttribute("open", "");
      nonModalNative.setAttribute("aria-modal", "false");

      document.body.append(closedNative, closedRadix, hiddenDialog, nonModalNative);

      expect(hasOpenModalDialog()).toBe(false);
      expect(isTopmostModalDialog(closedNative)).toBe(false);
      expect(isTopmostModalDialog(closedRadix)).toBe(false);
      expect(isTopmostModalDialog(hiddenDialog)).toBe(false);
      expect(isTopmostModalDialog(nonModalNative)).toBe(false);
    });

    it("detects open native <dialog>, ARIA modal dialogs, and Radix open dialogs", () => {
      const nativeDialog = document.createElement("dialog");
      nativeDialog.setAttribute("open", "");
      document.body.appendChild(nativeDialog);

      expect(hasOpenModalDialog()).toBe(true);
      expect(isTopmostModalDialog(nativeDialog)).toBe(true);

      nativeDialog.remove();

      const radixDialog = document.createElement("div");
      radixDialog.setAttribute("role", "dialog");
      radixDialog.setAttribute("data-state", "open");
      document.body.appendChild(radixDialog);

      expect(hasOpenModalDialog()).toBe(true);
      expect(isTopmostModalDialog(radixDialog)).toBe(true);
    });

    it("identifies only the topmost dialog when sibling or nested modal dialogs are stacked", () => {
      const firstDialog = document.createElement("div");
      firstDialog.setAttribute("role", "dialog");
      firstDialog.setAttribute("aria-modal", "true");

      const confirmAlert = document.createElement("div");
      confirmAlert.setAttribute("role", "alertdialog");
      confirmAlert.setAttribute("aria-modal", "true");

      document.body.append(firstDialog, confirmAlert);

      expect(hasOpenModalDialog()).toBe(true);
      expect(isTopmostModalDialog(firstDialog)).toBe(false);
      expect(isTopmostModalDialog(confirmAlert)).toBe(true);

      // Closing top dialog promotes the underlying dialog back to topmost
      confirmAlert.setAttribute("data-state", "closed");
      expect(isTopmostModalDialog(confirmAlert)).toBe(false);
      expect(isTopmostModalDialog(firstDialog)).toBe(true);

      // Nested modal inside outer dialog is topmost
      const nestedModal = document.createElement("dialog");
      nestedModal.setAttribute("open", "");
      firstDialog.appendChild(nestedModal);

      expect(isTopmostModalDialog(firstDialog)).toBe(false);
      expect(isTopmostModalDialog(nestedModal)).toBe(true);
    });

    it("supports custom root containers for scoped modal checks", () => {
      const containerA = document.createElement("div");
      const containerB = document.createElement("div");
      const dialogA = document.createElement("div");
      dialogA.setAttribute("role", "dialog");
      dialogA.setAttribute("aria-modal", "true");
      containerA.appendChild(dialogA);
      document.body.append(containerA, containerB);

      expect(hasOpenModalDialog(containerA)).toBe(true);
      expect(hasOpenModalDialog(containerB)).toBe(false);
      expect(isTopmostModalDialog(dialogA, containerA)).toBe(true);
      expect(isTopmostModalDialog(dialogA, containerB)).toBe(false);
    });

    it("ignores modal dialogs inside an aria-hidden='true' ancestor wrapper", () => {
      const hiddenPortal = document.createElement("div");
      hiddenPortal.setAttribute("aria-hidden", "true");
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      hiddenPortal.appendChild(dialog);
      document.body.appendChild(hiddenPortal);

      expect(hasOpenModalDialog()).toBe(false);
      expect(isTopmostModalDialog(dialog)).toBe(false);
    });
  });

  describe("hasNavigationModifier", () => {
    it("returns true when metaKey, ctrlKey, altKey, or any combination is pressed", () => {
      expect(hasNavigationModifier({ metaKey: true, ctrlKey: false, altKey: false })).toBe(true);
      expect(hasNavigationModifier({ metaKey: false, ctrlKey: true, altKey: false })).toBe(true);
      expect(hasNavigationModifier({ metaKey: false, ctrlKey: false, altKey: true })).toBe(true);
      expect(hasNavigationModifier({ metaKey: true, ctrlKey: true, altKey: false })).toBe(true);
      expect(hasNavigationModifier({ metaKey: true, ctrlKey: false, altKey: true })).toBe(true);
      expect(hasNavigationModifier({ metaKey: false, ctrlKey: true, altKey: true })).toBe(true);
      expect(hasNavigationModifier({ metaKey: true, ctrlKey: true, altKey: true })).toBe(true);
    });

    it("returns false for shiftKey alone and for unmodified events", () => {
      const shiftArrowLeft = new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        shiftKey: true,
      });
      expect(hasNavigationModifier(shiftArrowLeft)).toBe(false);
      expect(hasNavigationModifier({ metaKey: false, ctrlKey: false, altKey: false })).toBe(false);
    });
  });
});
