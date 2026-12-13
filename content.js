(() => {
  "use strict";

  const HOST_ID = "better-gemini-web-toc-host";
  const STORAGE_KEY_COLLAPSED = "better_gemini_web_toc_collapsed";
  const MAX_VISIBLE_ATTACHMENTS = 4;

  // 兼容 Gemini 的用户提问节点选择器（按优先级降级）
  const QUERY_SELECTORS = [
    "user-query",
    '[data-test-id="user-query"]',
    ".user-query-container",
  ];

  // 单个上传文件卡片选择器
  const FILE_ITEM_SELECTORS = [
    "new-file-preview-file",
    "uploader-file-preview",
    '[data-test-id="uploaded-file"]',
    '[data-test-id="file-preview"]',
    '[data-test-id*="file-chip"]',
    ".new-file-preview-file",
    ".file-preview-chip",
    ".file-chip",
    ".file-preview",
  ];

  // 外层附件占位容器（无附件时可能为空渲染）
  const FILE_CONTAINER_SELECTORS = [
    "user-query-file-carousel",
    "user-query-file-preview",
    ".file-preview-container",
    ".query-attachments",
  ];

  const FILE_ITEM_SELECTOR_STR = FILE_ITEM_SELECTORS.join(", ");
  const FILE_CONTAINER_SELECTOR_STR = FILE_CONTAINER_SELECTORS.join(", ");
  const ALL_FILE_SELECTOR_STR = [
    ...FILE_ITEM_SELECTORS,
    ...FILE_CONTAINER_SELECTORS,
  ].join(", ");

  const NOISE_LABELS =
    /^(编辑|复制|删除|移除|展开|收起|更多|关闭|Edit|Copy|Delete|Remove|Show more|Show less|More|Close)$/i;

  let queryElements = [];
  let activeIndex = -1;
  let lastSignature = "";
  let boundScrollEl = null;
  let scrollRafId = null;
  let syncTimer = null;
  let syncPending = false;
  let isCollapsed = localStorage.getItem(STORAGE_KEY_COLLAPSED) === "true";

  if (document.getElementById(HOST_ID)) return;

  // 创建 Shadow DOM 容器，完全隔离样式
  const host = document.createElement("div");
  host.id = HOST_ID;
  Object.assign(host.style, {
    position: "fixed",
    right: "20px", // 给右侧 10px 滚动条留出充足操作空间
    top: "84px",
    zIndex: "99999",
    pointerEvents: "none",
  });
  document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: "open" });

  shadow.innerHTML = `
    <style>
      :host {
        --bg: rgba(255, 255, 255, 0.88);
        --bg-hover: rgba(15, 23, 42, 0.06);
        --bg-active: rgba(59, 130, 246, 0.12);
        --border: rgba(15, 23, 42, 0.12);
        --text: #1e293b;
        --text-muted: #64748b;
        --accent: #2563eb;
        --shadow: 0 8px 28px rgba(15, 23, 42, 0.12);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      }

      :host([data-theme="dark"]) {
        --bg: rgba(24, 24, 27, 0.88);
        --bg-hover: rgba(255, 255, 255, 0.08);
        --bg-active: rgba(138, 180, 248, 0.16);
        --border: rgba(255, 255, 255, 0.12);
        --text: #e4e4e7;
        --text-muted: #a1a1aa;
        --accent: #8ab4f8;
        --shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
      }

      * {
        box-sizing: border-box;
      }

      .panel {
        pointer-events: auto;
        width: 248px;
        max-height: calc(100vh - 140px);
        display: flex;
        flex-direction: column;
        background: var(--bg);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 1px solid var(--border);
        border-radius: 12px;
        box-shadow: var(--shadow);
        color: var(--text);
        overflow: hidden;
        transition: width 0.2s ease, opacity 0.2s ease;
      }

      .panel.hidden {
        display: none;
      }

      .panel.collapsed {
        width: auto;
      }

      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px;
        border-bottom: 1px solid var(--border);
        user-select: none;
      }

      .panel.collapsed .header {
        border-bottom: none;
        padding: 6px 8px;
      }

      .title-group {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
      }

      .badge {
        font-size: 11px;
        font-weight: 500;
        color: var(--accent);
        background: var(--bg-active);
        padding: 1px 6px;
        border-radius: 999px;
      }

      .controls {
        display: flex;
        align-items: center;
        gap: 2px;
      }

      .icon-btn {
        appearance: none;
        border: none;
        background: transparent;
        color: var(--text-muted);
        width: 24px;
        height: 24px;
        border-radius: 6px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        line-height: 1;
        transition: background 0.15s, color 0.15s;
      }

      .icon-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .list {
        overflow-y: auto;
        padding: 6px;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }

      .panel.collapsed .list,
      .panel.collapsed .footer {
        display: none;
      }

      .list::-webkit-scrollbar {
        width: 6px;
      }

      .list::-webkit-scrollbar-thumb {
        background: var(--border);
        border-radius: 999px;
      }

      .item {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 7px 8px;
        border-radius: 8px;
        cursor: pointer;
        font-size: 12.5px;
        line-height: 1.4;
        color: var(--text);
        border: 1px solid transparent;
        transition: background 0.15s, border-color 0.15s;
        text-align: left;
        background: transparent;
        width: 100%;
      }

      .item:hover {
        background: var(--bg-hover);
      }

      .item.active {
        background: var(--bg-active);
        border-color: rgba(138, 180, 248, 0.28);
      }

      .item-index {
        flex-shrink: 0;
        font-size: 11px;
        font-weight: 600;
        color: var(--text-muted);
        min-width: 18px;
        margin-top: 1px;
      }

      .item.active .item-index {
        color: var(--accent);
      }

      .item-body {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 5px;
      }

      .item-text {
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
      }

      .item-text.muted {
        color: var(--text-muted);
        font-size: 11.5px;
      }

      .item-attachments {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
      }

      .thumb-img {
        width: 28px;
        height: 28px;
        object-fit: cover;
        border-radius: 5px;
        border: 1px solid var(--border);
        background: var(--bg-hover);
        flex-shrink: 0;
        display: block;
      }

      .thumb-file {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        max-width: 100%;
        height: 24px;
        padding: 0 6px 0 4px;
        border-radius: 5px;
        border: 1px solid var(--border);
        background: var(--bg-hover);
        color: var(--text);
        font-size: 11px;
        line-height: 1;
      }

      .thumb-file-ext {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 2px 4px;
        border-radius: 3px;
        background: var(--bg-active);
        color: var(--accent);
        font-size: 9px;
        font-weight: 700;
        letter-spacing: 0.02em;
        flex-shrink: 0;
      }

      .thumb-file-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        max-width: 118px;
      }

      .thumb-more {
        font-size: 10px;
        color: var(--text-muted);
        background: var(--bg-hover);
        border: 1px solid var(--border);
        border-radius: 4px;
        padding: 2px 5px;
        line-height: 1.2;
      }

      .footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 8px;
        border-top: 1px solid var(--border);
        gap: 4px;
      }

      .nav-btn {
        flex: 1;
        appearance: none;
        border: 1px solid var(--border);
        background: transparent;
        color: var(--text-muted);
        font-size: 11px;
        padding: 4px 0;
        border-radius: 6px;
        cursor: pointer;
        transition: background 0.15s, color 0.15s;
      }

      .nav-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }
    </style>

    <div class="panel hidden" id="panel">
      <div class="header">
        <div class="title-group" id="toggleTitle" title="展开/收起目录 (Alt+N)">
          <span>对话目录</span>
          <span class="badge" id="countBadge">0</span>
        </div>
        <div class="controls">
          <button class="icon-btn" id="btnPrev" title="上一轮对话 (Alt+↑)">↑</button>
          <button class="icon-btn" id="btnNext" title="下一轮对话 (Alt+↓)">↓</button>
          <button class="icon-btn" id="btnToggle" title="展开/收起 (Alt+N)">−</button>
        </div>
      </div>
      <div class="list" id="tocList"></div>
      <div class="footer">
        <button class="nav-btn" id="btnTop">顶部</button>
        <button class="nav-btn" id="btnBottom">底部</button>
      </div>
    </div>
  `;

  const panelEl = shadow.getElementById("panel");
  const countBadgeEl = shadow.getElementById("countBadge");
  const tocListEl = shadow.getElementById("tocList");
  const btnToggleEl = shadow.getElementById("btnToggle");

  function applyCollapseState() {
    panelEl.classList.toggle("collapsed", isCollapsed);
    btnToggleEl.textContent = isCollapsed ? "+" : "−";
  }

  function toggleCollapse() {
    isCollapsed = !isCollapsed;
    localStorage.setItem(STORAGE_KEY_COLLAPSED, String(isCollapsed));
    applyCollapseState();
  }

  function syncTheme() {
    const bodyBg = getComputedStyle(document.body).backgroundColor;
    const rgb = bodyBg.match(/\d+/g);
    let isDark = document.body.classList.contains("dark-theme");
    if (!isDark && rgb && rgb.length >= 3) {
      const luminance =
        0.299 * Number(rgb[0]) +
        0.587 * Number(rgb[1]) +
        0.114 * Number(rgb[2]);
      isDark = luminance < 128;
    }
    host.setAttribute("data-theme", isDark ? "dark" : "light");
  }

  function getQueryElements() {
    for (const selector of QUERY_SELECTORS) {
      const nodes = Array.from(document.querySelectorAll(selector));
      if (nodes.length > 0) return nodes;
    }
    return [];
  }

  function normalizeText(raw) {
    return (raw || "")
      .replace(/\u200B/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      Number(style.opacity) === 0
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 4 && rect.height > 4;
  }

  function readCleanText(node, removeSelector) {
    const clone = node.cloneNode(true);
    if (removeSelector) {
      clone.querySelectorAll(removeSelector).forEach((n) => n.remove());
    }
    return normalizeText(clone.textContent);
  }

  function collectTextLines(root) {
    const lines = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let curr;
    while ((curr = walker.nextNode())) {
      const text = normalizeText(curr.nodeValue);
      if (text) lines.push(text);
    }
    return lines;
  }

  function isUploadedImage(img) {
    if (!isElementVisible(img)) return false;

    const src = img.currentSrc || img.getAttribute("src") || "";
    if (!src || src.startsWith("data:image/svg")) return false;

    // 排除正文文本区、用户头像与装饰性图标
    if (
      img.closest(
        '.query-text, .query-text-line, [class*="avatar"], [data-test-id*="avatar"], bard-avatar, user-avatar',
      )
    ) {
      return false;
    }
    if (/googleusercontent\.com\/(a-?|ogw)\//i.test(src)) return false;

    const inPreview = Boolean(
      img.closest(
        `${ALL_FILE_SELECTOR_STR}, [class*="image-preview"], [class*="attachment"], [data-test-id*="uploaded-img"]`,
      ),
    );
    const alt = img.getAttribute("alt") || "";
    if (!inPreview && /avatar|profile|头像|个人资料/i.test(alt)) return false;

    const rect = img.getBoundingClientRect();
    if (!inPreview && rect.width <= 36 && rect.height <= 36) {
      return false;
    }

    return true;
  }

  function extractImages(el) {
    const seen = new Set();
    const images = [];

    el.querySelectorAll("img").forEach((img) => {
      if (!isUploadedImage(img)) return;
      const src = img.currentSrc || img.getAttribute("src") || "";
      if (!src || seen.has(src)) return;
      seen.add(src);
      images.push({
        src,
        alt: normalizeText(img.getAttribute("alt")) || "图片",
      });
    });

    return images;
  }

  function inferFileExt(filename) {
    const match = filename.match(/\.([a-zA-Z0-9]{1,5})$/);
    if (match) return match[1].toUpperCase().slice(0, 4);
    return "FILE";
  }

  function extractFileMeta(node) {
    const nameEl = node.querySelector(
      '[class*="file-name"], [class*="filename"], [data-test-id*="file-name"], [class*="file-title"], .new-file-name',
    );
    let name =
      normalizeText(nameEl?.getAttribute("title")) ||
      normalizeText(nameEl?.textContent);

    let lines = [];
    if (!name) {
      const cleanClone = node.cloneNode(true);
      cleanClone
        .querySelectorAll(
          '.cdk-visually-hidden, .sr-only, [aria-hidden="true"], mat-icon, svg, script, style',
        )
        .forEach((n) => n.remove());

      lines = collectTextLines(cleanClone).filter(
        (line) => !NOISE_LABELS.test(line),
      );
      name = lines[0] || "";
    }

    name = name.replace(/^(移除|删除|预览|打开|Remove|Preview)\s*/i, "").trim();
    // 严格要求必须有真实文件名，避免空容器被误判为文件附件
    if (!name || NOISE_LABELS.test(name)) return null;

    let ext = inferFileExt(name);
    if (ext === "FILE") {
      const typeEl = node.querySelector(
        '[class*="file-type"], [class*="filetype"], [class*="mime"], [class*="subtitle"]',
      );
      const typeCandidate =
        normalizeText(typeEl?.textContent) || lines[1] || "";
      if (typeCandidate && /^[a-zA-Z0-9]{1,6}$/.test(typeCandidate)) {
        ext = typeCandidate.toUpperCase().slice(0, 4);
      }
    }

    return { name, ext };
  }

  function extractFiles(el) {
    const files = [];
    const seenKeys = new Set();

    const pushIfValid = (node) => {
      if (!isElementVisible(node)) return;
      // 包含已识别上传图片的预览卡归类为图片缩略图
      const hasUploadedImg = Array.from(node.querySelectorAll("img")).some(
        isUploadedImage,
      );
      if (hasUploadedImg) return;

      const meta = extractFileMeta(node);
      if (!meta) return;

      const key = `${meta.ext}:${meta.name}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      files.push(meta);
    };

    // 1. 优先匹配具体的文件卡片节点
    const itemNodes = Array.from(el.querySelectorAll(FILE_ITEM_SELECTOR_STR));
    if (itemNodes.length > 0) {
      const leafItems = itemNodes.filter(
        (node) =>
          !itemNodes.some((other) => other !== node && node.contains(other)),
      );
      leafItems.forEach(pushIfValid);
      return files;
    }

    // 2. 仅当未命中具体卡片且外层容器真实可见并包含文件名时，做兜底提取
    const containers = Array.from(
      el.querySelectorAll(FILE_CONTAINER_SELECTOR_STR),
    ).filter(isElementVisible);

    const leafContainers = containers.filter(
      (node) =>
        !containers.some((other) => other !== node && node.contains(other)),
    );

    leafContainers.forEach((container) => {
      const childCards = Array.from(
        container.querySelectorAll('a, button, [role="button"], li'),
      ).filter(isElementVisible);

      const leafCards = childCards.filter(
        (node) =>
          !childCards.some((other) => other !== node && node.contains(other)),
      );

      const beforeCount = files.length;
      leafCards.forEach(pushIfValid);

      if (files.length === beforeCount) {
        pushIfValid(container);
      }
    });

    return files;
  }

  function extractPromptText(el) {
    // 1. 优先汇总所有 .query-text-line
    const lineNodes = Array.from(el.querySelectorAll(".query-text-line"));
    if (lineNodes.length > 0) {
      const joined = lineNodes
        .map((n) =>
          readCleanText(
            n,
            ".cdk-visually-hidden, mat-icon, svg, script, style",
          ),
        )
        .filter(Boolean)
        .join(" ");
      if (joined) return joined;
    }

    // 2. 次优汇总所有 .query-text 容器
    const textContainers = Array.from(
      el.querySelectorAll(
        '.query-text, [data-test-id="query-text"], .query-text-container',
      ),
    );
    if (textContainers.length > 0) {
      const joined = textContainers
        .map((n) =>
          readCleanText(
            n,
            ".cdk-visually-hidden, mat-icon, svg, script, style, button",
          ),
        )
        .filter(Boolean)
        .join(" ");
      if (joined) return joined;
    }

    // 3. 回退到整个 user-query 节点，剥离按钮、图标与附件区域后读取文本
    const fallbackStrip = [
      ".cdk-visually-hidden",
      ".sr-only",
      "mat-icon",
      "svg",
      "img",
      "video",
      "audio",
      "canvas",
      "script",
      "style",
      "button",
      '[role="button"]',
      '[role="tooltip"]',
      ALL_FILE_SELECTOR_STR,
    ].join(", ");

    let fallbackText = readCleanText(el, fallbackStrip);
    fallbackText = fallbackText.replace(/^(你说|You said)\s*[:：]?\s*/i, "");
    if (fallbackText) return fallbackText;

    // 4. 最终兜底
    return readCleanText(
      el,
      `.cdk-visually-hidden, .sr-only, mat-icon, svg, script, style, ${ALL_FILE_SELECTOR_STR}`,
    ).replace(/^(你说|You said)\s*[:：]?\s*/i, "");
  }

  function extractQueryData(el) {
    const images = extractImages(el);
    const files = extractFiles(el);
    const text = extractPromptText(el);
    return { text, images, files };
  }

  function buildSignature(dataList) {
    return dataList
      .map((d) => {
        const imgKey = d.images.map((i) => i.src.slice(-24)).join(",");
        const fileKey = d.files.map((f) => `${f.ext}:${f.name}`).join(",");
        return `${d.text.slice(0, 40)}#${imgKey}#${fileKey}`;
      })
      .join("|");
  }

  function findScrollContainer(referenceEl) {
    let curr = referenceEl ? referenceEl.parentElement : null;
    while (curr && curr !== document.body) {
      const style = getComputedStyle(curr);
      const scrollable =
        style.overflowY === "auto" || style.overflowY === "scroll";
      if (scrollable && curr.scrollHeight > curr.clientHeight + 20) {
        return curr;
      }
      curr = curr.parentElement;
    }
    return (
      document.querySelector("infinite-scroller") || document.documentElement
    );
  }

  function jumpToIndex(index) {
    if (!queryElements.length) return;
    const clamped = Math.max(0, Math.min(index, queryElements.length - 1));
    const target = queryElements[clamped];
    if (!target) return;

    // 直接无动画跳转
    target.scrollIntoView({ behavior: "instant", block: "start" });

    target.classList.remove("gemini-toc-highlight");
    void target.offsetWidth; // 强制重绘以重放高亮边框
    target.classList.add("gemini-toc-highlight");
    setTimeout(() => target.classList.remove("gemini-toc-highlight"), 1200);

    setActiveIndex(clamped);
  }

  function setActiveIndex(index) {
    if (index === activeIndex) return;
    activeIndex = index;

    const items = tocListEl.querySelectorAll(".item");
    items.forEach((item, i) => {
      const active = i === activeIndex;
      item.classList.toggle("active", active);
      if (active && !isCollapsed) {
        item.scrollIntoView({ block: "nearest" });
      }
    });
  }

  function updateActiveByScroll() {
    if (!queryElements.length) return;
    const threshold = 180;
    let current = 0;

    for (let i = 0; i < queryElements.length; i++) {
      const rect = queryElements[i].getBoundingClientRect();
      if (rect.top <= threshold) {
        current = i;
      } else {
        break;
      }
    }
    setActiveIndex(current);
  }

  function handleScroll() {
    if (scrollRafId) return;
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null;
      updateActiveByScroll();
    });
  }

  function bindScrollListener(container) {
    if (!container || container === boundScrollEl) return;
    if (boundScrollEl) {
      boundScrollEl.removeEventListener("scroll", handleScroll);
    }
    boundScrollEl = container;
    const target =
      boundScrollEl === document.documentElement ? window : boundScrollEl;
    target.addEventListener("scroll", handleScroll, { passive: true });
  }

  function createFileChip(file) {
    const chip = document.createElement("span");
    chip.className = "thumb-file";
    chip.title = file.name;

    const extSpan = document.createElement("span");
    extSpan.className = "thumb-file-ext";
    extSpan.textContent = file.ext;

    const nameSpan = document.createElement("span");
    nameSpan.className = "thumb-file-name";
    nameSpan.textContent = file.name;

    chip.append(extSpan, nameSpan);
    return chip;
  }

  function createImageThumb(image) {
    const img = document.createElement("img");
    img.className = "thumb-img";
    img.src = image.src;
    img.alt = image.alt;
    img.title = image.alt;
    img.loading = "lazy";
    img.addEventListener("error", () => {
      img.remove();
    });
    return img;
  }

  function renderTOC(dataList) {
    countBadgeEl.textContent = String(queryElements.length);
    tocListEl.innerHTML = "";

    const frag = document.createDocumentFragment();
    dataList.forEach((data, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "item";

      const tooltipParts = [];
      if (data.text) tooltipParts.push(data.text);
      if (data.images.length)
        tooltipParts.push(`[${data.images.length} 张图片]`);
      if (data.files.length) {
        tooltipParts.push(
          `[文件: ${data.files.map((f) => f.name).join(", ")}]`,
        );
      }
      btn.title = tooltipParts.join(" ") || "[空白提问]";

      const idxSpan = document.createElement("span");
      idxSpan.className = "item-index";
      idxSpan.textContent = `${idx + 1}.`;

      const bodyDiv = document.createElement("div");
      bodyDiv.className = "item-body";

      const hasAttachments = data.images.length > 0 || data.files.length > 0;

      if (data.text) {
        const textSpan = document.createElement("span");
        textSpan.className = "item-text";
        textSpan.textContent = data.text;
        bodyDiv.appendChild(textSpan);
      } else if (!hasAttachments) {
        const emptySpan = document.createElement("span");
        emptySpan.className = "item-text muted";
        emptySpan.textContent = "[未识别内容]";
        bodyDiv.appendChild(emptySpan);
      }

      if (hasAttachments) {
        const attachRow = document.createElement("div");
        attachRow.className = "item-attachments";

        const allItems = [
          ...data.images.map((item) => ({ type: "image", item })),
          ...data.files.map((item) => ({ type: "file", item })),
        ];

        const visible = allItems.slice(0, MAX_VISIBLE_ATTACHMENTS);
        visible.forEach((entry) => {
          attachRow.appendChild(
            entry.type === "image"
              ? createImageThumb(entry.item)
              : createFileChip(entry.item),
          );
        });

        const remaining = allItems.length - visible.length;
        if (remaining > 0) {
          const moreSpan = document.createElement("span");
          moreSpan.className = "thumb-more";
          moreSpan.textContent = `+${remaining}`;
          attachRow.appendChild(moreSpan);
        }

        bodyDiv.appendChild(attachRow);
      }

      btn.append(idxSpan, bodyDiv);
      btn.addEventListener("click", () => jumpToIndex(idx));
      frag.appendChild(btn);
    });

    tocListEl.appendChild(frag);
    activeIndex = -1;
    updateActiveByScroll();
  }

  function syncConversation() {
    syncTheme();
    const nodes = getQueryElements();

    // 无对话时自动隐藏面板（例如新建对话首页）
    if (nodes.length === 0) {
      panelEl.classList.add("hidden");
      queryElements = [];
      lastSignature = "";
      return;
    }

    panelEl.classList.remove("hidden");

    const dataList = nodes.map(extractQueryData);
    const signature = buildSignature(dataList);

    if (signature !== lastSignature) {
      lastSignature = signature;
      queryElements = nodes;
      renderTOC(dataList);
    }

    bindScrollListener(findScrollContainer(nodes[0]));
  }

  // 节流 + 尾触发
  function scheduleSync() {
    if (syncTimer) {
      syncPending = true;
      return;
    }
    syncConversation();
    syncTimer = setTimeout(() => {
      syncTimer = null;
      if (syncPending) {
        syncPending = false;
        scheduleSync();
      }
    }, 300);
  }

  // 按钮事件绑定
  shadow
    .getElementById("toggleTitle")
    .addEventListener("click", toggleCollapse);
  btnToggleEl.addEventListener("click", toggleCollapse);

  shadow.getElementById("btnPrev").addEventListener("click", () => {
    const next = activeIndex <= 0 ? 0 : activeIndex - 1;
    jumpToIndex(next);
  });

  shadow.getElementById("btnNext").addEventListener("click", () => {
    const next = activeIndex < 0 ? 0 : activeIndex + 1;
    jumpToIndex(next);
  });

  shadow.getElementById("btnTop").addEventListener("click", () => {
    const container = findScrollContainer(queryElements[0]);
    if (container) container.scrollTo({ top: 0, behavior: "instant" });
  });

  shadow.getElementById("btnBottom").addEventListener("click", () => {
    const container = findScrollContainer(queryElements[0]);
    if (container) {
      container.scrollTo({ top: container.scrollHeight, behavior: "instant" });
    }
  });

  // 键盘快捷键
  window.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === "ArrowUp") {
      e.preventDefault();
      jumpToIndex(Math.max(0, activeIndex - 1));
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      jumpToIndex(Math.min(queryElements.length - 1, activeIndex + 1));
    } else if (e.key.toLowerCase() === "n") {
      e.preventDefault();
      toggleCollapse();
    }
  });

  // 监听 SPA 路由切换、新消息加载、文本填充、图片加载与主题切换
  const domObserver = new MutationObserver((mutations) => {
    if (mutations.every((m) => host.contains(m.target))) return;
    scheduleSync();
  });
  domObserver.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "src"],
  });

  let lastUrl = location.href;
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      lastSignature = "";
      scheduleSync();
    }
  }, 600);

  applyCollapseState();
  syncConversation();
})();
