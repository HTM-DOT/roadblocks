// Scratch-Style Visual Block Scripting Editor ("Roadblocks Blocks").
// Zero-dependency drag-and-drop visual programming workspace integrated into Roadblocks Studio.

import type { BlockNode, BlockScriptDoc } from '../../server/types';
import {
  BLOCK_CATEGORIES,
  BLOCK_SPECS,
  BLOCK_SPEC_MAP,
  CATEGORY_COLOR,
  SCRIPT_TEMPLATES,
  makeBlock,
  type BlockCategory,
  type BlockSpec,
} from './blockScript';
import { BRICK_PALETTE } from '../engine/avatar';
import { rbConfirm } from '../ui/rbDialog';

export interface BlockEditorCallbacks {
  getScripts: () => BlockScriptDoc[];
  setScripts: (scripts: BlockScriptDoc[]) => void;
  getBrickTags: () => string[];
  getDebugLogs?: () => string[];
  onTemplateApplied?: (templateId: string) => void;
  onToast?: (msg: string) => void;
}

export class VisualBlockEditor {
  private host: HTMLElement;
  private cb: BlockEditorCallbacks;
  private activeScriptIdx = 0;
  private activeCategory: BlockCategory = 'events';
  private activeStackIdx = 0;
  private searchQuery = '';
  private dragOp: string | null = null;
  private armedSocket: { node: BlockNode; fieldName: string; boolOnly: boolean } | null = null;
  private armedSocketEl: HTMLElement | null = null;
  private feedbackMsg = '';
  private undoSnapshot: BlockScriptDoc[] | null = null;
  private compactMode = false;
  private showSplitScripts = false;
  private showSplitPalette = true;

  constructor(host: HTMLElement, cb: BlockEditorCallbacks) {
    this.host = host;
    this.cb = cb;
    this.render();
  }

  private getScripts(): BlockScriptDoc[] {
    return this.cb.getScripts();
  }

  public setCompactMode(compact: boolean): void {
    if (this.compactMode === compact) return;
    this.compactMode = compact;
    if (compact) {
      this.showSplitScripts = false;
      this.showSplitPalette = true;
    }
    this.render();
  }

  private notify(msg: string): void {
    this.feedbackMsg = msg;
    const fb = this.host.querySelector<HTMLElement>('#be-feedback');
    if (fb) {
      fb.textContent = msg;
      fb.classList.remove('hidden');
    }
    this.cb.onToast?.(msg);
  }

  private clearArmedVisual(): void {
    if (this.armedSocketEl) {
      this.armedSocketEl.classList.remove('is-armed');
      this.armedSocketEl.style.outline = '';
      this.armedSocketEl.style.outlineOffset = '';
      this.armedSocketEl.style.boxShadow = '';
      this.armedSocketEl = null;
    }
  }

  private applyArmedVisual(el: HTMLElement): void {
    this.clearArmedVisual();
    el.classList.add('is-armed');
    el.style.outline = '2px solid #f59e0b';
    el.style.outlineOffset = '1px';
    el.style.boxShadow = '0 0 0 3px rgba(245, 158, 11, 0.35)';
    this.armedSocketEl = el;
  }

  private cloneScripts(scripts: BlockScriptDoc[]): BlockScriptDoc[] {
    return JSON.parse(JSON.stringify(scripts));
  }

  private commit(scripts: BlockScriptDoc[]): void {
    this.feedbackMsg = '';
    this.cb.setScripts(scripts);
    this.render();
  }

  private getActiveScript(): BlockScriptDoc | null {
    const list = this.getScripts();
    if (list.length === 0) return null;
    if (this.activeScriptIdx >= list.length) this.activeScriptIdx = list.length - 1;
    if (this.activeScriptIdx < 0) this.activeScriptIdx = 0;
    return list[this.activeScriptIdx];
  }

  private addBlockToCurrent(op: string, targetList?: BlockNode[]): void {
    const spec = BLOCK_SPEC_MAP[op];
    if (!spec) return;
    if (spec.shape === 'reporter' || spec.shape === 'boolean') {
      if (!this.armedSocket) {
        this.notify('Click a socket first or drag this block into a slot.');
        return;
      }
      if (this.armedSocket.boolOnly && spec.shape !== 'boolean') {
        this.notify('This socket requires a boolean (diamond) condition block.');
        return;
      }
      if (!this.armedSocket.node.inputs) this.armedSocket.node.inputs = {};
      this.armedSocket.node.inputs[this.armedSocket.fieldName] = makeBlock(op);
      this.armedSocket = null;
      this.clearArmedVisual();
      this.commit(this.getScripts());
      return;
    }
    const scripts = this.getScripts();
    let sc = this.getActiveScript();
    if (!sc) {
      sc = { id: 'sc-' + Math.random().toString(36).slice(2, 7), name: 'Main Script', enabled: true, stacks: [] };
      scripts.push(sc);
      this.activeScriptIdx = scripts.length - 1;
    }

    const node = makeBlock(op);
    if (spec.shape === 'hat') {
      sc.stacks.push([node]);
      this.activeStackIdx = sc.stacks.length - 1;
    } else if (targetList) {
      targetList.push(node);
    } else {
      if (sc.stacks.length === 0) {
        sc.stacks.push([makeBlock('ev_game_start'), node]);
        this.activeStackIdx = 0;
      } else {
        const idx = Math.max(0, Math.min(this.activeStackIdx, sc.stacks.length - 1));
        sc.stacks[idx].push(node);
      }
    }
    this.commit(scripts);
  }

  public render(): void {
    this.armedSocketEl = null;
    this.host.innerHTML = '';
    const scripts = this.getScripts();
    const activeScript = this.getActiveScript();
    const brickTags = this.cb.getBrickTags();

    const shell = document.createElement('div');
    shell.className = 'rb-blocks-ide';
    if (this.compactMode) {
      shell.dataset.split = '1';
      const cols: string[] = [];
      if (this.showSplitScripts) cols.push('148px');
      if (this.showSplitPalette) cols.push('162px');
      cols.push('minmax(0, 1fr)');
      shell.style.gridTemplateColumns = cols.join(' ');
    }

    // --- 1. Left Sidebar: Scripts & Templates ---
    const scriptCol = document.createElement('div');
    scriptCol.className = 'rb-blocks-sidebar';

    const hdr = document.createElement('div');
    hdr.className = 'rb-blocks-col-title';
    hdr.textContent = 'Scripts';
    scriptCol.appendChild(hdr);

    const newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.className = 'rbx-btn-blue px-2 py-1 text-rb-sm font-bold';
    newBtn.textContent = '+ New Script';
    newBtn.onclick = () => {
      const next: BlockScriptDoc[] = [...scripts, {
        id: 'sc-' + Math.random().toString(36).slice(2, 7),
        name: `Script ${scripts.length + 1}`,
        enabled: true,
        runContext: 'server',
        stacks: [[makeBlock('ev_game_start')]],
      }];
      this.activeScriptIdx = next.length - 1;
      this.activeStackIdx = 0;
      this.commit(next);
    };
    scriptCol.appendChild(newBtn);

    const tplWrap = document.createElement('div');
    tplWrap.className = 'rb-blocks-tpl-wrap';
    const tplSel = document.createElement('select');
    tplSel.className = 'rb-input';
    tplSel.setAttribute('aria-label', 'Add script template');
    tplSel.style.fontSize = '11px';
    tplSel.style.width = '100%';
    tplSel.innerHTML = '<option value="">+ Add Template...</option>' +
      SCRIPT_TEMPLATES.map((t) => `<option value="${t.id}">${t.name}</option>`).join('');
    tplSel.onchange = () => {
      const found = SCRIPT_TEMPLATES.find((t) => t.id === tplSel.value);
      if (!found) return;
      const doc = found.build();
      const next = [...scripts, doc];
      this.activeScriptIdx = next.length - 1;
      this.activeStackIdx = 0;
      this.commit(next);
      this.cb.onTemplateApplied?.(found.id);
    };
    tplWrap.appendChild(tplSel);
    scriptCol.appendChild(tplWrap);

    const scList = document.createElement('div');
    scList.className = 'rb-blocks-script-list';
    if (scripts.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'text-rb-text-3';
      empty.style.fontSize = '11px';
      empty.style.padding = '6px';
      empty.textContent = 'No scripts yet. Click + New Script or pick a template.';
      scList.appendChild(empty);
    }
    scripts.forEach((sc, idx) => {
      const row = document.createElement('div');
      row.className = 'rb-blocks-script-item' + (idx === this.activeScriptIdx ? ' active' : '');
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      row.setAttribute('aria-pressed', String(idx === this.activeScriptIdx));
      const selectScript = () => {
        this.activeScriptIdx = idx;
        this.activeStackIdx = 0;
        this.armedSocket = null;
        this.render();
      };
      row.onclick = selectScript;
      row.onkeydown = (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === row) {
          e.preventDefault();
          selectScript();
        }
      };

      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = sc.enabled;
      chk.title = 'Enable / Disable Script';
      chk.setAttribute('aria-label', `Enable script ${sc.name}`);
      chk.onclick = (e) => e.stopPropagation();
      chk.onchange = () => { sc.enabled = chk.checked; this.commit(scripts); };

      const nm = document.createElement('span');
      nm.className = 'rb-blocks-script-name';
      nm.textContent = sc.name;

      const ctxBtn = document.createElement('button');
      ctxBtn.type = 'button';
      const isClient = sc.runContext === 'client';
      ctxBtn.textContent = isClient ? 'CLI' : 'SRV';
      ctxBtn.style.cssText = `font-size:11px;font-weight:800;padding:1px 5px;border-radius:3px;border:1px solid rgba(0,0,0,.25);cursor:pointer;background:${isClient ? '#dbeafe' : '#dcfce7'};color:${isClient ? '#1d4ed8' : '#15803d'};`;
      ctxBtn.title = isClient
        ? 'Client Script (LocalScript): runs on each player device for UI/FX. Click to switch to Server.'
        : 'Server Script (Protected): runs only on authoritative server & hidden from players. Click to switch to Client.';
      ctxBtn.setAttribute('aria-label', `Switch ${sc.name} context (currently ${isClient ? 'Client' : 'Server'})`);
      ctxBtn.onclick = (e) => {
        e.stopPropagation();
        sc.runContext = isClient ? 'server' : 'client';
        this.commit(scripts);
      };

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'rb-blocks-mini-x';
      del.textContent = '×';
      del.title = 'Delete Script';
      del.setAttribute('aria-label', `Delete script ${sc.name}`);
      del.onclick = async (e) => {
        e.stopPropagation();
        const ok = await rbConfirm(
          'Delete Script',
          `Delete script "${sc.name}" and its ${sc.stacks.length} block stack${sc.stacks.length === 1 ? '' : 's'}?`,
          'Delete',
          true
        );
        if (!ok) return;
        this.undoSnapshot = this.cloneScripts(scripts);
        const next = scripts.filter((_, i) => i !== idx);
        this.activeScriptIdx = Math.max(0, idx - 1);
        this.armedSocket = null;
        this.commit(next);
        this.cb.onToast?.(`Deleted script "${sc.name}".`);
      };

      row.append(chk, nm, ctxBtn, del);
      scList.appendChild(row);
    });
    scriptCol.appendChild(scList);

    // 8 Color-Coded Block Categories
    const catHdr = document.createElement('div');
    catHdr.className = 'rb-blocks-col-title';
    catHdr.style.marginTop = '8px';
    catHdr.textContent = 'Categories';
    scriptCol.appendChild(catHdr);

    const catList = document.createElement('div');
    catList.className = 'rb-blocks-cats';
    for (const cat of BLOCK_CATEGORIES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rb-blocks-cat-btn' + (this.activeCategory === cat.id ? ' active' : '');
      btn.setAttribute('aria-pressed', String(this.activeCategory === cat.id));
      btn.style.setProperty('--cat-col', cat.color);
      btn.innerHTML = `<span class="rb-blocks-cat-dot" style="background:${cat.color}"></span><span>${cat.label}</span>`;
      btn.onclick = () => { this.activeCategory = cat.id; this.searchQuery = ''; this.render(); };
      catList.appendChild(btn);
    }
    scriptCol.appendChild(catList);

    // --- 2. Block Palette ---
    const paletteCol = document.createElement('div');
    paletteCol.className = 'rb-blocks-palette';
    const activeCatMeta = BLOCK_CATEGORIES.find((c) => c.id === this.activeCategory) || BLOCK_CATEGORIES[0];

    const searchInput = document.createElement('input');
    searchInput.id = 'be-block-search';
    searchInput.type = 'search';
    searchInput.className = 'rb-input';
    searchInput.placeholder = 'Search blocks...';
    searchInput.setAttribute('aria-label', 'Search blocks');
    searchInput.value = this.searchQuery;
    searchInput.style.cssText = 'width:100%;font-size:11px;margin-bottom:6px;';
    paletteCol.appendChild(searchInput);

    const palHdr = document.createElement('div');
    palHdr.className = 'rb-blocks-col-title';
    paletteCol.appendChild(palHdr);

    const palHint = document.createElement('div');
    palHint.className = 'text-rb-text-3';
    palHint.style.fontSize = '10px';
    palHint.style.marginBottom = '4px';
    paletteCol.appendChild(palHint);

    const paletteList = document.createElement('div');
    paletteList.style.cssText = 'display:flex;flex-direction:column;gap:5px;';
    paletteCol.appendChild(paletteList);

    const renderPaletteItems = () => {
      paletteList.innerHTML = '';
      const q = this.searchQuery.trim().toLowerCase();
      const specs = q
        ? BLOCK_SPECS.filter((s) => s.label.toLowerCase().includes(q) || s.op.toLowerCase().includes(q))
        : BLOCK_SPECS.filter((s) => s.category === this.activeCategory);

      if (q) {
        palHdr.style.color = '';
        palHdr.textContent = `Matches (${specs.length})`;
        palHint.textContent = 'Searching all categories';
      } else {
        palHdr.style.color = activeCatMeta.color;
        palHdr.textContent = activeCatMeta.label;
        const hasExpr = this.activeCategory === 'sensing' || this.activeCategory === 'operators' || this.activeCategory === 'variables' || this.activeCategory === 'datastore';
        palHint.textContent = hasExpr
          ? 'Drag reporter/boolean pills onto any block socket (or click + in a socket)'
          : 'Click or drag blocks into workspace';
      }

      if (specs.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'text-rb-text-3';
        empty.style.fontSize = '11px';
        empty.textContent = 'No matching blocks.';
        paletteList.appendChild(empty);
        return;
      }

      for (const spec of specs) {
        const chip = document.createElement('div');
        chip.className = `rb-block-pill rb-shape-${spec.shape}`;
        chip.style.background = CATEGORY_COLOR[spec.category] || activeCatMeta.color;
        chip.draggable = true;
        chip.setAttribute('role', 'button');
        chip.tabIndex = 0;
        chip.textContent = spec.label;
        chip.title = (spec.shape === 'reporter' || spec.shape === 'boolean')
          ? 'Drag onto any block socket (or click a socket first to plug)'
          : 'Click to add or drag into a script stack';
        chip.ondragstart = (e) => {
          this.dragOp = spec.op;
          e.dataTransfer?.setData('text/plain', spec.op);
        };
        chip.onclick = () => this.addBlockToCurrent(spec.op);
        chip.onkeydown = (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            this.addBlockToCurrent(spec.op);
          }
        };
        paletteList.appendChild(chip);
      }
    };

    searchInput.oninput = () => {
      this.searchQuery = searchInput.value;
      renderPaletteItems();
    };
    renderPaletteItems();

    // --- 3. Center Script Workspace ---
    const wsCol = document.createElement('div');
    wsCol.className = 'rb-blocks-workspace';
    wsCol.style.minWidth = '0';

    if (this.compactMode) {
      const splitBar = document.createElement('div');
      splitBar.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap;';
      const mkToggle = (lbl: string, on: boolean, toggle: () => void) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = on ? 'rbx-btn-blue px-2 py-0.5 rounded text-[11px] font-bold' : 'rbx-btn-grey px-2 py-0.5 rounded text-[11px] font-bold';
        b.textContent = lbl;
        b.setAttribute('aria-pressed', String(on));
        b.onclick = toggle;
        return b;
      };
      splitBar.append(
        mkToggle(this.showSplitScripts ? 'Hide Scripts' : 'Scripts', this.showSplitScripts, () => {
          this.showSplitScripts = !this.showSplitScripts;
          this.render();
        }),
        mkToggle(this.showSplitPalette ? 'Hide Blocks' : 'Blocks', this.showSplitPalette, () => {
          this.showSplitPalette = !this.showSplitPalette;
          this.render();
        })
      );
      wsCol.appendChild(splitBar);
    }

    const fbBanner = document.createElement('div');
    fbBanner.id = 'be-feedback';
    fbBanner.setAttribute('role', 'status');
    fbBanner.setAttribute('aria-live', 'polite');
    fbBanner.className = this.feedbackMsg ? 'mb-2 px-2 py-1 rounded text-[11px] font-bold bg-[#fffbeb] border border-[#f59e0b] text-[#92400e]' : 'hidden mb-2 px-2 py-1 rounded text-[11px] font-bold bg-[#fffbeb] border border-[#f59e0b] text-[#92400e]';
    fbBanner.textContent = this.feedbackMsg;
    wsCol.appendChild(fbBanner);

    wsCol.onclick = (e) => {
      if (e.target === wsCol && this.armedSocket) {
        this.armedSocket = null;
        this.clearArmedVisual();
      }
    };
    wsCol.ondragover = (e) => { e.preventDefault(); wsCol.classList.add('drag-over'); };
    wsCol.ondragleave = () => wsCol.classList.remove('drag-over');
    wsCol.ondrop = (e) => {
      e.preventDefault();
      wsCol.classList.remove('drag-over');
      const op = e.dataTransfer?.getData('text/plain') || this.dragOp;
      this.dragOp = null;
      if (op) this.addBlockToCurrent(op);
    };

    if (!activeScript) {
      const emptyWs = document.createElement('div');
      emptyWs.className = 'rb-blocks-empty';
      emptyWs.innerHTML = '<strong>Roadblocks Visual Scripting</strong><p>Create a script or pick a 1-click template (Coin Collector, Button Opens Door, Rising Lava Survival) on the left to start snapping blocks together.</p>';
      wsCol.appendChild(emptyWs);
    } else {
      const wsTop = document.createElement('div');
      wsTop.className = 'rb-blocks-ws-header';
      const nameInput = document.createElement('input');
      nameInput.className = 'rb-input';
      nameInput.style.maxWidth = '220px';
      nameInput.value = activeScript.name;
      nameInput.setAttribute('aria-label', 'Script name');
      nameInput.onchange = () => { activeScript.name = nameInput.value.trim() || 'Script'; this.commit(scripts); };

      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.id = 'be-undo';
      undoBtn.className = 'rbx-btn-grey px-2 py-0.5 rounded text-[11px] font-bold';
      undoBtn.textContent = 'Undo';
      undoBtn.title = 'Undo last deletion';
      undoBtn.disabled = !this.undoSnapshot;
      undoBtn.onclick = () => {
        if (!this.undoSnapshot) return;
        const restored = this.cloneScripts(this.undoSnapshot);
        this.undoSnapshot = null;
        this.armedSocket = null;
        this.commit(restored);
        this.cb.onToast?.('Restored previous scripts.');
      };

      const tagHint = document.createElement('span');
      tagHint.className = 'text-rb-text-3';
      tagHint.style.fontSize = '11px';
      tagHint.textContent = brickTags.length > 0
        ? `Scene Brick Tags: ${brickTags.slice(0, 8).join(', ')}`
        : 'Tip: Select bricks in 3D View and assign a Brick Tag (e.g. "button", "door", "coin")';

      wsTop.append(nameInput, undoBtn, tagHint);
      wsCol.appendChild(wsTop);

      const stacksWrap = document.createElement('div');
      stacksWrap.className = 'rb-blocks-stacks';

      activeScript.stacks.forEach((stack: BlockNode[], sIdx: number) => {
        const stackCard = document.createElement('div');
        stackCard.className = 'rb-block-stack' + (sIdx === this.activeStackIdx ? ' selected-stack' : '');
        stackCard.setAttribute('role', 'button');
        stackCard.tabIndex = 0;
        stackCard.setAttribute('aria-label', `Block stack ${sIdx + 1}`);
        const selectStack = () => {
          this.activeStackIdx = sIdx;
          stacksWrap.querySelectorAll('.rb-block-stack').forEach((el, i) => {
            el.classList.toggle('selected-stack', i === sIdx);
          });
        };
        stackCard.onclick = selectStack;
        stackCard.onkeydown = (e) => {
          if ((e.key === 'Enter' || e.key === ' ') && e.target === stackCard) {
            e.preventDefault();
            selectStack();
          }
        };

        stackCard.ondragover = (e) => { e.preventDefault(); e.stopPropagation(); stackCard.classList.add('drag-over'); };
        stackCard.ondragleave = () => stackCard.classList.remove('drag-over');
        stackCard.ondrop = (e) => {
          e.preventDefault();
          e.stopPropagation();
          stackCard.classList.remove('drag-over');
          const op = e.dataTransfer?.getData('text/plain') || this.dragOp;
          this.dragOp = null;
          if (op) this.addBlockToCurrent(op, stack);
        };

        stack.forEach((node: BlockNode, nIdx: number) => {
          stackCard.appendChild(this.renderBlockNode(node, stack, nIdx, scripts, brickTags, sIdx, activeScript.stacks));
        });

        stacksWrap.appendChild(stackCard);
      });

      wsCol.appendChild(stacksWrap);
    }

    const logs = this.cb.getDebugLogs?.() || [];
    if (logs.length > 0) {
      const dbg = document.createElement('div');
      dbg.className = 'rb-blocks-debug';
      dbg.innerHTML = `<div class="rb-blocks-debug-title">Script Debug Console (${logs.length})</div>` +
        logs.slice(-6).map((l) => `<div class="rb-blocks-debug-line">${this.esc(l)}</div>`).join('');
      wsCol.appendChild(dbg);
    }

    if (this.compactMode) {
      if (!this.showSplitScripts) scriptCol.style.display = 'none';
      if (!this.showSplitPalette) paletteCol.style.display = 'none';
      paletteCol.style.minWidth = '0';
    }
    shell.append(scriptCol, paletteCol, wsCol);
    this.host.appendChild(shell);

    if (!document.getElementById('rb-brick-tags-datalist')) {
      const dl = document.createElement('datalist');
      dl.id = 'rb-brick-tags-datalist';
      document.body.appendChild(dl);
    }
    const dl = document.getElementById('rb-brick-tags-datalist')!;
    dl.innerHTML = brickTags.map((t) => `<option value="${this.esc(t)}"></option>`).join('');
  }

  private renderBlockNode(
    node: BlockNode,
    parentList: BlockNode[],
    idx: number,
    allScripts: BlockScriptDoc[],
    brickTags: string[],
    stackIdx?: number,
    allStacks?: BlockNode[][]
  ): HTMLElement {
    const spec: BlockSpec | undefined = BLOCK_SPEC_MAP[node.op];
    const cat = BLOCK_CATEGORIES.find((c) => c.id === (spec?.category || 'events'))!;

    const wrap = document.createElement('div');
    wrap.className = `rb-block-node rb-shape-${spec?.shape || 'stack'}`;
    wrap.style.setProperty('--blk-col', cat.color);

    const header = document.createElement('div');
    header.className = 'rb-block-header';
    header.style.background = cat.color;

    const lbl = document.createElement('span');
    lbl.className = 'rb-block-label';
    lbl.textContent = spec?.label || node.op;
    header.appendChild(lbl);

    if (spec) {
      for (const f of spec.fields) {
        header.appendChild(this.renderFieldOrSocket(node, f, allScripts, brickTags));
      }
    }

    const actions = document.createElement('span');
    actions.className = 'rb-block-actions';
    if (idx > 0 && spec?.shape !== 'hat') {
      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'rb-block-act';
      up.textContent = '↑';
      up.title = 'Move Up';
      up.setAttribute('aria-label', 'Move block up');
      up.onclick = (e) => {
        e.stopPropagation();
        if (idx > 0 && BLOCK_SPEC_MAP[parentList[idx - 1].op]?.shape !== 'hat') {
          [parentList[idx - 1], parentList[idx]] = [parentList[idx], parentList[idx - 1]];
          this.commit(allScripts);
        }
      };
      actions.appendChild(up);
    }
    if (idx < parentList.length - 1 && spec?.shape !== 'hat') {
      const dn = document.createElement('button');
      dn.type = 'button';
      dn.className = 'rb-block-act';
      dn.textContent = '↓';
      dn.title = 'Move Down';
      dn.setAttribute('aria-label', 'Move block down');
      dn.onclick = (e) => {
        e.stopPropagation();
        [parentList[idx + 1], parentList[idx]] = [parentList[idx], parentList[idx + 1]];
        this.commit(allScripts);
      };
      actions.appendChild(dn);
    }
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'rb-block-act';
    del.textContent = '×';
    const isHat = spec?.shape === 'hat' && !!allStacks && stackIdx !== undefined;
    del.title = isHat ? 'Delete Block Stack' : 'Remove Block';
    del.setAttribute('aria-label', isHat ? 'Delete block stack' : 'Remove block');
    del.onclick = async (e) => {
      e.stopPropagation();
      if (isHat && allStacks && stackIdx !== undefined) {
        const count = parentList.length;
        const ok = await rbConfirm(
          'Delete Block Stack',
          `Delete this entire event stack (${count} block${count === 1 ? '' : 's'})?`,
          'Delete',
          true
        );
        if (!ok) return;
        this.undoSnapshot = this.cloneScripts(allScripts);
        allStacks.splice(stackIdx, 1);
        this.commit(allScripts);
        this.cb.onToast?.('Deleted block stack.');
        return;
      }
      parentList.splice(idx, 1);
      this.commit(allScripts);
    };
    actions.appendChild(del);
    header.appendChild(actions);
    wrap.appendChild(header);

    if (spec && (spec.shape === 'c-block' || spec.shape === 'c-else')) {
      if (!node.body) node.body = [];
      const bodyWrap = document.createElement('div');
      bodyWrap.className = 'rb-block-body';
      bodyWrap.style.borderLeftColor = cat.color;

      bodyWrap.ondragover = (e) => { e.preventDefault(); e.stopPropagation(); bodyWrap.classList.add('drag-over'); };
      bodyWrap.ondragleave = () => bodyWrap.classList.remove('drag-over');
      bodyWrap.ondrop = (e) => {
        e.preventDefault();
        e.stopPropagation();
        bodyWrap.classList.remove('drag-over');
        const op = e.dataTransfer?.getData('text/plain') || this.dragOp;
        this.dragOp = null;
        if (op) this.addBlockToCurrent(op, node.body);
      };

      node.body.forEach((child, cIdx) => {
        bodyWrap.appendChild(this.renderBlockNode(child, node.body!, cIdx, allScripts, brickTags));
      });
      if (node.body.length === 0) {
        const dropHint = document.createElement('div');
        dropHint.className = 'rb-block-drop-hint';
        dropHint.textContent = 'Drop blocks here';
        bodyWrap.appendChild(dropHint);
      }
      wrap.appendChild(bodyWrap);

      if (spec.shape === 'c-else') {
        if (!node.elseBody) node.elseBody = [];
        const elseHdr = document.createElement('div');
        elseHdr.className = 'rb-block-else-hdr';
        elseHdr.style.background = cat.color;
        elseHdr.textContent = 'Else';
        wrap.appendChild(elseHdr);

        const elseWrap = document.createElement('div');
        elseWrap.className = 'rb-block-body';
        elseWrap.style.borderLeftColor = cat.color;
        elseWrap.ondragover = (e) => { e.preventDefault(); e.stopPropagation(); elseWrap.classList.add('drag-over'); };
        elseWrap.ondragleave = () => elseWrap.classList.remove('drag-over');
        elseWrap.ondrop = (e) => {
          e.preventDefault();
          e.stopPropagation();
          elseWrap.classList.remove('drag-over');
          const op = e.dataTransfer?.getData('text/plain') || this.dragOp;
          this.dragOp = null;
          if (op) this.addBlockToCurrent(op, node.elseBody);
        };
        node.elseBody.forEach((child, cIdx) => {
          elseWrap.appendChild(this.renderBlockNode(child, node.elseBody!, cIdx, allScripts, brickTags));
        });
        wrap.appendChild(elseWrap);
      }
    }

    return wrap;
  }

  private renderFieldOrSocket(
    node: BlockNode,
    f: BlockSpec['fields'][number],
    allScripts: BlockScriptDoc[],
    brickTags: string[]
  ): HTMLElement {
    if (!node.fields) node.fields = {};
    if (!node.inputs) node.inputs = {};
    const plugged = f.socket ? node.inputs[f.name] : null;
    if (f.socket && plugged) {
      const slot = document.createElement('span');
      slot.className = `rb-block-socket is-filled${f.kind === 'bool' ? ' rb-socket-bool' : ''}`;
      slot.ondragover = (e) => { e.preventDefault(); e.stopPropagation(); slot.classList.add('drag-over'); };
      slot.ondragleave = () => slot.classList.remove('drag-over');
      slot.ondrop = (e) => {
        e.preventDefault();
        e.stopPropagation();
        slot.classList.remove('drag-over');
        const op = e.dataTransfer?.getData('text/plain') || this.dragOp;
        this.dragOp = null;
        const droppedSpec = op ? BLOCK_SPEC_MAP[op] : undefined;
        if (!droppedSpec || (droppedSpec.shape !== 'reporter' && droppedSpec.shape !== 'boolean')) {
          this.notify('Only reporter or boolean expression blocks can be dropped into a socket.');
          return;
        }
        if (f.kind === 'bool' && droppedSpec.shape !== 'boolean') {
          this.notify('This socket requires a boolean (diamond) condition block.');
          return;
        }
        node.inputs![f.name] = makeBlock(op!);
        this.commit(allScripts);
      };
      slot.appendChild(
        this.renderReporterPill(
          plugged,
          () => {
            delete node.inputs![f.name];
            this.commit(allScripts);
          },
          allScripts,
          brickTags
        )
      );
      return slot;
    }

    const curVal = node.fields[f.name] ?? f.default;
    let ctrl: HTMLElement;
    if (f.kind === 'color') {
      const sel = document.createElement('select');
      sel.className = 'rb-block-input';
      sel.title = f.label || f.name;
      BRICK_PALETTE.forEach((p, ci) => {
        const opt = document.createElement('option');
        opt.value = String(ci);
        opt.textContent = p.name;
        if (Number(curVal) === ci) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.onchange = () => { node.fields[f.name] = Number(sel.value); this.commit(allScripts); };
      ctrl = sel;
    } else if (f.kind === 'select' && f.options) {
      const sel = document.createElement('select');
      sel.className = 'rb-block-input';
      sel.title = f.label || f.name;
      for (const optVal of f.options) {
        const opt = document.createElement('option');
        opt.value = optVal;
        opt.textContent = optVal;
        if (String(curVal) === optVal) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.onchange = () => { node.fields[f.name] = sel.value; this.commit(allScripts); };
      ctrl = sel;
    } else if (f.kind === 'bool') {
      const sel = document.createElement('select');
      sel.className = 'rb-block-input';
      for (const bVal of ['true', 'false']) {
        const opt = document.createElement('option');
        opt.value = bVal;
        opt.textContent = bVal === 'true' ? 'True' : 'False';
        if (String(curVal) === bVal) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.onchange = () => { node.fields[f.name] = sel.value === 'true'; this.commit(allScripts); };
      ctrl = sel;
    } else {
      const el = document.createElement('input');
      el.className = 'rb-block-input';
      el.type = f.kind === 'number' ? 'number' : 'text';
      el.title = f.label || f.name;
      el.placeholder = f.label || f.name;
      el.value = String(curVal ?? '');
      el.style.width = f.kind === 'number' ? '52px' : '88px';
      if (f.name === 'tag' && brickTags.length > 0) {
        el.setAttribute('list', 'rb-brick-tags-datalist');
      }
      el.onchange = () => {
        node.fields[f.name] = f.kind === 'number' ? Number(el.value) : el.value;
        this.commit(allScripts);
      };
      ctrl = el;
    }

    if (!f.socket) return ctrl;

    const sock = document.createElement('span');
    sock.className = `rb-block-socket${f.kind === 'bool' ? ' rb-socket-bool' : ''}`;
    if (this.armedSocket && this.armedSocket.node === node && this.armedSocket.fieldName === f.name) {
      this.applyArmedVisual(sock);
    }
    sock.onclick = (e) => {
      if (e.target === sock) {
        e.stopPropagation();
        if (this.armedSocket && this.armedSocket.node === node && this.armedSocket.fieldName === f.name) {
          this.armedSocket = null;
          this.clearArmedVisual();
        } else {
          this.armedSocket = { node, fieldName: f.name, boolOnly: f.kind === 'bool' };
          this.applyArmedVisual(sock);
        }
      }
    };
    sock.ondragover = (e) => { e.preventDefault(); e.stopPropagation(); sock.classList.add('drag-over'); };
    sock.ondragleave = () => sock.classList.remove('drag-over');
    sock.ondrop = (e) => {
      e.preventDefault();
      e.stopPropagation();
      sock.classList.remove('drag-over');
      const op = e.dataTransfer?.getData('text/plain') || this.dragOp;
      this.dragOp = null;
      const droppedSpec = op ? BLOCK_SPEC_MAP[op] : undefined;
      if (!droppedSpec || (droppedSpec.shape !== 'reporter' && droppedSpec.shape !== 'boolean')) {
        this.notify('Only reporter or boolean expression blocks can be dropped into a socket.');
        return;
      }
      if (f.kind === 'bool' && droppedSpec.shape !== 'boolean') {
        this.notify('This socket requires a boolean (diamond) condition block.');
        return;
      }
      this.armedSocket = null;
      this.clearArmedVisual();
      node.inputs![f.name] = makeBlock(op!);
      this.commit(allScripts);
    };

    const pick = document.createElement('select');
    pick.className = 'rb-socket-pick';
    pick.title = 'Plug Sensing / Operator / Variable block';
    pick.setAttribute('aria-label', `Plug expression block into ${f.label || f.name}`);
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '+';
    pick.appendChild(placeholder);
    for (const s of BLOCK_SPECS) {
      if (s.shape !== 'reporter' && s.shape !== 'boolean') continue;
      if (f.kind === 'bool' && s.shape !== 'boolean') continue;
      const opt = document.createElement('option');
      opt.value = s.op;
      opt.textContent = `[${s.category[0].toUpperCase()}] ${s.label}`;
      pick.appendChild(opt);
    }
    pick.onchange = () => {
      if (!pick.value) return;
      node.inputs![f.name] = makeBlock(pick.value);
      this.commit(allScripts);
    };

    sock.append(ctrl, pick);
    return sock;
  }

  private renderReporterPill(
    exprNode: BlockNode,
    onUnplug: () => void,
    allScripts: BlockScriptDoc[],
    brickTags: string[]
  ): HTMLElement {
    const spec = BLOCK_SPEC_MAP[exprNode.op];
    const cat = BLOCK_CATEGORIES.find((c) => c.id === (spec?.category || 'sensing'))!;
    const pill = document.createElement('span');
    pill.className = `rb-reporter-pill rb-shape-${spec?.shape || 'reporter'}`;
    pill.style.background = cat.color;

    const lbl = document.createElement('span');
    lbl.className = 'rb-reporter-lbl';
    lbl.textContent = spec?.label || exprNode.op;
    pill.appendChild(lbl);

    if (spec) {
      for (const f of spec.fields) {
        pill.appendChild(this.renderFieldOrSocket(exprNode, f, allScripts, brickTags));
      }
    }

    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'rb-block-act';
    x.textContent = '×';
    x.title = 'Unplug block';
    x.setAttribute('aria-label', `Unplug ${spec?.label || exprNode.op}`);
    x.onclick = (e) => {
      e.stopPropagation();
      onUnplug();
    };
    pill.appendChild(x);
    return pill;
  }

  private esc(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
  }
}
