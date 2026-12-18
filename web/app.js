/* ==========================================================================
   一键排版（oneKeyEditor）跨平台桌面版前端逻辑
   - 工具栏与编辑区操作（所见即所得 / HTML 源码 / 预览 三种模式）
   - “快速格式化”前端负责抽取图片与表格，核心排版由 Rust 后端命令完成
   ========================================================================== */

(() => {
  'use strict';

  const invoke =
    window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function'
      ? window.__TAURI__.core.invoke.bind(window.__TAURI__.core)
      : null;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const editor = $('#editor');
  const source = $('#source');
  const toolbar = $('#toolbar');
  const modalLayer = $('#modal-layer');
  const modalTitle = $('#modal-title');
  const modalBody = $('#modal-body');
  const modalFoot = $('#modal-foot');
  const colorPanel = $('#color-panel');
  const colorGrid = $('#color-grid');
  const colorCustomInput = $('#color-custom-input');

  const state = { mode: 'design' };
  let savedRange = null;
  let statsTimer = null;
  let activeModalClose = null;
  let colorTarget = 'foreColor';
  let jianfanDir = 's2t';
  let jianfanMaps = null;
  let typoRegex = null;

  /* ------------------------------ 基础工具 ------------------------------ */

  function escapeHtml(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function escapeAttr(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  /** 清洗从剪贴板或外部文件导入的 HTML：去掉脚本、样式表、事件属性等可能破坏界面的内容。 */
  function sanitizeHtml(html) {
    try {
      const doc = new DOMParser().parseFromString(String(html), 'text/html');
      doc
        .querySelectorAll('script, style, meta, link, title, base, iframe, object, embed')
        .forEach((el) => el.remove());
      doc.querySelectorAll('*').forEach((el) => {
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase();
          if (name.startsWith('on')) {
            el.removeAttribute(attr.name);
          } else if (
            (name === 'href' || name === 'src' || name === 'xlink:href') &&
            /^\s*(javascript|vbscript|data:text\/html)/i.test(attr.value)
          ) {
            el.removeAttribute(attr.name);
          }
        }
      });
      return doc.body.innerHTML;
    } catch (err) {
      return html;
    }
  }

  function toast(message, kind = 'info', duration = 2600) {
    const el = document.createElement('div');
    el.className = 'toast' + (kind && kind !== 'info' ? ' ' + kind : '');
    el.textContent = message;
    $('#toasts').appendChild(el);
    window.setTimeout(() => {
      el.classList.add('leaving');
      window.setTimeout(() => el.remove(), 300);
    }, duration);
  }

  /* ------------------------------ 示例文章 ------------------------------ */

  const SAMPLE_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120">' +
    '<rect width="100%" height="100%" rx="10" fill="#eef4ff"/>' +
    '<rect x="24" y="24" width="192" height="14" rx="4" fill="#2563eb"/>' +
    '<rect x="24" y="52" width="150" height="9" rx="3" fill="#93b4f5"/>' +
    '<rect x="24" y="70" width="176" height="9" rx="3" fill="#93b4f5"/>' +
    '<rect x="24" y="88" width="118" height="9" rx="3" fill="#93b4f5"/>' +
    '</svg>';
  const SAMPLE_IMAGE = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(SAMPLE_SVG);

  const SAMPLE_HTML = `
<h1 style="color:#d32f2f;"><em><strong>一键排版到底有什么用呢？</strong></em></h1>
<p>如果您经常需要整理文章，将杂乱不堪的文章（<span style="color:#d32f2f;">加色</span>、<strong>加粗</strong>、<a href="https://example.com">带链接</a>、<span style="color:#d32f2f;"><strong>带样式</strong></span>、<span style="font-size:22px;">有表格</span>、<strong><em>含广告代码</em></strong>）整理成符合自己要求的文章（按通用规范：由 <span style="color:#1565c0;font-size:18px;">P</span> 标签排版的文章）时，用本软件您可实现一键处理，快速而高效。</p>
<p>您可以选择是否<strong>让图片添加边框</strong>，是否在<strong>段前添加两个全角空格</strong>，是否<strong>保留表格</strong>，以满足您不同的需求。</p>
<p><span style="color:#555;font-family:KaiTi,楷体,serif;font-size:17px;">默认处理结果：图片居中、图片加 1 像素黑色边框、保留表格（表格及其表格内的内容原封不动地保留）。</span></p>
<p><img src="${SAMPLE_IMAGE}" width="240" height="120" alt="示例图片"></p>
<p style="color:#d32f2f;"><strong>注意：如一次排版不完全，可再次点击“快速格式化”按钮。</strong></p>
<table width="500" border="1" cellspacing="0" cellpadding="8" align="center">
  <tbody>
    <tr>
      <td>
        <p><font color="#CC0000" size="2">这里是表格，默认处理结果会保留表格及表格中的样式以及<a href="#">链接</a>的哦</font></p>
        <p><font size="2">然后，您可以取消“保留表格”的复选框，再点击<font color="#0000FF"><strong>快速格式化</strong></font>按钮，看看有什么样的结果</font></p>
        <p>点击<font size="7">“<font size="5"><u><strong>快速格式化</strong></u></font>”</font>按钮试试</p>
      </td>
    </tr>
  </tbody>
</table>`.trim();

  /* ------------------------------ 选区管理 ------------------------------ */

  function saveSelection() {
    if (state.mode !== 'design') return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (editor.contains(range.commonAncestorContainer)) {
      savedRange = range.cloneRange();
    }
  }

  function restoreSelection() {
    if (state.mode !== 'design') return;
    try {
      editor.focus({ preventScroll: true });
    } catch (err) {
      editor.focus();
    }
    const sel = window.getSelection();
    if (!sel) return;
    if (savedRange) {
      try {
        if (editor.contains(savedRange.commonAncestorContainer)) {
          sel.removeAllRanges();
          sel.addRange(savedRange);
        }
      } catch (err) {
        /* 选区已失效时忽略 */
      }
    }
  }

  function ensureEditingDefaults() {
    if (state.mode !== 'design') return;
    try {
      document.execCommand('styleWithCSS', false, true);
      document.execCommand('defaultParagraphSeparator', false, 'p');
    } catch (err) {
      /* 某些 WebView 不支持这两个命令，忽略即可 */
    }
  }

  function exec(cmd, value = null) {
    if (state.mode !== 'design') {
      toast('必须是在设计模式下操作！', 'warn');
      return false;
    }
    restoreSelection();
    ensureEditingDefaults();
    let ok = false;
    try {
      ok = document.execCommand(cmd, false, value);
    } catch (err) {
      console.warn('execCommand 失败：', cmd, err);
    }
    saveSelection();
    updateStats();
    refreshToolbarState();
    return ok;
  }

  function insertHtmlAtCursor(html) {
    if (state.mode !== 'design') {
      toast('必须是在设计模式下操作！', 'warn');
      return;
    }
    restoreSelection();
    ensureEditingDefaults();
    let ok = false;
    try {
      ok = document.execCommand('insertHTML', false, html);
    } catch (err) {
      ok = false;
    }
    if (!ok) {
      editor.insertAdjacentHTML('beforeend', html);
    }
    saveSelection();
    updateStats();
  }

  function wrapSelection(tagName) {
    if (state.mode !== 'design') {
      toast('必须是在设计模式下操作！', 'warn');
      return;
    }
    restoreSelection();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (range.collapsed || !editor.contains(range.commonAncestorContainer)) {
      toast('请先选中需要设置格式的文字', 'warn');
      return;
    }
    try {
      const fragment = range.extractContents();
      const wrapper = document.createElement(tagName);
      wrapper.appendChild(fragment);
      range.insertNode(wrapper);
      const newRange = document.createRange();
      newRange.selectNodeContents(wrapper);
      sel.removeAllRanges();
      sel.addRange(newRange);
      saveSelection();
      updateStats();
    } catch (err) {
      console.warn('包裹选区失败：', err);
      toast('无法对该选区应用此格式', 'warn');
    }
  }

  const STATEFUL_COMMANDS = new Set([
    'bold',
    'italic',
    'underline',
    'justifyLeft',
    'justifyCenter',
    'justifyRight',
    'justifyFull',
    'insertOrderedList',
    'insertUnorderedList',
  ]);

  function refreshToolbarState() {
    if (state.mode !== 'design') return;
    const sel = window.getSelection();
    const inEditor = !!(sel && sel.anchorNode && editor.contains(sel.anchorNode));
    $$('#toolbar button[data-cmd]').forEach((btn) => {
      const cmd = btn.dataset.cmd;
      if (!STATEFUL_COMMANDS.has(cmd)) return;
      let active = false;
      if (inEditor) {
        try {
          active = document.queryCommandState(cmd);
        } catch (err) {
          active = false;
        }
      }
      btn.classList.toggle('active', !!active);
    });
  }

  /* ------------------------------ 模式切换 ------------------------------ */

  const MODE_LABELS = {
    design: '设计模式（所见即所得）',
    html: 'HTML 源码模式',
    preview: '预览模式（只读）',
  };

  function getCurrentHtml() {
    if (state.mode === 'html') return source.value;
    return editor.innerHTML;
  }

  function setMode(nextMode) {
    if (!MODE_LABELS[nextMode] || nextMode === state.mode) return;
    closeColorPanel();

    if (nextMode === 'html') {
      source.value = editor.innerHTML;
      editor.hidden = true;
      source.hidden = false;
    } else if (nextMode === 'design') {
      if (state.mode === 'html') editor.innerHTML = source.value;
      source.hidden = true;
      editor.hidden = false;
      editor.contentEditable = 'true';
      editor.classList.remove('preview');
    } else {
      // preview
      if (state.mode === 'html') editor.innerHTML = source.value;
      source.hidden = true;
      editor.hidden = false;
      editor.contentEditable = 'false';
      editor.classList.add('preview');
    }

    state.mode = nextMode;
    savedRange = null;
    updateModeUI();
    updateStats();

    if (nextMode === 'html') {
      source.focus();
      source.setSelectionRange(0, 0);
      source.scrollTop = 0;
    } else if (nextMode === 'design') {
      editor.focus({ preventScroll: true });
    }
  }

  function updateModeUI() {
    $$('.mode-btn').forEach((btn) => {
      const active = btn.dataset.mode === state.mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    const editable = state.mode === 'design';
    $$('#toolbar button, #toolbar select').forEach((el) => {
      el.disabled = !editable;
    });
    // 简繁转换在 HTML 源码模式下也可用
    if (state.mode === 'html') $('#btn-jianfan').disabled = false;

    $('#btn-quick-format').disabled = !editable;
    $('#btn-paste-in').disabled = !editable;
    $('#btn-copy-out').disabled = !editable;

    const statusMode = $('#status-mode');
    statusMode.textContent = MODE_LABELS[state.mode] || '';
  }

  /* ------------------------------ 字数统计 ------------------------------ */

  function computeStats() {
    let text = '';
    let paragraphs = 0;
    if (state.mode === 'html') {
      const holder = document.createElement('div');
      holder.innerHTML = source.value;
      text = holder.textContent || '';
      paragraphs = holder.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li').length;
    } else {
      text = editor.innerText || '';
      paragraphs = editor.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li').length;
    }
    const chars = text.replace(/\s+/g, '').length;
    return { chars, paragraphs };
  }

  function updateStats() {
    const { chars, paragraphs } = computeStats();
    $('#status-stats').textContent = `字数 ${chars} · 段落 ${paragraphs}`;
  }

  function scheduleStats() {
    window.clearTimeout(statsTimer);
    statsTimer = window.setTimeout(updateStats, 150);
  }

  /* ------------------------------ 模态框通用 ----------------------------- */

  function openModal({ title, body, buttons }) {
    if (activeModalClose) activeModalClose();

    modalTitle.textContent = title;
    modalBody.innerHTML = '';
    modalBody.appendChild(body);
    modalFoot.innerHTML = '';

    const close = () => {
      activeModalClose = null;
      modalLayer.hidden = true;
      modalBody.innerHTML = '';
      modalFoot.innerHTML = '';
      document.removeEventListener('keydown', onKeyDown, true);
      if (state.mode === 'design') {
        restoreSelection();
      }
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      const target = e.target;
      if (e.key === 'Enter' && target && target.tagName === 'INPUT' && target.type !== 'file') {
        const primaryBtn = modalFoot.querySelector('.btn-primary');
        if (primaryBtn) {
          e.preventDefault();
          primaryBtn.click();
        }
      }
    };

    (buttons || []).forEach((def) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn' + (def.primary ? ' btn-primary' : '') + (def.danger ? ' btn-danger' : '');
      btn.textContent = def.label;
      btn.addEventListener('click', () => {
        if (def.onClick) {
          const keepOpen = def.onClick();
          if (keepOpen === false) return;
        }
        close();
      });
      modalFoot.appendChild(btn);
    });

    document.addEventListener('keydown', onKeyDown, true);
    activeModalClose = close;
    modalLayer.hidden = false;

    const focusTarget =
      modalBody.querySelector('input:not([type="hidden"]):not([type="file"]), select, textarea') ||
      modalFoot.querySelector('.btn-primary') ||
      modalFoot.querySelector('button');
    if (focusTarget) {
      window.setTimeout(() => {
        if (activeModalClose === close) focusTarget.focus();
      }, 0);
    }
    return close;
  }

  function confirmDialog(title, message, onConfirm, confirmLabel = '确定') {
    const body = document.createElement('div');
    const p = document.createElement('p');
    p.style.margin = '4px 0 2px';
    p.textContent = message;
    body.appendChild(p);
    openModal({
      title,
      body,
      buttons: [
        { label: '取消' },
        {
          label: confirmLabel,
          primary: true,
          onClick: () => {
            onConfirm();
            return true;
          },
        },
      ],
    });
  }

  /* ------------------------------ 插入对话框 ----------------------------- */

  function openLinkDialog() {
    const liveSel = window.getSelection();
    const currentRange = liveSel && liveSel.rangeCount ? liveSel.getRangeAt(0) : null;
    const range =
      currentRange && editor.contains(currentRange.commonAncestorContainer) ? currentRange : savedRange;
    const hasSelection = !!(range && !range.collapsed && editor.contains(range.commonAncestorContainer));

    const body = document.createElement('div');
    body.className = 'form-grid';
    body.innerHTML = `
      <div class="form-field full">
        <label for="link-url">链接地址</label>
        <input id="link-url" type="text" placeholder="https://example.com" value="https://">
      </div>
      <div class="form-hint">${
        hasSelection ? '将为当前选中的文字添加超链接。' : '当前没有选中文字，将直接插入一个可点击的链接。'
      }</div>
      <div class="modal-error" id="link-error"></div>
    `;

    openModal({
      title: '创建超链接',
      body,
      buttons: [
        { label: '取消' },
        {
          label: '确定',
          primary: true,
          onClick: () => {
            const input = body.querySelector('#link-url');
            const error = body.querySelector('#link-error');
            const url = input.value.trim();
            if (!url || url === 'https://') {
              error.textContent = '请输入链接地址';
              input.focus();
              return false;
            }
            if (hasSelection) {
              restoreSelection();
              ensureEditingDefaults();
              let ok = false;
              try {
                ok = document.execCommand('createLink', false, url);
              } catch (err) {
                ok = false;
              }
              if (!ok) {
                toast('创建链接失败', 'error');
              }
              saveSelection();
              updateStats();
            } else {
              insertHtmlAtCursor(`<a href="${escapeAttr(url)}">${escapeHtml(url)}</a>`);
            }
            return true;
          },
        },
      ],
    });

    window.setTimeout(() => {
      const input = body.querySelector('#link-url');
      if (input) {
        input.focus();
        input.select();
      }
    }, 20);
  }

  function openImageDialog() {
    saveSelection();
    const body = document.createElement('div');
    body.className = 'form-grid';
    body.innerHTML = `
      <div class="form-field full">
        <label for="img-url">图片地址</label>
        <input id="img-url" type="text" placeholder="https://example.com/pic.jpg，或点击下方选择本地图片">
      </div>
      <div class="form-field full">
        <label for="img-file">或选择本地图片</label>
        <input id="img-file" type="file" accept="image/*">
      </div>
      <div class="form-field full">
        <label for="img-alt">图片说明（alt）</label>
        <input id="img-alt" type="text" placeholder="可留空">
      </div>
      <div class="img-preview" id="img-preview" hidden><img alt="图片预览"></div>
      <div class="modal-error" id="img-error"></div>
    `;

    const urlInput = body.querySelector('#img-url');
    const fileInput = body.querySelector('#img-file');
    const preview = body.querySelector('#img-preview');
    const previewImg = preview.querySelector('img');
    const error = body.querySelector('#img-error');
    let pickedImage = '';

    const updatePreview = (src) => {
      if (!src) {
        preview.hidden = true;
        previewImg.removeAttribute('src');
        return;
      }
      previewImg.src = src;
      preview.hidden = false;
    };

    urlInput.addEventListener('input', () => {
      pickedImage = '';
      updatePreview(urlInput.value.trim());
    });

    fileInput.addEventListener('change', () => {
      error.textContent = '';
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      if (!file.type || !file.type.startsWith('image/')) {
        error.textContent = '请选择图片文件';
        fileInput.value = '';
        return;
      }
      if (file.size > 8 * 1024 * 1024) {
        error.textContent = '图片过大，建议选择不超过 8 MB 的图片';
        fileInput.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        pickedImage = String(reader.result || '');
        urlInput.value = '';
        updatePreview(pickedImage);
      };
      reader.onerror = () => {
        error.textContent = '读取图片失败';
      };
      reader.readAsDataURL(file);
    });

    openModal({
      title: '插入图片',
      body,
      buttons: [
        { label: '取消' },
        {
          label: '插入',
          primary: true,
          onClick: () => {
            const src = pickedImage || urlInput.value.trim();
            if (!src) {
              error.textContent = '请输入图片地址或选择本地图片';
              urlInput.focus();
              return false;
            }
            const alt = body.querySelector('#img-alt').value.trim();
            insertHtmlAtCursor(`<img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}">`);
            return true;
          },
        },
      ],
    });
  }

  function openTableDialog() {
    saveSelection();
    const form = document.createElement('form');
    form.className = 'form-grid';
    form.noValidate = true;
    form.innerHTML = `
      <div class="form-field">
        <label for="tbl-rows">行数</label>
        <input id="tbl-rows" type="number" min="1" max="50" value="2">
      </div>
      <div class="form-field">
        <label for="tbl-cols">列数</label>
        <input id="tbl-cols" type="number" min="1" max="50" value="2">
      </div>
      <div class="form-field">
        <label for="tbl-width">宽度</label>
        <div class="input-unit">
          <input id="tbl-width" type="number" min="1" max="2000" value="100">
          <select id="tbl-unit"><option value="%">%</option><option value="px">px</option></select>
        </div>
      </div>
      <div class="form-field">
        <label for="tbl-border">边框</label>
        <input id="tbl-border" type="number" min="0" max="100" value="1">
      </div>
      <div class="form-field">
        <label for="tbl-padding">单元格边距</label>
        <input id="tbl-padding" type="number" min="0" max="100" value="0">
      </div>
      <div class="form-field">
        <label for="tbl-spacing">单元格间距</label>
        <input id="tbl-spacing" type="number" min="0" max="100" value="0">
      </div>
      <div class="modal-error" id="tbl-error"></div>
    `;

    const error = form.querySelector('#tbl-error');
    const readInt = (id, label, min, max) => {
      const el = form.querySelector('#' + id);
      const raw = el.value.trim();
      if (!/^\d+$/.test(raw)) {
        error.textContent = label + '必须由数字组成！';
        el.focus();
        el.select();
        return null;
      }
      const n = Number(raw);
      if (n < min) {
        error.textContent = `${label}必须大于或等于 ${min}`;
        el.focus();
        el.select();
        return null;
      }
      if (n > max) {
        error.textContent = `${label}必须小于或等于 ${max}`;
        el.focus();
        el.select();
        return null;
      }
      return n;
    };

    openModal({
      title: '插入表格',
      body: form,
      buttons: [
        { label: '取消' },
        {
          label: '插入',
          primary: true,
          onClick: () => {
            error.textContent = '';
            const rows = readInt('tbl-rows', '表格行数', 1, 50);
            if (rows === null) return false;
            const cols = readInt('tbl-cols', '表格列数', 1, 50);
            if (cols === null) return false;
            const width = readInt('tbl-width', '表格宽度', 1, 2000);
            if (width === null) return false;
            const border = readInt('tbl-border', '表格边框', 0, 100);
            if (border === null) return false;
            const padding = readInt('tbl-padding', '单元格边距', 0, 100);
            if (padding === null) return false;
            const spacing = readInt('tbl-spacing', '单元格间距', 0, 100);
            if (spacing === null) return false;
            const unit = form.querySelector('#tbl-unit').value;

            let html = `<table width="${width}${unit}" cellspacing="${spacing}" cellpadding="${padding}" border="${border}">`;
            for (let r = 0; r < rows; r++) {
              html += '<tr>';
              for (let c = 0; c < cols; c++) html += '<td>&nbsp;</td>';
              html += '</tr>';
            }
            html += '</table><p><br></p>';
            insertHtmlAtCursor(html);
            return true;
          },
        },
      ],
    });
  }

  /* ------------------------------ 颜色面板 ------------------------------ */

  const PALETTE_COLORS = [
    '#000000', '#404040', '#7f7f7f', '#bfbfbf', '#ffffff',
    '#c00000', '#e03131', '#ff6b00', '#f59e0b', '#ffd43b',
    '#2f9e44', '#0ca678', '#0ea5e9', '#1d4ed8', '#6d28d9',
    '#a61e4d', '#fb7185', '#c2255c', '#8b4513', '#d2b48c',
  ];

  function buildPalette() {
    PALETTE_COLORS.forEach((color) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'color-swatch';
      btn.style.background = color;
      btn.title = color;
      btn.dataset.color = color;
      colorGrid.appendChild(btn);
    });
  }

  function openColorPanel(anchor, target) {
    colorTarget = target;
    $('#color-panel-title').textContent = target === 'foreColor' ? '文字颜色' : '背景颜色';
    colorCustomInput.value = target === 'foreColor' ? '#d92626' : '#fff3a3';
    colorPanel.hidden = false;
    const rect = anchor.getBoundingClientRect();
    const panelWidth = colorPanel.offsetWidth || 208;
    const panelHeight = colorPanel.offsetHeight || 190;
    let left = rect.left;
    if (left + panelWidth > window.innerWidth - 8) left = window.innerWidth - panelWidth - 8;
    let top = rect.bottom + 6;
    if (top + panelHeight > window.innerHeight - 8) top = rect.top - panelHeight - 6;
    colorPanel.style.left = Math.max(8, left) + 'px';
    colorPanel.style.top = Math.max(8, top) + 'px';
  }

  function closeColorPanel() {
    colorPanel.hidden = true;
  }

  function applyColor(color) {
    closeColorPanel();
    if (state.mode !== 'design') {
      toast('必须是在设计模式下操作！', 'warn');
      return;
    }
    restoreSelection();
    ensureEditingDefaults();
    let ok = false;
    try {
      if (colorTarget === 'foreColor') {
        ok = document.execCommand('foreColor', false, color);
      } else {
        ok = document.execCommand('hiliteColor', false, color);
        if (!ok) ok = document.execCommand('backColor', false, color);
      }
    } catch (err) {
      console.warn('设置颜色失败：', err);
      ok = false;
    }
    if (!ok) {
      toast('设置颜色失败，请先选中文字或把光标定位到编辑区', 'warn');
    }
    saveSelection();
    updateStats();
    if (colorTarget === 'foreColor') {
      $('#fore-color-bar').style.background = color;
    } else {
      $('#hilite-color-bar').style.background = color;
    }
  }

  /* ------------------------------ 快速格式化 ----------------------------- */

  function plainTextToHtml(text) {
    return text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => `<p>${escapeHtml(line)}</p>`)
      .join('\n');
  }

  async function runQuickFormat() {
    if (state.mode !== 'design') {
      toast('必须是在设计模式下操作！', 'warn');
      return;
    }
    if (!invoke) {
      toast('未检测到 Tauri 后端，无法调用 Rust 排版引擎', 'error', 3600);
      return;
    }

    const hasAnything =
      (editor.innerText || '').trim().length > 0 || !!editor.querySelector('img,table,hr');
    if (!hasAnything) {
      toast('编辑区没有可排版的内容，请先粘贴或输入文章', 'warn');
      return;
    }

    const keepTables = $('#opt-keep-tables').checked;
    const imageBorder = $('#opt-image-border').checked;
    const paragraphIndent = $('#opt-paragraph-indent').checked;

    // 在一个离屏克隆体上抽出表格与图片，不破坏当前编辑区。
    // 注意：不能使用 visibility:hidden 或 display:none，否则 innerText 在 Chromium/WebView2 中会返回空串。
    const scratch = document.createElement('div');
    scratch.style.cssText =
      'position:fixed;left:-100000px;top:0;width:800px;pointer-events:none;';
    scratch.setAttribute('aria-hidden', 'true');
    scratch.innerHTML = editor.innerHTML;
    document.body.appendChild(scratch);

    try {
      const tables = [];
      if (keepTables) {
        const tableEls = Array.from(scratch.querySelectorAll('table'));
        for (const table of tableEls) {
          if (!scratch.contains(table)) continue; // 嵌套在外层表格里的子表格，随外层一起保留
          const index = tables.length;
          tables.push(table.outerHTML);
          const placeholder = document.createElement('span');
          placeholder.style.display = 'block';
          placeholder.textContent = `#FormatTableID_${index}#`;
          table.replaceWith(placeholder);
        }
      }

      const liveImages = Array.from(editor.querySelectorAll('img')).filter(
        (img) => !(keepTables && img.closest('table'))
      );
      const scratchImages = Array.from(scratch.querySelectorAll('img'));

      const images = scratchImages.map((img, index) => {
        const live = liveImages[index];
        const attr = (name) => (img.getAttribute(name) || '').trim();
        let width = attr('width');
        let height = attr('height');
        if (!width && live && live.naturalWidth > 0) width = String(live.naturalWidth);
        if (!height && live && live.naturalHeight > 0) height = String(live.naturalHeight);
        if (!width && live && live.width > 0) width = String(Math.round(live.width));
        if (!height && live && live.height > 0) height = String(Math.round(live.height));
        return {
          src: img.getAttribute('src') || '',
          alt: img.getAttribute('alt') || '',
          width,
          height,
        };
      });

      scratchImages.forEach((img, index) => {
        const placeholder = document.createElement('span');
        placeholder.style.display = 'block';
        placeholder.textContent = `#FormatImgID_${index}#`;
        img.replaceWith(placeholder);
      });

      const text = scratch.innerText || '';

      const result = await invoke('format_article', {
        request: {
          text,
          images,
          tables,
          options: {
            keepTables,
            imageBorder,
            paragraphIndent,
          },
        },
      });

      if (!result || typeof result.html !== 'string') {
        throw new Error('排版引擎返回了无效结果');
      }

      editor.innerHTML = result.html;
      savedRange = null;
      updateStats();

      if (!result.html) {
        toast('编辑区没有可排版的内容', 'warn');
      } else {
        const parts = [`${result.paragraphs} 个段落`];
        if (result.images) parts.push(`${result.images} 张图片`);
        if (result.tables) parts.push(`${result.tables} 个表格`);
        toast(`排版完成：${parts.join(' · ')}`, 'success', 3000);
      }
    } catch (err) {
      console.error('快速格式化失败：', err);
      toast(`排版失败：${err && err.message ? err.message : err}`, 'error', 4200);
    } finally {
      scratch.remove();
    }
  }

  /* ------------------------------ 剪贴板操作 ----------------------------- */

  async function readClipboard() {
    if (!invoke) return null;
    try {
      return await invoke('read_clipboard');
    } catch (err) {
      console.warn('读取剪贴板失败：', err);
      return null;
    }
  }

  async function pasteIn() {
    if (state.mode !== 'design') {
      toast('必须是在设计模式下操作！', 'warn');
      return;
    }
    const clip = await readClipboard();
    if (!clip) {
      editor.focus({ preventScroll: true });
      toast('剪贴板中没有文本或 HTML 内容，也可以直接按 Ctrl+V 粘贴', 'warn', 3600);
      return;
    }
    editor.innerHTML =
      clip.html != null ? sanitizeHtml(clip.html) : plainTextToHtml(clip.text || '');
    savedRange = null;
    updateStats();
    editor.focus({ preventScroll: true });
    toast('已从剪贴板粘贴文章', 'success');
  }

  async function pasteAtCursor() {
    if (state.mode !== 'design') {
      toast('必须是在设计模式下操作！', 'warn');
      return;
    }
    const clip = await readClipboard();
    if (!clip) {
      toast('剪贴板中没有文本或 HTML 内容，也可以使用 Ctrl+V 粘贴', 'warn', 3200);
      return;
    }
    const html = clip.html != null ? sanitizeHtml(clip.html) : plainTextToHtml(clip.text || '');
    insertHtmlAtCursor(html);
    toast('已粘贴', 'success', 1800);
  }

  async function copyOut() {
    if (state.mode !== 'design') {
      toast('必须是在设计模式下操作！', 'warn');
      return;
    }
    const hasAnything =
      (editor.innerText || '').trim().length > 0 || !!editor.querySelector('img,table,hr');
    if (!hasAnything) {
      toast('编辑区没有可复制的内容', 'warn');
      return;
    }

    const html = editor.innerHTML;
    const text = editor.innerText || '';
    let ok = false;

    // 首选 Rust 原生剪贴板：同时写入 HTML 富文本与纯文本，且不会触发 WebView 权限弹窗
    if (invoke) {
      try {
        await invoke('write_clipboard', { html, text });
        ok = true;
      } catch (err) {
        console.warn('写入系统剪贴板失败：', err);
      }
    }

    if (!ok) {
      // 退化方案：全选编辑区并执行浏览器原生复制，保留富文本格式
      try {
        const sel = window.getSelection();
        const previous = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
        editor.focus({ preventScroll: true });
        const range = document.createRange();
        range.selectNodeContents(editor);
        sel.removeAllRanges();
        sel.addRange(range);
        ok = document.execCommand('copy');
        sel.removeAllRanges();
        if (previous && editor.contains(previous.commonAncestorContainer)) sel.addRange(previous);
      } catch (err) {
        console.warn('原生复制失败：', err);
      }
    }

    if (ok) {
      toast('已经拷贝至剪贴板！', 'success');
    } else {
      toast('复制失败，请尝试在编辑区按 Ctrl+A 后按 Ctrl+C', 'error', 3200);
    }
  }

  /* ------------------------------ 文字检错 ------------------------------ */

  function getTypoRegex() {
    if (typoRegex) return typoRegex;
    const words = (window.ONEKEY_TYPOS || [])
      .filter((w) => typeof w === 'string' && w.length > 0)
      .slice()
      .sort((a, b) => b.length - a.length);
    if (!words.length) return null;
    const pattern = words
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|');
    typoRegex = new RegExp(pattern, 'g');
    return typoRegex;
  }

  function checkTypos() {
    if (state.mode !== 'design') {
      toast('必须是在设计模式下操作！', 'warn');
      return;
    }
    const re = getTypoRegex();
    if (!re) {
      toast('未加载错别字词表', 'warn');
      return;
    }

    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('.typo-mark')) return NodeFilter.FILTER_REJECT;
        if (parent.closest('script, style')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const textNodes = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode);

    let count = 0;
    for (const node of textNodes) {
      const content = node.nodeValue;
      re.lastIndex = 0;
      if (!re.test(content)) continue;
      re.lastIndex = 0;

      const fragment = document.createDocumentFragment();
      let last = 0;
      let match;
      while ((match = re.exec(content)) !== null) {
        if (match.index > last) {
          fragment.appendChild(document.createTextNode(content.slice(last, match.index)));
        }
        const mark = document.createElement('span');
        mark.className = 'typo-mark';
        mark.style.color = '#d92626';
        mark.title = '疑似错别字或易混词，请核对';
        mark.textContent = match[0];
        fragment.appendChild(mark);
        last = match.index + match[0].length;
        count++;
        if (match[0].length === 0) re.lastIndex++;
      }
      if (last < content.length) {
        fragment.appendChild(document.createTextNode(content.slice(last)));
      }
      if (node.parentNode) node.parentNode.replaceChild(fragment, node);
    }

    savedRange = null;
    updateStats();
    if (count === 0) {
      toast('没有发现可疑别字！', 'success');
    } else {
      toast(`已将 ${count} 处可疑别字标红处理，请检查修改`, 'success', 3200);
    }
  }

  /* ------------------------------ 简繁转换 ------------------------------ */

  function getJianfanMaps() {
    if (jianfanMaps) return jianfanMaps;
    const data = window.ONEKEY_JIANFAN;
    if (!data || typeof data.simplified !== 'string' || typeof data.traditional !== 'string') {
      return null;
    }
    const s = data.simplified;
    const t = data.traditional;
    const len = Math.min(s.length, t.length);
    const s2t = new Map();
    const t2s = new Map();
    for (let i = 0; i < len; i++) {
      const sc = s[i];
      const tc = t[i];
      if (sc === tc) continue;
      if (!s2t.has(sc)) s2t.set(sc, tc);
      if (!t2s.has(tc)) t2s.set(tc, sc);
    }
    jianfanMaps = { s2t, t2s };
    return jianfanMaps;
  }

  function mapText(text, map) {
    let out = '';
    for (const ch of text) out += map.get(ch) || ch;
    return out;
  }

  function convertJianfan() {
    if (state.mode === 'preview') {
      toast('预览模式下不可转换，请切换到设计模式或 HTML 模式', 'warn');
      return;
    }
    const maps = getJianfanMaps();
    if (!maps) {
      toast('未加载简繁映射表', 'warn');
      return;
    }
    const map = jianfanDir === 's2t' ? maps.s2t : maps.t2s;
    const doneDirection = jianfanDir;

    if (state.mode === 'html') {
      source.value = mapText(source.value, map);
    } else {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          if (parent.closest('script, style')) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const node of nodes) {
        node.nodeValue = mapText(node.nodeValue, map);
      }
      savedRange = null;
    }

    jianfanDir = jianfanDir === 's2t' ? 't2s' : 's2t';
    const btn = $('#btn-jianfan');
    btn.textContent = jianfanDir === 's2t' ? '简→繁' : '繁→简';
    btn.title = jianfanDir === 's2t' ? '把简体字转换为繁体字（再次点击可转回）' : '把繁体字转换为简体字';

    updateStats();
    if (doneDirection === 's2t') {
      toast('已由简体转换为繁体，再次点击可转回简体', 'success');
    } else {
      toast('已由繁体转换为简体', 'success');
    }
  }

  /* ------------------------------ 打开与保存 ----------------------------- */

  function extractImportHtml(raw, name) {
    if (/^\s*(<!doctype\s+html|<html[\s>])/i.test(raw)) {
      try {
        const doc = new DOMParser().parseFromString(raw, 'text/html');
        return sanitizeHtml(doc.body ? doc.body.innerHTML : raw);
      } catch (err) {
        return sanitizeHtml(raw);
      }
    }
    if (/\.txt$/i.test(name || '')) {
      return plainTextToHtml(raw);
    }
    return sanitizeHtml(raw);
  }

  function buildStandaloneHtml(contentHtml) {
    let title = '一键排版导出文章';
    try {
      const holder = document.createElement('div');
      holder.innerHTML = contentHtml;
      const first = holder.querySelector('h1, h2, h3, p');
      if (first) {
        const text = (first.textContent || '').trim().replace(/\s+/g, ' ');
        if (text) title = text.slice(0, 40);
      }
    } catch (err) {
      /* 使用默认标题 */
    }
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body { max-width: 820px; margin: 32px auto; padding: 0 24px; color: #24292f; font-family: "SimSun", "Songti SC", "Noto Serif CJK SC", serif; font-size: 16px; line-height: 1.85; }
p { margin: 0 0 0.8em; }
h1, h2, h3, h4, h5, h6 { font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif; line-height: 1.45; }
img { max-width: 100%; height: auto; }
table { border-collapse: collapse; max-width: 100%; }
td, th { border: 1px solid #c9d0db; padding: 6px 10px; }
a { color: #2563eb; }
</style>
</head>
<body>
${contentHtml}
</body>
</html>
`;
  }

  function suggestFileName(contentHtml) {
    let name = '文章';
    try {
      const holder = document.createElement('div');
      holder.innerHTML = contentHtml;
      const first = holder.querySelector('h1, h2, h3, p');
      if (first) {
        const text = (first.textContent || '').trim().replace(/\s+/g, ' ');
        if (text) name = text;
      }
    } catch (err) {
      /* 使用默认文件名 */
    }
    name = name.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
    return (name || '文章') + '.html';
  }

  async function openFile() {
    if (!invoke) {
      toast('未检测到 Tauri 后端，无法打开本地文件', 'error');
      return;
    }
    try {
      const file = await invoke('open_html_file');
      if (!file) return;
      const content = extractImportHtml(file.content, file.name);
      if (state.mode === 'html') {
        source.value = content;
        setMode('design'); // setMode 会把 source 写回编辑区
      } else {
        editor.innerHTML = content;
        savedRange = null;
        if (state.mode !== 'design') setMode('design');
      }
      updateStats();
      toast(`已打开：${file.name}`, 'success');
    } catch (err) {
      console.error('打开文件失败：', err);
      toast(`打开失败：${err}`, 'error', 3800);
    }
  }

  async function saveFile() {
    const content = state.mode === 'html' ? source.value : editor.innerHTML;
    const html = buildStandaloneHtml(content);
    const suggestedName = suggestFileName(content);

    if (invoke) {
      try {
        const savedPath = await invoke('save_html_file', { content: html, suggestedName });
        if (savedPath) {
          toast(`已保存：${savedPath}`, 'success', 3200);
        }
      } catch (err) {
        console.error('保存文件失败：', err);
        toast(`保存失败：${err}`, 'error', 3800);
      }
      return;
    }

    // 浏览器调试环境兜底：用 Blob 下载
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = suggestedName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ------------------------------ 示例 / 清空 / 关于 --------------------- */

  function hasContent() {
    if (state.mode === 'html') return source.value.trim().length > 0;
    return (editor.innerText || '').trim().length > 0 || !!editor.querySelector('img,table,hr');
  }

  function loadSample() {
    if (state.mode === 'html') {
      source.value = SAMPLE_HTML;
      setMode('design');
    } else {
      editor.innerHTML = SAMPLE_HTML;
      savedRange = null;
      if (state.mode !== 'design') setMode('design');
    }
    savedRange = null;
    updateStats();
    toast('已载入示例文章，点击“快速格式化”试试看', 'info', 2800);
  }

  function clearContent() {
    if (state.mode === 'html') {
      source.value = '';
      setMode('design');
    } else {
      editor.innerHTML = '';
      savedRange = null;
      if (state.mode !== 'design') setMode('design');
    }
    savedRange = null;
    updateStats();
    toast('已清空编辑区', 'info');
  }

  async function openAboutDialog() {
    let info = { name: '一键排版', version: '1.0.0', engine: 'Tauri 2 + Rust' };
    if (invoke) {
      try {
        const remote = await invoke('app_info');
        if (remote && remote.version) info = remote;
      } catch (err) {
        /* 使用默认信息 */
      }
    }
    const body = document.createElement('div');
    body.className = 'about';
    body.innerHTML = `
      <div class="about-logo">排</div>
      <h3>一键排版 <small>oneKeyEditor</small></h3>
      <p class="about-sub">版本 ${escapeHtml(info.version)}</p>
      <p>把从网页、文档里复制来的文章整理成排版统一的正文，方便继续编辑和发布。</p>
      <ul class="about-list">
        <li>设计、HTML 源码、预览三种模式可随时切换。</li>
        <li>快速格式化会去掉杂乱样式，整理成段落，并把全角字符转为半角。</li>
        <li>格式化时可保留表格、给图片加边框并居中，也可在段首加上两个全角空格。</li>
        <li>工具栏可设置标题、字体、颜色、对齐、列表，也能插入表格、图片和链接。</li>
        <li>支持文字检错、简繁转换，以及打开、保存 HTML 和剪贴板复制粘贴。</li>
      </ul>
      <div class="about-company">
        <p class="about-company-name">陕西龙脉云信息科技有限公司</p>
        <p class="about-contact">
          <a class="contact-item" href="tel:400-8580933" title="电话">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.8 12.8 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.8 12.8 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
            <span>400-8580933</span>
          </a>
          <a class="contact-item" href="mailto:system@longmaiyun.cn" title="邮箱">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>
            <span>system@longmaiyun.cn</span>
          </a>
        </p>
      </div>
    `;
    openModal({
      title: '关于',
      body,
      buttons: [{ label: '确定', primary: true }],
    });
  }

  /* ------------------------------ 事件绑定 ------------------------------ */

  const COMMAND_ALIASES = {
    delete: 'delete',
  };

  function handleAction(action) {
    switch (action) {
      case 'link':
        openLinkDialog();
        break;
      case 'image':
        openImageDialog();
        break;
      case 'table':
        openTableDialog();
        break;
      case 'paste':
        pasteAtCursor();
        break;
      case 'delete':
        exec(COMMAND_ALIASES.delete);
        break;
      case 'typo':
        checkTypos();
        break;
      case 'jianfan':
        convertJianfan();
        break;
      default:
        break;
    }
  }

  function bindEvents() {
    // 工具栏按钮在 mousedown 时阻止默认行为，避免抢走编辑区焦点与选区
    toolbar.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) e.preventDefault();
    });

    toolbar.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn || btn.disabled) return;

      if (btn.id === 'btn-typo') {
        checkTypos();
        return;
      }
      if (btn.id === 'btn-jianfan') {
        convertJianfan();
        return;
      }
      if (btn.dataset.action) {
        handleAction(btn.dataset.action);
        return;
      }
      const cmd = btn.dataset.cmd;
      if (cmd) exec(cmd);
    });

    $('#sel-block').addEventListener('change', (e) => {
      const value = e.target.value;
      e.target.selectedIndex = 0;
      if (value) exec('formatBlock', value);
    });

    $('#sel-font').addEventListener('change', (e) => {
      const value = e.target.value;
      e.target.selectedIndex = 0;
      if (value) exec('fontName', value);
    });

    $('#sel-size').addEventListener('change', (e) => {
      const value = e.target.value;
      e.target.selectedIndex = 0;
      if (value) exec('fontSize', value);
    });

    $('#sel-format').addEventListener('change', (e) => {
      const value = e.target.value;
      e.target.selectedIndex = 0;
      if (!value) return;
      if (value === 'sup') exec('superscript');
      else if (value === 'sub') exec('subscript');
      else if (value === 'del') exec('strikeThrough');
      else if (value === 'big' || value === 'small') wrapSelection(value);
    });

    // 颜色面板
    $('#btn-forecolor').addEventListener('click', (e) => {
      if (colorPanel.hidden || colorTarget !== 'foreColor') {
        openColorPanel(e.currentTarget, 'foreColor');
      } else {
        closeColorPanel();
      }
    });
    $('#btn-hilite').addEventListener('click', (e) => {
      if (colorPanel.hidden || colorTarget !== 'hiliteColor') {
        openColorPanel(e.currentTarget, 'hiliteColor');
      } else {
        closeColorPanel();
      }
    });
    colorPanel.addEventListener('mousedown', (e) => {
      if (e.target.closest('.color-swatch')) e.preventDefault();
    });
    colorGrid.addEventListener('click', (e) => {
      const swatch = e.target.closest('.color-swatch');
      if (!swatch) return;
      applyColor(swatch.dataset.color);
    });
    colorCustomInput.addEventListener('change', () => {
      applyColor(colorCustomInput.value);
    });
    document.addEventListener(
      'mousedown',
      (e) => {
        if (colorPanel.hidden) return;
        if (colorPanel.contains(e.target)) return;
        if (e.target.closest && e.target.closest('#btn-forecolor, #btn-hilite')) return;
        closeColorPanel();
      },
      true
    );

    // 模式切换
    $$('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });

    // 底部操作按钮
    $('#btn-quick-format').addEventListener('click', runQuickFormat);
    $('#btn-paste-in').addEventListener('click', pasteIn);
    $('#btn-copy-out').addEventListener('click', copyOut);

    // 顶部按钮
    $('#btn-open').addEventListener('click', openFile);
    $('#btn-save').addEventListener('click', saveFile);
    $('#btn-sample').addEventListener('click', () => {
      if (hasContent()) {
        confirmDialog('载入示例', '当前编辑区内容将被示例文章覆盖，是否继续？', loadSample);
      } else {
        loadSample();
      }
    });
    $('#btn-clear').addEventListener('click', () => {
      if (hasContent()) {
        confirmDialog('清空编辑区', '确定要清空编辑区中的全部内容吗？', clearContent);
      } else {
        toast('编辑区已经是空的', 'info', 1800);
      }
    });
    $('#btn-about').addEventListener('click', openAboutDialog);

    // 模态框关闭（遮罩与右上角 ×）
    modalLayer.addEventListener('mousedown', (e) => {
      if (e.target.closest('[data-modal-close]') && activeModalClose) {
        e.preventDefault();
        activeModalClose();
      }
    });

    // 编辑区事件
    editor.addEventListener('focus', ensureEditingDefaults);
    editor.addEventListener('input', () => {
      scheduleStats();
    });
    source.addEventListener('input', scheduleStats);
    source.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = source.selectionStart;
        const end = source.selectionEnd;
        source.setRangeText('  ', start, end, 'end');
        source.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });

    document.addEventListener('selectionchange', () => {
      if (state.mode !== 'design') return;
      const sel = window.getSelection();
      if (!sel || !sel.anchorNode || !editor.contains(sel.anchorNode)) return;
      saveSelection();
      refreshToolbarState();
    });

    // 全局快捷键
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !colorPanel.hidden) {
        closeColorPanel();
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = (e.key || '').toLowerCase();
      if (key === 's') {
        e.preventDefault();
        saveFile();
      } else if (key === 'o') {
        e.preventDefault();
        openFile();
      } else if (e.shiftKey && key === 'f') {
        e.preventDefault();
        runQuickFormat();
      }
    });

    // 窗口尺寸变化时关闭颜色面板，避免错位
    window.addEventListener('resize', closeColorPanel);
  }

  /* -------------------------------- 启动 --------------------------------- */

  function init() {
    buildPalette();
    bindEvents();
    editor.innerHTML = SAMPLE_HTML;
    updateModeUI();
    updateStats();
    ensureEditingDefaults();

    if (invoke) {
      invoke('app_info')
        .then((info) => console.info('[oneKeyEditor]', info))
        .catch(() => {});
    }
  }

  init();
})();
