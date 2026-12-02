import './index.css';
import { BloxPortalApp } from './ui/portalApp';

const root = document.getElementById('root')!;
new BloxPortalApp(root);

if (import.meta.env.DEV) {
  // Dev-only audition hook: __rbSound.play('jump') in the console.
  void Promise.all([import('./engine/audio'), import('./engine/audio/toyKit')]).then(([audio, kit]) => {
    (window as unknown as { __rbSound: unknown }).__rbSound = {
      play: (id: import('./engine/audio/toyKit').ToyKitId) => {
        const engine = audio.getSoundEngine();
        engine.unlock();
        return engine.playPreset(id);
      },
      ids: Object.keys(kit.TOY_KIT),
    };
  });
}
