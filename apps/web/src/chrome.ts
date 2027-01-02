// What the browser would otherwise draw itself, drawn in Cairn's style instead (design system
// README, "No native chrome"): hover hints for `data-tip` and the right-click menu. Installed once
// per window by main.tsx.

import { inBrowser, invoke } from "./shell.ts";

const TIP_DELAY_MS = 600;

/** Hover hints: any element with `data-tip` shows it in a small label under (or above) it. */
function installTips() {
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.popover = "manual";
  tip.setAttribute("role", "tooltip");
  document.body.append(tip);

  let timer = 0;
  let over: HTMLElement | null = null;
  const hide = () => {
    clearTimeout(timer);
    over = null;
    if (tip.matches(":popover-open")) tip.hidePopover();
  };
  const show = (el: HTMLElement) => {
    tip.textContent = el.dataset.tip ?? "";
    tip.showPopover();
    const r = el.getBoundingClientRect();
    const gap = 6;
    const margin = 8;
    const below = r.bottom + gap;
    const top =
      below + tip.offsetHeight <= window.innerHeight - margin
        ? below
        : r.top - gap - tip.offsetHeight;
    const left = Math.max(
      margin,
      Math.min(
        r.left + r.width / 2 - tip.offsetWidth / 2,
        window.innerWidth - margin - tip.offsetWidth,
      ),
    );
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(margin, top)}px`;
  };

  document.addEventListener("pointerover", (e) => {
    const el = (e.target as Element | null)?.closest<HTMLElement>("[data-tip]") ?? null;
    if (el === over) return;
    hide();
    if (!el?.dataset.tip) return;
    over = el;
    timer = window.setTimeout(() => show(el), TIP_DELAY_MS);
  });
  for (const type of ["pointerdown", "keydown", "scroll", "blur"] as const) {
    window.addEventListener(type, hide, true);
  }
}

type Editable = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

const editableOf = (target: EventTarget | null): Editable | null => {
  const el = target instanceof Element ? target : null;
  const field = el?.closest<HTMLElement>("input, textarea, [contenteditable='true']") ?? null;
  if (
    field instanceof HTMLInputElement &&
    !["text", "search", "url", "email", ""].includes(field.type)
  )
    return null;
  return field;
};

const hasSelection = (field: Editable) =>
  field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
    ? (field.selectionStart ?? 0) !== (field.selectionEnd ?? 0)
    : !(window.getSelection()?.isCollapsed ?? true);

const readOnly = (field: Editable) =>
  (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) &&
  (field.readOnly || field.disabled);

async function clipboardText(): Promise<string> {
  try {
    return (await invoke<string | null>("clipboard_text")) ?? "";
  } catch {
    return navigator.clipboard.readText().catch(() => "");
  }
}

/**
 * The right-click menu. Nothing outside text fields (the page's own menu has Back, Reload and
 * Print, none of which mean anything here); in a field, Cut, Copy, Paste and Select all in Cairn's
 * menu popover. Edits go through execCommand so Ctrl+Z still undoes them.
 */
function installContextMenu() {
  const menu = document.createElement("div");
  menu.className = "menu context-menu";
  // Manual: the right button's own release would light-dismiss an "auto" popover at once.
  menu.popover = "manual";
  menu.setAttribute("role", "menu");
  document.body.append(menu);

  let field: Editable | null = null;
  const close = () => {
    if (menu.matches(":popover-open")) menu.hidePopover();
  };
  // A press outside it, leaving the window, or scrolling closes it, like a native menu.
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (!menu.contains(e.target as Node)) close();
    },
    true,
  );
  window.addEventListener("blur", close);
  window.addEventListener("scroll", close, true);
  const item = (label: string, keys: string, enabled: boolean, run: () => void | Promise<void>) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "menu-option";
    b.setAttribute("role", "menuitem");
    b.disabled = !enabled;
    const name = document.createElement("span");
    name.className = "menu-option-label";
    name.textContent = label;
    const hint = document.createElement("span");
    hint.className = "menu-option-keys";
    hint.textContent = keys;
    b.append(name, hint);
    b.addEventListener("click", () => {
      close();
      field?.focus();
      void run();
    });
    return b;
  };

  // Keep the field's selection: pressing in the menu mustn't move focus first.
  menu.addEventListener("pointerdown", (e) => e.preventDefault());
  menu.addEventListener("keydown", (e) => {
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      items[(at + step + items.length) % items.length]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      field?.focus();
    }
  });

  document.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    field = editableOf(e.target);
    if (!field) return;
    const selected = hasSelection(field);
    const writable = !readOnly(field);
    menu.replaceChildren(
      item("Cut", "Ctrl+X", selected && writable, () => {
        document.execCommand("cut");
      }),
      item("Copy", "Ctrl+C", selected, () => {
        document.execCommand("copy");
      }),
      item("Paste", "Ctrl+V", writable, async () => {
        const text = await clipboardText();
        if (text) document.execCommand("insertText", false, text);
      }),
      item("Select all", "Ctrl+A", true, () => {
        document.execCommand("selectAll");
      }),
    );
    menu.showPopover();
    // .menu stays invisible until it has been placed (styles.css).
    menu.dataset.placed = "";
    menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const margin = 8;
    menu.style.left = `${Math.min(e.clientX, window.innerWidth - margin - menu.offsetWidth)}px`;
    menu.style.top = `${
      e.clientY + menu.offsetHeight <= window.innerHeight - margin
        ? e.clientY
        : Math.max(margin, e.clientY - menu.offsetHeight)
    }px`;
  });
}

export function installChrome() {
  installTips();
  // A browser's own menu has more than Back and Reload, and what people expect of it.
  if (!inBrowser) installContextMenu();
}
