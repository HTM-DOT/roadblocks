import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Minimal browser globals so UI modules that touch storage on import can be tested in Node.
const memStorage = new Map<string, string>();
if (typeof (globalThis as any).localStorage === 'undefined') {
  (globalThis as any).localStorage = {
    getItem: (k: string) => memStorage.get(k) ?? null,
    setItem: (k: string, v: string) => { memStorage.set(k, String(v)); },
    removeItem: (k: string) => { memStorage.delete(k); },
    clear: () => { memStorage.clear(); },
  };
}
if (typeof (globalThis as any).window === 'undefined') {
  (globalThis as any).window = {
    location: { hash: '', origin: 'http://localhost', hostname: 'localhost', protocol: 'http:' },
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout,
    clearTimeout,
  };
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf8');

test('Bloco 2 #1: portalApp uses history.pushState with popstate/hashchange deduplication', () => {
  const src = readSrc('portalApp.ts');
  assert.match(src, /history\.pushState\(null,\s*'',\s*hash\)/);
  assert.doesNotMatch(src, /history\.replaceState\(null,\s*'',\s*hash\)/);
  assert.match(src, /window\.addEventListener\('popstate'/);
  assert.match(src, /window\.addEventListener\('hashchange'/);
  assert.match(src, /if \(currentHash === this\.lastSyncedHash\) return;/);
});

test('Bloco 2 #2: double-submit locks on trades, quests, currency, messages, catalog resale, and auth', () => {
  const trade = readSrc('tradeViews.ts');
  assert.match(trade, /\[data-tr-act\]\[data-tr-id=/);
  assert.match(trade, /group\.forEach\(\(btn\) => \{ btn\.disabled = true; \}\)/);
  assert.match(trade, /sendBtn\.disabled = true/);

  const plat = readSrc('platformViews.ts');
  assert.match(plat, /btn\.textContent = 'Claiming\.\.\.'/);
  assert.match(plat, /submitBtn\.textContent = 'Converting\.\.\.'/);
  assert.match(plat, /submitBtn\.textContent = 'Sending\.\.\.'/);

  const cat = readSrc('catalogViews.ts');
  assert.match(cat, /btn\.textContent = 'Listing\.\.\.'/);
  assert.match(cat, /btn\.textContent = 'Cancelling\.\.\.'/);

  const portal = readSrc('portalApp.ts');
  assert.match(portal, /submitBtn\.textContent = tab === 'signup' \? 'Creating\.\.\.' : 'Signing in\.\.\.'/);
});

test('Bloco 2 #3: async handlers wrap network calls in try/catch with Retry UI for comments & guestbook', () => {
  const social = readSrc('socialViews.ts');
  assert.match(social, /addFrBtn\.textContent = 'Request Sent'/);
  assert.match(social, /Failed to send friend request\./);

  const cat = readSrc('catalogViews.ts');
  assert.match(cat, /id="cid-comments-retry"/);
  assert.match(cat, /Failed to equip item\./);
  assert.match(cat, /Failed to post comment\./);

  const portal = readSrc('portalApp.ts');
  assert.match(portal, /Failed to share activity post\./);
  assert.match(portal, /Failed to submit vote\./);
  assert.match(portal, /id="gb-retry"/);
  assert.match(portal, /Failed to update avatar\./);
  assert.match(portal, /Failed to generate WebRTC offer\./);
  assert.match(portal, /Invalid WebRTC answer\./);
  assert.match(portal, /Failed to join WebRTC offer\./);
});

test('Bloco 2 #4: bundles report Owned correctly and Try On My Avatar overlays bundle items', async () => {
  const cat = readSrc('catalogViews.ts');
  assert.match(cat, /if \(item\.kind === 'bundle'\)/);
  assert.match(cat, /store\.isHatUnlocked\(b\.hatId\)/);
  assert.match(cat, /u\.ownedHats\.includes\(b\.hatId\)/);
  assert.match(cat, /if \(!tryOnMine\) return \{ cfg: \{ \.\.\.item\.previewAvatar \}, px: null \};/);
  assert.match(cat, /base\.hat = b\.hatId;/);
});

test('Bloco 2 #5: global search uses click, focusout containment, and reqSeq race guard', () => {
  const portal = readSrc('portalApp.ts');
  assert.match(portal, /let reqSeq = 0;/);
  assert.match(portal, /if \(mySeq !== reqSeq \|\| !inputEl\.isConnected \|\| inputEl\.value\.trim\(\) !== q\) return;/);
  assert.match(portal, /container\?\.addEventListener\('focusout'/);
  assert.match(portal, /if \(next && container\.contains\(next\)\) return;/);
  assert.match(portal, /\[data-gs-place\]'\)\.forEach\(\(b\) => b\.addEventListener\('click'/);
  assert.doesNotMatch(portal, /\[data-gs-place\]'\)\.forEach\(\(b\) => b\.addEventListener\('mousedown'/);
});

test('Bloco 2 #6: zero static 3D thumbnail/viewport imports in portalApp.ts & platformViews.ts', () => {
  const portal = readSrc('portalApp.ts');
  const plat = readSrc('platformViews.ts');
  assert.doesNotMatch(portal, /^import\s+\{[^}]*\}\s+from\s+'\.\.\/engine\/thumbnails'/m);
  assert.doesNotMatch(portal, /^import\s+\{[^}]*AvatarViewport[^}]*\}\s+from\s+'\.\/avatarViewport'/m);
  assert.doesNotMatch(plat, /^import\s+\{[^}]*renderAvatarPortrait[^}]*\}\s+from\s+'\.\.\/engine\/thumbnails'/m);
  assert.match(portal, /import\('\.\.\/engine\/thumbnails'\)/);
  assert.match(portal, /import\('\.\/avatarViewport'\)/);
  assert.match(plat, /import\('\.\.\/engine\/thumbnails'\)/);
  assert.match(plat, /export function hydrateSavedOutfitsAvatars/);
});

test('Bloco 2 #7: Trade Composer updates item selection in-place with aria-pressed', () => {
  const trade = readSrc('tradeViews.ts');
  assert.match(trade, /aria-pressed="\$\{active\}"/);
  assert.match(trade, /b\.setAttribute\('aria-pressed', String\(active\)\)/);
  assert.match(trade, /id="trc-mine-count"/);
  assert.match(trade, /id="trc-theirs-count"/);
});

test('Bloco 2 #8: shared trapModalFocus in rbDialog.ts, dialog role on inner panels, non-button notifications', () => {
  const dlg = readSrc('rbDialog.ts');
  assert.match(dlg, /export function trapModalFocus/);

  const portal = readSrc('portalApp.ts');
  assert.match(portal, /this\.activeModalCleanup = trapModalFocus\(/);
  assert.doesNotMatch(portal, /id="(?:am|cm|nm|hm|p2p)-backdrop"[^>]*role="dialog"/);
  assert.match(portal, /: `<div class="w-full text-left rbx-subpanel p-2\.5 \$\{unreadCls\}">\$\{bodyHtml\}<\/div>`/);
});

test('Bloco 2 #9: Place cards avoid nested interactive controls and hide Quick Play overlay on touch devices', () => {
  const portal = readSrc('portalApp.ts');
  const css = readSrc('../index.css');
  assert.doesNotMatch(portal, /<article[^>]*role="button"[^>]*data-open-place/);
  assert.match(portal, /data-open-place-btn=/);
  assert.match(portal, /rb-quickplay-overlay pointer-events-none/);
  assert.match(portal, /focus-visible:opacity-100 focus-visible:pointer-events-auto/);
  assert.match(css, /@media \(hover: none\), \(pointer: coarse\)/);
  assert.match(css, /\.rb-quickplay-overlay\s*\{\s*display:\s*none;/);
});

test('Bloco 2 #10: contrastTextForHex picks WCAG-compliant text, disposed check in comments, offline polish, cached tabs', async () => {
  const { contrastTextForHex } = await import('./portalApp');
  assert.match(contrastTextForHex('#000000'), /text-white/);
  assert.match(contrastTextForHex('#1b2a35'), /text-white/);
  assert.match(contrastTextForHex('#111827'), /text-white/);
  assert.match(contrastTextForHex('#ffffff'), /text-\[#111827\]/);
  assert.match(contrastTextForHex('#f5cd30'), /text-\[#111827\]/);

  const cat = readSrc('catalogViews.ts');
  assert.match(cat, /if \(disposed \|\| !listEl\.isConnected\) return;/);

  const portal = readSrc('portalApp.ts');
  assert.match(portal, /placeholder="\$\{isOffline \? 'Search games\.\.\.' : 'Search places, items, players\.\.\.'\}"/);
  assert.match(portal, /isOffline \? 'grid-cols-3' : 'grid-cols-4'/);

  const plat = readSrc('platformViews.ts');
  assert.match(plat, /if \(cachedData\) renderView\(cachedData, mySeq\);/);

  const trade = readSrc('tradeViews.ts');
  assert.match(trade, /if \(cachedData\) renderView\(cachedData, mySeq\);/);
});

test('Wave 2 UI-1 #1: Home renders Continue Playing shelf with live recentIds, Favorite Places, and Quick-Play', () => {
  const portal = readSrc('portalApp.ts');
  assert.match(portal, /<span>Continue Playing<\/span>/);
  assert.match(portal, /for \(const id of recentIds\)/);
  assert.match(portal, /<span>Favorite Places<\/span>/);
  assert.match(portal, /id="home-see-favorites"/);
  assert.match(portal, /const quickPlayId = recentPlaces\[0\]\?\.place\.id \|\| 'crossroads';/);
  assert.match(portal, /Play \$\{esc\(quickPlayTitle\)\}/);
  assert.match(portal, /this\.playBestServer\(quickPlayId\)/);
});

test('Wave 2 UI-1 #2: Game Detail has Favorites toggle, Gamepasses tab, Copy Link, vote aria-pressed, Edit & Fork in Studio', () => {
  const portal = readSrc('portalApp.ts');
  assert.match(portal, /id="gd-favorite"[^>]*aria-pressed="\$\{isFav\}"/);
  assert.match(portal, /platformApi\.favoritePlace\(this\.activePlaceId\)/);
  assert.match(portal, /data-dtab="gamepasses"[^>]*>Gamepasses<\/button>/);
  assert.match(portal, /platformApi\.listPlaceGamepasses\(pid\)/);
  assert.match(portal, /platformApi\.buyPlaceGamepass\(/);
  assert.match(portal, /platformApi\.createPlaceGamepass\(/);
  assert.match(portal, /platformApi\.updatePlaceGamepass\(/);
  assert.match(portal, /id="gd-copy-link"/);
  assert.match(portal, /id="gd-like"[^>]*aria-pressed="\$\{curVote === 'up'\}"/);
  assert.match(portal, /id="gd-dislike"[^>]*aria-pressed="\$\{curVote === 'down'\}"/);
  assert.match(portal, /id="gd-edit-studio"/);
  assert.match(portal, /const canFork = !!official \|\| \(!!community && !community\.copyLocked\);/);
  assert.match(portal, /id="gd-fork-studio"/);
});

test('Wave 2 UI-1 #3: Session expiration hook, pending trades badge, offline LAN/user link, daily stipend, and copy updates', () => {
  const portal = readSrc('portalApp.ts');
  assert.match(portal, /platformApi\.onSessionExpired\(/);
  assert.match(portal, /platformApi\.pendingInboundTradesCount/);
  assert.match(portal, /navBtn\('trades', 'Trades', pendingTrades\)/);
  assert.match(portal, /placeholder="Search games & catalog"/);
  assert.match(portal, /title="Trade Currency \(Tix -> R\$\)"/);
  assert.match(portal, /60,000 bricks/);
  assert.doesNotMatch(portal, /12,000 bricks/);
  assert.match(portal, /platformApi\.dailyStipendBanner/);
  assert.doesNotMatch(portal, /globalSearchTimer/);
  assert.match(portal, /u\.badges\?\.\[h\.badgeReq\]/);
  assert.match(portal, /id="av-wardrobe-search"/);
  assert.match(portal, /\[data-rename-outfit\]/);
  assert.match(portal, /\[data-update-outfit\]/);
});

test('Wave 2 UI-1 #4: Zero native browser dialogs (confirm/alert/prompt) or OS emojis in portalApp.ts', () => {
  const portal = readSrc('portalApp.ts');
  assert.doesNotMatch(portal, /\bwindow\.(confirm|alert|prompt)\b/);
  assert.doesNotMatch(portal, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
});

test('Bloco 3 #1 Studio: publish skybox & copyLocked, Split mode shortcuts, autosave/beforeunload, explorer search & 1-8 legend', () => {
  const studioViews = readSrc('studioViews.ts');
  const studio = readSrc('../studio/studio.ts');
  assert.match(studioViews, /id="st-uncopylocked"/);
  assert.match(studioViews, /Allow Copying \(Uncopylocked\)/);
  assert.match(studioViews, /skybox: draft\.skybox/);
  assert.match(studioViews, /copyLocked: draft\.copyLocked/);
  assert.match(studioViews, /studio\.setViewportActive\(viewMode === '3d' \|\| viewMode === 'split'\)/);
  assert.match(studio, /el\.isContentEditable/);
  assert.match(studioViews, /roadblocks_studio_autosave_/);
  assert.match(studioViews, /id="st-autosave-banner"/);
  assert.match(studioViews, /window\.addEventListener\('beforeunload', onBeforeUnload\)/);
  assert.match(studioViews, /id="st-explorer-search"/);
  assert.match(studioViews, /id="st-explorer-show-all"/);
  assert.match(studioViews, /<kbd>1<\/kbd>–<kbd>8<\/kbd>/);
  assert.match(studioViews, /Rotate 3D/);
});

test('Bloco 3 #2 HUD & Settings: cooldown overlay, touch aim/zoom, FOV/InvertY/Shadows/mixer, spectator nav, chat toggle, players actions', () => {
  const gc = readSrc('gameClient.ts');
  assert.match(gc, /world\.pCooldown\[localSlot\]/);
  assert.match(gc, /data-cd-overlay=/);
  assert.match(gc, /this\.touchAimBtn\.disabled = !isRangedTool/);
  assert.match(gc, /id="gc-touch-zoom-in"/);
  assert.match(gc, /id="gc-touch-zoom-out"/);
  assert.match(gc, /this\.pinchDist/);
  assert.match(gc, /id="set-fov"/);
  assert.match(gc, /id="set-inverty"/);
  assert.match(gc, /id="set-shadows"/);
  assert.match(gc, /data-bus-vol=/);
  assert.match(gc, /setBusVolume/);
  assert.match(gc, /id="gc-spec-prev"/);
  assert.match(gc, /id="gc-spec-next"/);
  assert.match(gc, /id="gc-chat-toggle"/);
  assert.match(gc, /data-pl-mute=/);
  assert.match(gc, /data-pl-profile=/);
  assert.match(gc, /data-pl-kick=/);
});

test('Bloco 3 #3 Portal, Catalog, Social, Servers & Unslop polish', () => {
  const portal = readSrc('portalApp.ts');
  const cat = readSrc('catalogViews.ts');
  const social = readSrc('socialViews.ts');
  const plat = readSrc('platformViews.ts');
  const trade = readSrc('tradeViews.ts');
  const css = readSrc('../index.css');
  const sounds = readSrc('uiSounds.ts');

  // Gamepasses Disabled contrast + delete 0-sales + uiPurchase
  assert.match(css, /\.rb-badge\s*\{[^}]*background:\s*var\(--color-rb-text-2\)/);
  assert.match(portal, /rb-badge rb-badge-slate">Disabled</);
  assert.match(portal, /data-gp-del=/);
  assert.match(portal, /uiSound\('uiPurchase'\)/);

  // Catalog & Resale rbConfirm + 20:1 + RAP sort + AvatarViewport Reset/Spin/Pose + no sparkle
  assert.match(cat, /rbConfirm\('Confirm Purchase'/);
  assert.match(cat, /rbConfirm\('Confirm Resale Purchase'/);
  assert.match(cat, /item\.bestResaleBux \* 20/);
  assert.match(cat, /item\.price \* 20/);
  assert.match(cat, /value="rap-desc"/);
  assert.match(cat, /id="cid-vp-spin"/);
  assert.match(cat, /id="cid-vp-reset"/);
  assert.match(cat, /data-cid-pose=/);
  assert.doesNotMatch(cat, /uiIcon\('sparkle'/);

  // P2P QR fix (no .slice(0, 120))
  assert.doesNotMatch(portal, /offer\.slice\(0,\s*120\)/);

  // Block 2 controls: cancel friend request, delete PM, delete comments, block user, change password, portal sound mute
  assert.match(social, /data-fr-cancel=/);
  assert.match(social, /id="up-block-user"/);
  assert.match(social, /id="up-pass-form"/);
  assert.match(social, /No players found/);
  assert.match(plat, /data-del-msg=/);
  assert.match(portal, /data-del-gb-comment=/);
  assert.match(cat, /data-del-item-comment=/);
  assert.match(sounds, /export function isPortalSoundMuted/);
  assert.match(portal, /id="nav-sound-toggle"/);

  // Server browser: no fake 24ms, Full disabled, Refresh/HideFull/Host/RoomCode
  assert.doesNotMatch(portal, /pingMs:\s*24/);
  assert.match(portal, /'Live'/);
  assert.match(portal, /id="gs-refresh"/);
  assert.match(portal, /id="gs-hide-full"/);
  assert.match(portal, /id="gs-host"/);
  assert.match(portal, /id="gs-room-code-form"/);

  // Safe outfit rename (save before delete), explicit showToast kind, Offline guestbook, mobile LAN button, Counter prefill, Unslop
  assert.match(portal, /const savedNew = await platformApi\.saveCurrentOutfit\(nextName\)/);
  assert.match(portal, /private showToast\(msg: string, kind\?: 'success' \| 'error' \| 'info'\)/);
  assert.match(portal, /Guestbook comments are only available for published Online places\./);
  assert.match(portal, /class="js-open-conn rbx-nav-tab">Server \/ LAN Settings</);
  assert.match(trade, /data-tr-counter-id=/);
  assert.doesNotMatch(portal, /bg-\[#fffbeb\]/);
  assert.doesNotMatch(portal, /Official Places \(6\)/);
  assert.match(portal, /Official Places \(\$\{PLACES\.length\}\)/);
  assert.match(portal, /this\.avatarPose === p \? 'rbx-btn-blue' : 'rbx-btn-grey'/);

  // Zero native dialogs or OS emojis across all modified UI files
  for (const rel of ['portalApp.ts', 'catalogViews.ts', 'socialViews.ts', 'platformViews.ts', 'tradeViews.ts', 'gameClient.ts', 'studioViews.ts']) {
    const src = readSrc(rel);
    assert.doesNotMatch(src, /\bwindow\.(confirm|alert|prompt)\b/, `${rel} must not use window dialogs`);
    assert.doesNotMatch(src, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2728}]/u, `${rel} must not use OS emojis`);
  }
});
