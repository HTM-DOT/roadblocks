// Toy UI sounds for the portal, dialogs and the in-game HUD.
import { getSoundEngine } from '../engine/audio';

const CLICKABLE = 'button, [role="button"], .rb-chip, a[href], summary';
const installed = new WeakSet<HTMLElement>();

/** One delegated click sound per root; add data-no-click-sound to opt an element out (it plays its own cue). */
export function installUiSounds(root: HTMLElement): void {
  if (installed.has(root)) return;
  installed.add(root);
  const unlock = () => getSoundEngine().unlock();
  root.addEventListener('pointerdown', unlock, { capture: true });
  root.addEventListener('keydown', unlock, { capture: true });
  root.addEventListener('click', (e) => {
    const el = (e.target as Element | null)?.closest?.(CLICKABLE);
    if (!el || el.closest('[data-no-click-sound]')) return;
    if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return;
    getSoundEngine().playPreset('uiClick', undefined, undefined, undefined, { bus: 'ui' });
  }, { capture: true });
}

/** Cues share one cooldown key so chained cues (purchase → "Equipped" toast) play only the first. */
export function uiSound(id: 'uiOpen' | 'uiClose' | 'uiNotify' | 'uiPurchase' | 'uiError'): void {
  const s = getSoundEngine();
  s.unlock();
  s.playPreset(id, undefined, undefined, undefined, { bus: 'ui', key: 'uiCue', cooldownMs: 300 });
}
