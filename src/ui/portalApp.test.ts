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

test('Bloco 1 UX P1: trade accept confirm, resale details, counter-trade prefill, P2P #/game/ route, password minlength, focus/tab guard', () => {
  const portal = readSrc('portalApp.ts');
  const cat = readSrc('catalogViews.ts');
  const trade = readSrc('tradeViews.ts');
  const social = readSrc('socialViews.ts');

  // #4: Trade accept requires rbConfirm with send/receive summary and unfavorable RAP warning
  assert.match(trade, /import \{ rbConfirm, trapModalFocus \} from '\.\/rbDialog';/);
  assert.match(trade, /rbConfirm\(\s*'Confirm Trade Acceptance'/);
  assert.match(trade, /Warning: You are giving/);

  // #5: Resale confirmation prints actual R$ price, #serial, and seller name (never "(Buy)")
  assert.doesNotMatch(cat, /\(\$\{origLabel\}\)/);
  assert.match(cat, /data-resale-price="\$\{l\.priceBux\}"/);
  assert.match(cat, /Buy Limited "\$\{item\.name\}"\$\{serialPart\} for \$\{pricePart\} from \$\{sellerName\}\?/);

  // #9: Active editable focus guard covers inputs/textareas/contentEditable and trades tab persists across re-renders
  assert.match(portal, /if \(active\.isContentEditable\) return true;/);
  assert.match(portal, /if \(tag === 'TEXTAREA'\) return true;/);
  assert.match(portal, /id === 'home-feed-in'/);
  assert.match(portal, /id === 'gs-room-code-in'/);
  assert.match(trade, /let savedTradesTab: 'inbound' \| 'outbound' \| 'completed' = 'inbound';/);
  assert.match(trade, /savedTradesTab = activeTab;/);

  // #10: Counter-Trade prefill computes initial RAP immediately and calls updateFeePreviews() on mount
  assert.match(trade, /id="trc-mine-rap"[^>]*>RAP: \$\{sumRap\(Array\.from\(selectedMine\), instById\)/);
  assert.match(trade, /id="trc-theirs-rap"[^>]*>RAP: \$\{sumRap\(Array\.from\(selectedTheirs\), instById\)/);
  assert.match(trade, /updateFeePreviews\(\);\s*offerInp\?\.addEventListener/);

  // #15: P2P QR fallback uses #/game/ route and parseHashRoute supports both game/ and place/
  assert.doesNotMatch(portal, /#\/place\/\$\{encodeURIComponent/);
  assert.match(portal, /#\/game\/\$\{encodeURIComponent\(placeId\)\}/);
  assert.match(portal, /h\.startsWith\('game\/'\) \|\| h\.startsWith\('place\/'\)/);

  // #16: Current password input accepts 4+ chars while new password enforces 6+ chars
  assert.match(social, /id="up-pass-cur"[^>]*minlength="4"/);
  assert.match(social, /id="up-pass-new"[^>]*minlength="6"/);
});

test('Bloco 1 UX P2 & P3: mobile profile, scroll/messages?to=, outfit delete confirm, WebGL fallback, loading/async avatars, CTAs, ARIA & copy', () => {
  const portal = readSrc('portalApp.ts');
  const cat = readSrc('catalogViews.ts');
  const trade = readSrc('tradeViews.ts');
  const social = readSrc('socialViews.ts');
  const plat = readSrc('platformViews.ts');

  // #17: Explicit My Profile button in mobile drawer
  assert.match(portal, /class="js-open-my-profile rbx-nav-tab">My Profile<\/button>/);

  // #18: Scroll preservation on popstate + messages?to= serialization
  assert.match(portal, /private scrollPositions = new Map<string, number>\(\);/);
  assert.match(portal, /#\/messages\?to=\$\{encodeURIComponent\(this\.messageComposeTo\)\}/);

  // #19: Deleting saved outfit requires danger rbConfirm
  assert.match(portal, /rbConfirm\('Delete Outfit', `Delete saved outfit "\$\{outfitName\}"\? This cannot be undone\.`, 'Delete', true\)/);

  // #20: AvatarViewport initialization wrapped in try/catch with 2D fallback
  assert.match(cat, /try \{\s*vp = new AvatarViewport\(canvas, initPv\.cfg, initPv\.px\);\s*\} catch/);
  assert.match(cat, /id="cid-2d-fallback"/);
  assert.match(portal, /try \{\s*vp = new AvatarViewport\(canvas/);
  assert.match(portal, /id="avatar-2d-fallback"/);

  // #21: Trade composer loading shell + busy/disabled states on Refresh, Trade, Save Profile
  assert.match(trade, /id="trc-loading-backdrop"/);
  assert.match(trade, /refreshBtn\.textContent = 'Refreshing\.\.\.'/);
  assert.match(plat, /refreshBtn\.textContent = 'Refreshing\.\.\.'/);
  assert.match(social, /tradeUserBtn\.textContent = 'Opening\.\.\.'/);
  assert.match(social, /submitBtn\.textContent = 'Saving\.\.\.'/);

  // #22: Zero synchronous renderAvatarPortrait loops in socialViews.ts & tradeViews.ts
  assert.doesNotMatch(social, /renderAvatarPortrait\(/);
  assert.doesNotMatch(trade, /renderAvatarPortrait\(/);
  assert.match(social, /hydrateAvatarImages\(/);
  assert.match(trade, /hydrateAvatarImages\(/);

  // #23: Offline/signed-out CTAs + message draft preservation
  assert.match(trade, /id="tr-go-online"/);
  assert.match(trade, /id="tr-signin-btn"/);
  assert.match(social, /id="ppl-go-online"/);
  assert.match(plat, /id="msg-go-online"/);
  assert.match(plat, /const savedMessageDraft = \{ to: '', subject: '', body: '' \};/);
  assert.match(plat, /id="pm-body"[^>]*>\$\{esc\(composeBody\)\}<\/textarea>/);

  // #24: ARIA tablist/tab/aria-selected, label for=, mobile aria-expanded, combobox keyboard nav
  assert.match(portal, /id="nav-mobile-toggle"[^>]*aria-expanded=/);
  assert.match(portal, /role="combobox" aria-autocomplete="list"/);
  assert.match(portal, /ev\.key === 'ArrowDown'/);
  assert.match(portal, /ev\.key === 'ArrowUp'/);
  assert.match(portal, /<label for="am-user"/);
  assert.match(cat, /role="tablist" aria-label="Catalog categories"/);
  assert.match(trade, /role="tablist" aria-label="Trade categories"/);
  assert.match(plat, /<label for="tc-amt"/);
  assert.match(plat, /<label for="pm-body"/);

  // #35, #36, #37: Daily Quests button rename, zero technical jargon, touch-friendly game card quick-play
  assert.match(plat, /id="home-open-trade"[^>]*>\s*Tix &rarr; R\$\s*<\/button>/);
  assert.doesNotMatch(portal, /BroadcastChannel|lan-signal\.mjs|SDP offer exceeds QR capacity|requires the updated online server/);
  assert.doesNotMatch(social, /requires the updated online server/);
  assert.doesNotMatch(plat, /requires the updated online server/);
  assert.match(portal, /\[@media\(hover:none\),\(pointer:coarse\)\]:inline-flex/);
});

test('Bloco 1 UX Audit P0 & P1: guestbook delete, WebGL2 fallback throw, blocked users unblock UI, full-slot outfit rename, Studio SPA exit guard', () => {
  const portal = readSrc('portalApp.ts');
  const vp = readSrc('avatarViewport.ts');
  const social = readSrc('socialViews.ts');

  // #1 [P0]: Guestbook delete calls platformApi.deletePlaceGuestbookComment(pid, cid)
  assert.match(portal, /await platformApi\.deletePlaceGuestbookComment\(pid, cid\)/);
  assert.doesNotMatch(portal, /deleteGuestbookComment/);

  // #2 [P1]: AvatarViewport throws when WebGL2FallbackRenderer.create returns null (before rAF)
  assert.match(vp, /if \(!this\.renderer\) \{\s*throw new Error\('WebGL2 context unavailable for AvatarViewport'\);\s*\}/);
  assert.match(vp, /this\.init\(\);\s*activeViewportCount\+\+;/);
  assert.match(portal, /#avatar-vp-top-controls'\)\?\.classList\.add\('hidden'\)/);

  // #3 [P1]: Blocked users can be viewed and unblocked from profile and People directory
  assert.match(social, /platformApi\.fetchBlockedUsers\(\)/);
  assert.match(social, /platformApi\.unblockUser\(/);
  assert.match(social, /id="up-unblock-user"/);
  assert.match(social, /id="ppl-blocked-section"/);
  assert.match(social, /data-unblock-user="/);

  // #4 [P1]: Rename Saved Outfit handles full slots (MAX_SAVED_OUTFITS) with rollback snapshot
  assert.match(portal, /import \{ MAX_SAVED_OUTFITS \} from '\.\.\/platform\/quests';/);
  assert.match(portal, /const atSlotCap = platformApi\.getActiveOutfits\(\)\.length >= MAX_SAVED_OUTFITS;/);
  assert.match(portal, /await platformApi\.saveCurrentOutfit\(rollbackSnapshot\.name\)\.catch\(\(\) => \{\}\);/);

  // Frozen contract: Studio SPA exit guard checks hasUnsavedChanges() and confirms via rbConfirm
  assert.match(portal, /hasUnsavedChanges\?:\s*\(\) => boolean/);
  assert.match(portal, /rbConfirm\(\s*'Unsaved Studio Changes'/);
});

test('Bloco 1 UX Audit P2 & P3: AvatarViewport spin sync/reduced-motion/keyboard, mobile badge, ARIA, rbDialog shortcuts, Trade & async busy states, P3 polish', () => {
  const portal = readSrc('portalApp.ts');
  const cat = readSrc('catalogViews.ts');
  const vp = readSrc('avatarViewport.ts');
  const dlg = readSrc('rbDialog.ts');
  const trade = readSrc('tradeViews.ts');
  const social = readSrc('socialViews.ts');

  // #5 [P2]: AvatarViewport onAutoSpinChange, prefers-reduced-motion, keyboard rotation, customizer Spin/Reset
  assert.match(vp, /prefers-reduced-motion: reduce/);
  assert.match(vp, /setOnAutoSpinChange/);
  assert.match(vp, /e\.key === 'ArrowLeft'/);
  assert.match(vp, /e\.key === 'ArrowRight'/);
  assert.match(vp, /setAttribute\('tabindex', '0'\)/);
  assert.match(cat, /vp\.setOnAutoSpinChange\(syncSpinBtn\)/);
  assert.match(cat, /id="cid-3d-canvas"[^>]*tabindex="0"/);
  assert.match(portal, /id="avatar-3d-canvas"[^>]*tabindex="0"/);
  assert.match(portal, /id="avatar-vp-spin"/);
  assert.match(portal, /id="avatar-vp-reset"/);
  assert.match(portal, /vp\.setOnAutoSpinChange\(syncAvSpinBtn\)/);

  // #6 [P2]: Mobile hamburger menu toggle shows aggregate pending badge
  assert.match(portal, /const mobilePendingTotal = pendingFr \+ pendingTrades \+ unreadNtf \+ unreadMsg;/);
  assert.match(portal, /id="nav-mobile-badge"/);

  // #7 [P2]: ARIA tablist/tab/aria-selected on Games & Game Detail, aria-labels, and Host Server label for=
  assert.match(portal, /id="nav-conn-pill"[^>]*aria-label=/);
  assert.match(portal, /id="cat-search"[^>]*aria-label="Search Places or Creators"/);
  assert.match(portal, /id="cat-sort"[^>]*aria-label="Sort games"/);
  assert.match(portal, /class="rbx-tab-strip" role="tablist" aria-label="Game sources"/);
  assert.match(portal, /data-gsource="\$\{id\}" type="button" role="tab" aria-selected=/);
  assert.match(portal, /role="tablist" aria-label="Game details"/);
  assert.match(portal, /data-dtab="about" type="button" role="tab" aria-selected=/);
  assert.match(portal, /<label for="hm-name"/);
  assert.match(portal, /<label for="hm-max"/);
  assert.match(portal, /<label for="hm-bots"/);
  assert.match(portal, /id="p2p-offer-out" aria-label=/);
  assert.match(portal, /id="p2p-ans-in" aria-label=/);
  assert.match(portal, /id="p2p-join-in" aria-label=/);
  assert.match(portal, /id="p2p-join-out" aria-label=/);

  // #8 [P2]: rbConfirm/trapModalFocus does not block Ctrl/Meta/Alt or F1-F12 shortcuts
  assert.match(dlg, /e\.ctrlKey \|\| e\.metaKey \|\| e\.altKey/);
  assert.match(dlg, /F\(\?:\[1-9\]\|1\[0-2\]\)/);

  // #9 [P2]: Trade composer responsive grid, inline R$ hint, and async Join/Follow/Fork/Edit busy + try/catch
  assert.match(trade, /grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto/);
  assert.match(trade, /id="trc-bux-hint"/);
  assert.match(portal, /Failed to join room\./);
  assert.match(portal, /Failed to join friend\./);
  assert.match(portal, /forkBtn\.textContent = 'Forking\.\.\.'/);
  assert.match(portal, /editBtn\.textContent = 'Opening\.\.\.'/);
  assert.match(portal, /Failed to join server\./);

  // #10 [P3]: Catalog comment author is clickable button[data-open-user]
  assert.match(cat, /<button type="button" data-open-user="\$\{esc\(c\.author\)\}"/);

  // #11 [P3]: Avatar Body Colors R6 limbs and swatches have aria-pressed
  assert.match(portal, /<button data-part="\$\{key\}" type="button" aria-pressed="\$\{this\.selectedPart === key\}"/);
  assert.match(portal, /data-swatch="\$\{sw\.id\}"[^>]*aria-pressed="\$\{av\[this\.selectedPart\] === sw\.id\}"/);

  // #12 [P3]: No text-[10px] in socialViews or portalApp guestbook; Activity Feed avatar removes duplicate tab-stop
  assert.doesNotMatch(social, /text-\[10px\]/);
  assert.doesNotMatch(portal, /text-\[10px\]/);
  assert.match(portal, /alt="" tabindex="-1" aria-hidden="true"[^>]*data-open-user="\$\{esc\(post\.username\)\}"/);
});

test('Bloco 1 UX Audit P2 runtime: trapModalFocus with blockBackgroundKeys allows browser shortcuts (Ctrl/Meta/Alt/F1-F12)', async () => {
  const listeners = new Map<string, Array<(e: any) => void>>();
  const prevDoc = (globalThis as any).document;
  const mockDoc = {
    activeElement: null,
    addEventListener: (type: string, fn: (e: any) => void) => {
      const arr = listeners.get(type) || [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (e: any) => void) => {
      const arr = listeners.get(type) || [];
      listeners.set(type, arr.filter((x) => x !== fn));
    },
  };
  (globalThis as any).document = mockDoc;
  try {
    const { trapModalFocus } = await import('./rbDialog');
    const fakeDialog: any = {
      hasAttribute: () => true,
      setAttribute: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
      focus: () => {},
      contains: () => false,
    };
    const release = trapModalFocus(fakeDialog, { blockBackgroundKeys: true });
    const fire = (init: Record<string, unknown>) => {
      let prevented = false;
      let stopped = false;
      const ev = {
        key: 'a',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        target: null,
        preventDefault: () => { prevented = true; },
        stopPropagation: () => { stopped = true; },
        ...init,
      };
      for (const fn of listeners.get('keydown') || []) fn(ev);
      return { prevented, stopped };
    };
    assert.deepEqual(fire({ key: 'r', ctrlKey: true }), { prevented: false, stopped: false });
    assert.deepEqual(fire({ key: 'l', metaKey: true }), { prevented: false, stopped: false });
    assert.deepEqual(fire({ key: 'ArrowLeft', altKey: true }), { prevented: false, stopped: false });
    assert.deepEqual(fire({ key: 'F5' }), { prevented: false, stopped: false });
    assert.deepEqual(fire({ key: 'F12' }), { prevented: false, stopped: false });
    assert.deepEqual(fire({ key: 'w' }), { prevented: true, stopped: true });
    release();
  } finally {
    (globalThis as any).document = prevDoc;
  }
});
