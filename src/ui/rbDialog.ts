// In-site replacement for window.confirm, styled like the portal modals.
import { uiSound } from './uiSounds';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Resolves true when the user confirms; Esc, backdrop click and Cancel resolve false. */
export function rbConfirm(title: string, message: string, okLabel = 'OK', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.innerHTML = `
      <div class="fixed inset-0 z-[70] bg-black/55 flex items-center justify-center p-4" data-rb-backdrop data-no-click-sound>
        <div role="alertdialog" aria-modal="true" aria-labelledby="rb-cf-title" aria-describedby="rb-cf-msg" class="w-full max-w-sm rbx-panel overflow-hidden text-rb-base">
          <div class="rbx-panel-header px-4 py-2 font-bold text-rb-text" id="rb-cf-title">${esc(title)}</div>
          <p class="px-4 py-4 text-rb-text-2" id="rb-cf-msg">${esc(message)}</p>
          <div class="px-4 pb-4 flex justify-end gap-2">
            <button type="button" data-rb-cancel class="rbx-btn-grey px-4 py-1.5 rounded">Cancel</button>
            <button type="button" data-rb-ok class="${danger ? 'rbx-btn-red' : 'rbx-btn-blue'} px-4 py-1.5 rounded">${esc(okLabel)}</button>
          </div>
        </div>
      </div>`;
    const prevFocus = document.activeElement as HTMLElement | null;
    const done = (v: boolean) => {
      document.removeEventListener('keydown', onKey, true);
      host.remove();
      uiSound('uiClose');
      prevFocus?.focus?.();
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); done(false); }
    };
    host.querySelector('[data-rb-ok]')!.addEventListener('click', () => done(true));
    host.querySelector('[data-rb-cancel]')!.addEventListener('click', () => done(false));
    host.querySelector('[data-rb-backdrop]')!.addEventListener('click', (e) => { if (e.target === e.currentTarget) done(false); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(host);
    uiSound('uiOpen');
    (host.querySelector('[data-rb-cancel]') as HTMLButtonElement).focus();
  });
}
