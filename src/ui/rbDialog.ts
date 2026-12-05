// In-site replacement for window.confirm, styled like the portal modals.
import { uiSound } from './uiSounds';

let dialogSeq = 0;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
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
    const prevFocus = document.activeElement as HTMLElement | null;
    const cancelBtn = host.querySelector('[data-rb-cancel]') as HTMLButtonElement;
    const okBtn = host.querySelector('[data-rb-ok]') as HTMLButtonElement;
    const done = (v: boolean) => {
      document.removeEventListener('keydown', onKey, true);
      host.remove();
      uiSound('uiClose');
      prevFocus?.focus?.();
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        done(false);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        const active = document.activeElement;
        const next = e.shiftKey
          ? (active === okBtn ? cancelBtn : okBtn)
          : (active === cancelBtn ? okBtn : cancelBtn);
        next.focus();
        return;
      }
      if ((e.key === 'Enter' || e.key === ' ') && host.contains(e.target as Node)) {
        e.stopPropagation();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    okBtn.addEventListener('click', () => done(true));
    cancelBtn.addEventListener('click', () => done(false));
    host.querySelector('[data-rb-backdrop]')!.addEventListener('click', (e) => { if (e.target === e.currentTarget) done(false); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(host);
    uiSound('uiOpen');
    cancelBtn.focus();
  });
}
