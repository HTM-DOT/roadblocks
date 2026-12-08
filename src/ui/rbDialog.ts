// In-site replacement for window.confirm, styled like the portal modals,
// plus shared focus-trap utility for all portal dialogs.
import { uiSound } from './uiSounds';

let dialogSeq = 0;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
    // In jsdom offsetParent may be null; only exclude elements explicitly hidden via display:none/hidden class.
    if (el.closest('[hidden], .hidden')) return false;
    return true;
  });
}

export interface TrapModalFocusOptions {
  /** Called when Escape is pressed. Omit for non-dismissible modals. */
  onEscape?: () => void;
  /** Optional explicit element to focus initially instead of the first focusable control. */
  initialFocus?: HTMLElement | null;
  /** Previously focused element to restore on cleanup (defaults to document.activeElement). */
  restoreFocusTo?: HTMLElement | null;
  /** When true, also swallow non-navigation keys outside the dialog (used by rbConfirm). */
  blockBackgroundKeys?: boolean;
}

/**
 * Traps Tab/Shift+Tab focus inside `dialogEl`, moves initial focus into the dialog,
 * optionally handles Escape, and restores focus to the trigger on cleanup.
 */
interface ModalTrapEntry {
  dialogEl: HTMLElement;
  opts: TrapModalFocusOptions;
}

const modalTrapStack: ModalTrapEntry[] = [];

function onModalStackKeyDown(e: KeyboardEvent): void {
  const top = modalTrapStack[modalTrapStack.length - 1];
  if (!top) return;
  const { dialogEl, opts } = top;

  if (e.key === 'Escape') {
    if (opts.onEscape) {
      e.preventDefault();
      e.stopPropagation();
      opts.onEscape();
    }
    return;
  }
  if (e.key === 'Tab') {
    const items = getFocusableElements(dialogEl);
    e.preventDefault();
    e.stopPropagation();
    if (items.length === 0) {
      dialogEl.focus();
      return;
    }
    const active = document.activeElement as HTMLElement | null;
    const idx = active ? items.indexOf(active) : -1;
    if (e.shiftKey) {
      const next = idx <= 0 ? items[items.length - 1] : items[idx - 1];
      next.focus();
    } else {
      const next = idx < 0 || idx >= items.length - 1 ? items[0] : items[idx + 1];
      next.focus();
    }
    return;
  }
  if (opts.blockBackgroundKeys) {
    if (e.ctrlKey || e.metaKey || e.altKey || /^F(?:[1-9]|1[0-2])$/.test(e.key)) {
      return;
    }
    if (
      (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End')
      && e.target && dialogEl.contains(e.target as Node)
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  }
}

export function trapModalFocus(dialogEl: HTMLElement, opts: TrapModalFocusOptions = {}): () => void {
  const prevFocus = opts.restoreFocusTo !== undefined
    ? opts.restoreFocusTo
    : (document.activeElement as HTMLElement | null);

  if (!dialogEl.hasAttribute('tabindex')) {
    dialogEl.setAttribute('tabindex', '-1');
  }

  const focusInitial = () => {
    const preferred = opts.initialFocus || dialogEl.querySelector<HTMLElement>('[data-autofocus]');
    if (preferred && !preferred.hasAttribute('disabled')) {
      preferred.focus();
      return;
    }
    const items = getFocusableElements(dialogEl);
    if (items.length > 0) {
      items[0].focus();
    } else {
      dialogEl.focus();
    }
  };

  const entry: ModalTrapEntry = { dialogEl, opts };
  if (modalTrapStack.length === 0) {
    document.addEventListener('keydown', onModalStackKeyDown, true);
  }
  modalTrapStack.push(entry);
  focusInitial();

  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    const idx = modalTrapStack.lastIndexOf(entry);
    if (idx !== -1) modalTrapStack.splice(idx, 1);
    if (modalTrapStack.length === 0) {
      document.removeEventListener('keydown', onModalStackKeyDown, true);
    }
    if (prevFocus && prevFocus.isConnected) {
      prevFocus.focus?.();
    }
  };
}

/** Resolves true when the user confirms; Esc, backdrop click and Cancel resolve false. */
export function rbConfirm(title: string, message: string, okLabel = 'OK', danger = false): Promise<boolean> {
  const id = ++dialogSeq;
  const titleId = `rb-cf-title-${id}`;
  const msgId = `rb-cf-msg-${id}`;
  return new Promise((resolve) => {
    const isOffline = document.body.dataset.appMode === 'offline';
    const host = document.createElement('div');
    host.dataset.appMode = isOffline ? 'offline' : 'online';
    host.innerHTML = `
      <div class="fixed inset-0 z-[70] bg-black/55 flex items-center justify-center p-4" data-rb-backdrop data-no-click-sound>
        <div role="alertdialog" aria-modal="true" aria-labelledby="${titleId}" aria-describedby="${msgId}" class="w-full max-w-sm rbx-panel ${isOffline ? 'border-[#262d38]' : ''} overflow-hidden text-rb-base">
          <div class="rbx-modal-header px-4 py-2.5 font-bold" id="${titleId}">${esc(title)}</div>
          <p class="px-4 py-4 text-rb-text-2" id="${msgId}">${esc(message)}</p>
          <div class="px-4 pb-4 flex justify-end gap-2">
            <button type="button" data-rb-cancel class="rbx-btn-grey px-4 py-1.5">Cancel</button>
            <button type="button" data-rb-ok class="${danger ? 'rbx-btn-red' : 'rbx-btn-blue'} px-4 py-1.5">${esc(okLabel)}</button>
          </div>
        </div>
      </div>`;
    const dialogEl = host.querySelector('[role="alertdialog"]') as HTMLElement;
    const cancelBtn = host.querySelector('[data-rb-cancel]') as HTMLButtonElement;
    const okBtn = host.querySelector('[data-rb-ok]') as HTMLButtonElement;
    let releaseTrap: (() => void) | null = null;
    let settled = false;
    const done = (v: boolean) => {
      if (settled) return;
      settled = true;
      releaseTrap?.();
      releaseTrap = null;
      host.remove();
      uiSound('uiClose');
      resolve(v);
    };
    okBtn.addEventListener('click', () => done(true));
    cancelBtn.addEventListener('click', () => done(false));
    host.querySelector('[data-rb-backdrop]')!.addEventListener('click', (e) => { if (e.target === e.currentTarget) done(false); });
    document.body.appendChild(host);
    uiSound('uiOpen');
    releaseTrap = trapModalFocus(dialogEl, {
      onEscape: () => done(false),
      initialFocus: cancelBtn,
      blockBackgroundKeys: true,
    });
  });
}
