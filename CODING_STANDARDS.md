# Frontend Coding Standards

Human-judgement review checklist for stateful React 19, TanStack Router, TanStack Query, and Radix UI workflows in `tanstack-open-api`.

Mechanical rules (layer boundaries, formatting, unused imports, `process.env` isolation, design-token hygiene) are enforced automatically by Biome (`pnpm lint`) and Vitest hygiene suites. Use this checklist during `code-review` and `/interrogate` to catch subtle UI state, focus, and navigation bugs that static lint rules cannot detect.

---

## 1. Route & Search-Param Identity Transitions

React preserves component instances when navigating between two URLs matched by the same route (for example, changing a route param `$id` or a search-param selection like `?itemId=a` to `?itemId=b`).

- **Reset local draft and UI state when entity identity changes.** Any local `useState`, `useRef`, inline edit buffer, scroll offset, expansion toggle, or optimistic selection tied to a route param or search param must reset cleanly on identity transition.
- **Prefer `key={entityId}` on the stateful subtree** rather than synchronizing props into state with ad-hoc `useEffect` chains.
- **Guard in-flight async completions against stale identity.** When a view triggers a non-query async action (file preview, presigned upload, imperative stream), check that the active identity/signal still matches before writing results to local state.
- **Avoid leaking unsaved form drafts across records.** Re-initialize TanStack Form instances via `key` or explicit `form.reset(nextDefaults)` whenever the backing record ID changes.
- **Do not disable mount refetching with `refetchOnMount: false`.** Live TanStack Query hooks must allow mount refetches so navigating back to a route refreshes stale or mutated data (enforced by `src/shared/ui/__tests__/ui-hygiene.test.ts`).

---

## 2. `validateSearch` Primitive Coercion

URL search parameters are untrusted user input and TanStack Router's default JSON search parser can hand `validateSearch` booleans, numbers, arrays, `null`, or arbitrary objects depending on how the query string was encoded.

- **Never assume a search param arrives as a specific primitive type.** For example, `?q=123` may parse as number `123`, `?page=abc` as string `"abc"`, and `?flag=true` as boolean `true` or string `"true"`.
- **Coerce and clamp explicitly inside `validateSearch`.** Normalize strings (`typeof raw === "string" || typeof raw === "number" ? String(raw) : undefined`), finite integers (`Number.isInteger` + bounds clamping), booleans, and closed enum unions so malformed URLs gracefully fall back to safe defaults instead of throwing during SSR or navigation.
- **Strip invalid or default noise cleanly.** Return `undefined` for empty/unrecognized optional filters so links stay canonical and `activeOptions` comparisons remain predictable.
- **Declare `includeSearch` explicitly when using `activeOptions: { exact: true }`.** Make intent explicit on `<Link>` active checks whenever search params exist on a route.

---

## 3. Deferred-Mutation Undo Stores

Destructive or batch actions that offer an "Undo" toast/banner (deferring the network mutation behind a timer while optimistically hiding or updating rows) introduce lifecycle races if the timer outlives the component or collides with a newer edit.

- **Own timers outside ephemeral component state or flush deterministically on teardown.** Do not schedule an unreferenced `setTimeout` inside a row component that unmounts on filter change or route navigation; store pending deferred mutations in a dedicated store/controller keyed by entity ID.
- **Flush or cancel explicitly on unmount, route leave, and logout (`401`).** Decide per workflow whether leaving the screen commits pending deletes immediately or cancels them—never leave orphaned timers firing against a signed-out session or stale query cache.
- **Deduplicate and cancel superseded intents.** If the user clicks Undo, re-edits, or triggers a second mutation on the same entity before the grace window expires, clear the pending timer, restore the prior cache snapshot, and abort any stale optimistic entry.
- **Keep realtime SSE buffers coherent.** Tag deferred mutations under the slice's mutation key (for example `["tasks", "mutation"]`) once dispatched so `useLiveQuery` buffers incoming snapshots until server settlement completes.

---

## 4. Modal & Keyboard Stacking

Global `keydown` listeners (shortcuts like `/`, `n`, `Cmd+K`, or custom `Escape` handlers) easily hijack text entry or fire behind open dialogs, popovers, and nested modals.

- **Ignore shortcuts when focus is inside an editable target.** Always guard global key handlers with `isEditableTarget(event.target)` (covering `<input>`, `<textarea>`, `<select>`, `contenteditable`, and `[role="textbox"]`) unless the shortcut is explicitly scoped to an editor.
- **Guard navigation-key shortcuts with `hasNavigationModifier(event)`.** Return early when `metaKey`, `ctrlKey`, or `altKey` is pressed on `ArrowLeft`, `ArrowRight`, `Home`, or `End` handlers so app shortcuts never hijack browser/OS navigation shortcuts (such as `Alt+ArrowLeft` or `Cmd+ArrowLeft`).
- **Suppress background shortcuts when a modal dialog is open.** Check `hasOpenModalDialog()` before executing page-level shortcuts so keypresses never mutate background lists while a dialog or alert dialog is open.
- **Handle `Escape` and modal shortcuts only in the topmost dialog.** When dialogs, command palettes, or confirmation sheets stack, verify `isTopmostModalDialog(dialogEl)` before handling `Escape` or dialog-scoped shortcuts so inner overlays dismiss without closing outer modals.
- **Restore focus on close.** Closing a modal or drawer must return focus to its trigger (or a logical fallback element if the trigger was deleted) rather than dropping focus to `document.body`.

---

## 5. Custom Listbox Pointer Focus

Custom listboxes, comboboxes, autocomplete menus, and command palettes often fail when clicked with a mouse or touch pointer because pointerdown blurs the controlling input or trigger before the option's `click` event fires.

- **Prevent premature blur on option pointer down.** When an option sits inside a popup controlled by a focused input or trigger, call `event.preventDefault()` in `onPointerDown` / `onMouseDown` (or use Radix UI's managed focus primitives) so clicking an option does not collapse the popup before selection commits.
- **Keep keyboard (`aria-activedescendant` or roving `tabIndex`) and pointer highlight synchronized.** Hovering/pointing at an option should update active highlight cleanly without stealing text-cursor focus away from a searchable combobox input.
- **Commit selection on primary pointer activation without double-firing.** Verify that pointer selection and keyboard `Enter` share a single commit path, close or keep the menu open consistently, and do not re-trigger form submission accidentally.
- **Preserve accessible semantics.** Custom listboxes must maintain `role="listbox"`, `role="option"`, `aria-selected`, and visible focus indicators (`DESIGN.md` semantic focus ring tokens).
