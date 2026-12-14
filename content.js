(() => {
  "use strict";

  const HOST_ID = "better-gemini-web-toc-host";
  const STORAGE_KEY_COLLAPSED = "better_gemini_web_toc_collapsed";
  const MAX_VISIBLE_ATTACHMENTS = 5;
  const JUMP_TOP_MARGIN = 20;
  const LAZY_BAR_MIN_TURNS = 5;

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

  // Skill / 扩展 / @提及 胶囊选择器
  const SKILL_CHIP_SELECTORS = [
    "skill-chip",
    "extension-chip",
    "mention-chip",
    "query-skill-chip",
    "user-query-skill",
    '[data-test-id*="skill-chip"]',
    '[data-test-id*="skill-pill"]',
    '[data-test-id*="extension-chip"]',
    '[data-test-id*="mention-chip"]',
    '[class*="skill-chip"]',
    '[class*="skill-pill"]',
    '[class*="skill-tag"]',
    '[class*="skill-badge"]',
    '[class*="extension-chip"]',
    '[class*="extension-pill"]',
    '[class*="extension-name"]',
    '[class*="mention-chip"]',
  ];

  const FILE_ITEM_SELECTOR_STR = FILE_ITEM_SELECTORS.join(", ");
  const FILE_CONTAINER_SELECTOR_STR = FILE_CONTAINER_SELECTORS.join(", ");
  const ALL_FILE_SELECTOR_STR = [
    ...FILE_ITEM_SELECTORS,
    ...FILE_CONTAINER_SELECTORS,
  ].join(", ");
  const SKILL_CHIP_SELECTOR_STR = SKILL_CHIP_SELECTORS.join(", ");

  const NOISE_LABELS =
    /^(编辑|复制|删除|移除|展开|收起|更多|关闭|Edit|Copy|Delete|Remove|Show more|Show less|More|Close)$/i;

  // 匹配正文中的 @skill-name（要求前面为行首或空白，避免误匹配邮箱）
  const INLINE_SKILL_RE =
    /(?:^|[\s\u00A0])@([a-zA-Z0-9\u4e00-\u9fa5][a-zA-Z0-9_\-\u4e00-\u9fa5]{1,60})(?=[\s\u00A0,，。.;；!?！？]|$)/g;

  let queryElements = [];
  let renderedRecords = []; // [{ sig, el }] 用于增量 diff
  let activeIndex = -1;
  let boundScrollEl = null;
  let intersectionObserver = null;
  let visibleIndices = new Set();
  let scrollRafId = null;
  let syncTimer = null;
  let syncPending = false;
  let manualJumpLockUntil = 0;
  let lastUrl = location.href;
  let isCollapsed = localStorage.getItem(STORAGE_KEY_COLLAPSED) === "true";

  // 懒加载历史状态
  let isLoadingHistory = false;
  let historyLoadTimer = null;
  let historyNoChangeCount = 0;
  let historyLastCount = 0;
  let historyAddedTotal = 0;
  const fullyLoadedUrls = new Set();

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
        --skill-bg: rgba(124, 58, 237, 0.1);
        --skill-border: rgba(124, 58, 237, 0.28);
        --skill-text: #6d28d9;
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
        --skill-bg: rgba(167, 139, 250, 0.16);
        --skill-border: rgba(167, 139, 250, 0.34);
        --skill-text: #c4b5fd;
        --shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
      }

      * {
        box-sizing: border-box;
      }

      .panel {
        pointer-events: auto;
        width: 256px;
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

      .history-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 5px 10px;
        border-bottom: 1px solid var(--border);
        background: var(--bg-hover);
        font-size: 11px;
        color: var(--text-muted);
      }

      .history-bar.hidden,
      .panel.collapsed .history-bar {
        display: none;
      }

      .history-status {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .history-btn {
        appearance: none;
        border: 1px solid var(--border);
        background: transparent;
        color: var(--accent);
        font-size: 10.5px;
        font-weight: 500;
        padding: 2px 7px;
        border-radius: 999px;
        cursor: pointer;
        flex-shrink: 0;
        transition: background 0.15s, color 0.15s;
      }

      .history-btn:hover {
        background: var(--bg-active);
      }

      .history-btn.loading {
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
        max-width: 122px;
      }

      .thumb-skill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        max-width: 100%;
        height: 24px;
        padding: 0 6px 0 4px;
        border-radius: 5px;
        border: 1px solid var(--skill-border);
        background: var(--skill-bg);
        color: var(--skill-text);
        font-size: 11px;
        line-height: 1;
      }

      .thumb-skill-tag {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 2px 4px;
        border-radius: 3px;
        background: var(--skill-border);
        color: var(--skill-text);
        font-size: 9px;
        font-weight: 700;
        letter-spacing: 0.02em;
        flex-shrink: 0;
      }

      .thumb-skill-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        max-width: 126px;
        font-weight: 500;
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
      <div class="history-bar hidden" id="historyBar">
        <span class="history-status" id="historyStatus">可能还有更早历史</span>
        <button class="history-btn" id="btnLoadHistory" type="button">加载全部</button>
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
  const historyBarEl = shadow.getElementById("historyBar");
  const historyStatusEl = shadow.getElementById("historyStatus");
  const btnLoadHistoryEl = shadow.getElementById("btnLoadHistory");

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

  function getMeasurableTarget(el) {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.height > 4 && rect.width > 4) return el;

    const inner = el.querySelector(
      '.user-query-container, .query-content, .query-text, [data-test-id="query-text"]',
    );
    if (inner) {
      const innerRect = inner.getBoundingClientRect();
      if (innerRect.height > 4) return inner;
    }
    return el.firstElementChild || el;
  }

  function normalizeText(raw) {
    return (raw || "")
      .replace(/\u200B/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isStyleDisplayed(el) {
    if (!el || !el.isConnected) return false;
    const style = getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden";
  }

  function isElementVisible(el) {
    if (!isStyleDisplayed(el)) return false;
    const style = getComputedStyle(el);
    if (Number(style.opacity) === 0) return false;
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

  // ---------- 1. 图片提取（兼容未加载完成、淡入动画与 background-image） ----------

  function isLikelyUploadedImageUrl(src) {
    if (!src || src.startsWith("data:image/svg")) return false;
    if (/googleusercontent\.com\/(a-?|ogw)\//i.test(src)) return false;
    return (
      src.startsWith("blob:") ||
      src.startsWith("data:image/") ||
      /googleusercontent\.com|gstatic\.com\/.*(upload|image)|gemini\.google\.com/i.test(
        src,
      )
    );
  }

  function isUploadedImage(img) {
    if (!isStyleDisplayed(img)) return false;

    const src = img.currentSrc || img.getAttribute("src") || "";
    if (!src || src.startsWith("data:image/svg")) return false;

    // 排除头像节点及头像 URL
    if (
      img.closest(
        '[class*="avatar"], [data-test-id*="avatar"], bard-avatar, user-avatar',
      )
    ) {
      return false;
    }
    if (/googleusercontent\.com\/(a-?|ogw)\//i.test(src)) return false;

    const inPreview = Boolean(
      img.closest(
        `${ALL_FILE_SELECTOR_STR}, [class*="image"], [class*="attachment"], [data-test-id*="image"], [data-test-id*="uploaded-img"], [data-test-id*="preview"]`,
      ),
    );
    const alt = img.getAttribute("alt") || "";
    if (!inPreview && /avatar|profile|头像|个人资料/i.test(alt)) return false;

    // 仅在已完成排版渲染且不在预览区内时，过滤极小装饰图标
    const rect = img.getBoundingClientRect();
    const hasLayout = rect.width > 0 && rect.height > 0;
    if (!inPreview && hasLayout && rect.width <= 24 && rect.height <= 24) {
      return false;
    }

    // 若既不在预览容器内，也未排版出可见尺寸，则要求 URL 具备上传图片特征
    if (!inPreview && !hasLayout && !isLikelyUploadedImageUrl(src)) {
      return false;
    }

    return true;
  }

  function extractImages(el) {
    const seen = new Set();
    const images = [];

    const addImage = (src, alt, referrerPolicy = "") => {
      if (!src || seen.has(src)) return;
      seen.add(src);
      images.push({
        src,
        alt: normalizeText(alt) || "图片",
        referrerPolicy,
      });
    };

    // 1) 标准 <img> 元素
    el.querySelectorAll("img").forEach((img) => {
      if (!isUploadedImage(img)) return;
      const src = img.currentSrc || img.getAttribute("src") || "";
      addImage(src, img.getAttribute("alt"), img.referrerPolicy || "");
    });

    // 2) 兼容使用 CSS background-image 渲染缩略图的附件卡片
    el.querySelectorAll(
      `${ALL_FILE_SELECTOR_STR} [style*="background-image"], [class*="image-preview"][style*="background-image"]`,
    ).forEach((node) => {
      if (!isStyleDisplayed(node)) return;
      const bg = getComputedStyle(node).backgroundImage || "";
      const match = bg.match(/url\(["']?([^"')]+)["']?\)/i);
      if (match && isLikelyUploadedImageUrl(match[1])) {
        addImage(match[1], node.getAttribute("aria-label") || "图片");
      }
    });

    return images;
  }

  // ---------- 2. Skill 胶囊提取（DOM 节点 + 正文 @skill 令牌） ----------

  function normalizeSkillName(raw) {
    return normalizeText(raw)
      .replace(/^@+/, "")
      .replace(/^(技能|Skill|工具|Tool)\s*[:：]?\s*/i, "")
      .trim();
  }

  function extractDomSkills(el) {
    const rawNodes = Array.from(el.querySelectorAll(SKILL_CHIP_SELECTOR_STR));
    if (!rawNodes.length) return { skills: [], nodes: [] };

    const validNodes = rawNodes.filter((node) => {
      if (!isStyleDisplayed(node)) return false;
      // 防止误匹配包裹整段正文的外层容器
      if (
        node.querySelector(
          '.query-text, .query-text-line, [data-test-id="query-text"]',
        )
      ) {
        return false;
      }
      const txt = readCleanText(
        node,
        ".cdk-visually-hidden, .sr-only, mat-icon, svg, button, script, style",
      );
      return txt.length > 0 && txt.length <= 64 && !NOISE_LABELS.test(txt);
    });

    const leafNodes = validNodes.filter(
      (node) =>
        !validNodes.some((other) => other !== node && node.contains(other)),
    );

    const skills = [];
    const seen = new Set();
    leafNodes.forEach((node) => {
      const raw = readCleanText(
        node,
        ".cdk-visually-hidden, .sr-only, mat-icon, svg, button, script, style",
      );
      const name = normalizeSkillName(raw);
      if (!name) return;
      const key = name.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      skills.push(name);
    });

    return { skills, nodes: leafNodes };
  }

  function extractInlineSkillsFromText(text, existingSkills) {
    if (!text) return { cleanedText: "", skills: existingSkills };

    const seen = new Set(existingSkills.map((s) => s.toLowerCase()));
    const merged = [...existingSkills];

    const cleaned = text.replace(INLINE_SKILL_RE, (full, name) => {
      const normalized = normalizeSkillName(name);
      if (normalized) {
        const key = normalized.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(normalized);
        }
      }
      return " ";
    });

    return {
      cleanedText: normalizeText(cleaned),
      skills: merged,
    };
  }

  // ---------- 3. 文件附件提取 ----------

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

  function extractFiles(el, skillNodes) {
    const files = [];
    const seenKeys = new Set();

    const isInsideSkill = (node) =>
      skillNodes.some(
        (sn) => sn === node || sn.contains(node) || node.contains(sn),
      );

    const pushIfValid = (node) => {
      if (!isElementVisible(node) || isInsideSkill(node)) return;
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

    const itemNodes = Array.from(el.querySelectorAll(FILE_ITEM_SELECTOR_STR));
    if (itemNodes.length > 0) {
      const leafItems = itemNodes.filter(
        (node) =>
          !itemNodes.some((other) => other !== node && node.contains(other)),
      );
      leafItems.forEach(pushIfValid);
      return files;
    }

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

  // ---------- 4. 正文提取（修复使用 Skill 后正文丢失问题） ----------

  function readTextExcludingSkills(node, baseStripSelector, skillNodes) {
    // 临时给命中的 DOM skill 节点打标记，clone 后移除再清理标记，确保零副作用
    const marked = [];
    skillNodes.forEach((sn) => {
      if (node === sn || node.contains(sn)) {
        sn.setAttribute("data-bgw-skill-tmp", "1");
        marked.push(sn);
      }
    });

    const clone = node.cloneNode(true);
    marked.forEach((sn) => sn.removeAttribute("data-bgw-skill-tmp"));

    clone
      .querySelectorAll(`[data-bgw-skill-tmp="1"], ${baseStripSelector}`)
      .forEach((n) => n.remove());

    return normalizeText(clone.textContent);
  }

  function extractPromptText(el, skillNodes) {
    const baseStrip =
      ".cdk-visually-hidden, .sr-only, mat-icon, svg, script, style";

    // 1. 优先汇总所有顶层文本容器（避免仅匹配第一条 .query-text-line 导致使用 Skill 时漏掉后续文本）
    const rawContainers = Array.from(
      el.querySelectorAll(
        '.query-text, [data-test-id="query-text"], .query-text-container',
      ),
    );
    const topContainers = rawContainers.filter(
      (node) =>
        !rawContainers.some((other) => other !== node && other.contains(node)),
    );

    const parts = [];
    topContainers.forEach((container) => {
      const txt = readTextExcludingSkills(
        container,
        `${baseStrip}, button, [role="tooltip"], ${ALL_FILE_SELECTOR_STR}`,
        skillNodes,
      );
      if (txt) parts.push(txt);
    });

    // 补充不在上述容器内部的独立 .query-text-line
    const extraLines = Array.from(
      el.querySelectorAll(".query-text-line"),
    ).filter((line) => !topContainers.some((c) => c.contains(line)));
    extraLines.forEach((line) => {
      const txt = readTextExcludingSkills(line, baseStrip, skillNodes);
      if (txt) parts.push(txt);
    });

    const primaryText = normalizeText(parts.join(" "));
    if (primaryText) return primaryText;

    // 2. 回退到整个 user-query，剥离按钮、图标、附件与 Skill 胶囊后提取
    const fallbackStrip = [
      baseStrip,
      "img",
      "video",
      "audio",
      "canvas",
      "button",
      '[role="button"]',
      '[role="tooltip"]',
      ALL_FILE_SELECTOR_STR,
    ].join(", ");

    let fallbackText = readTextExcludingSkills(el, fallbackStrip, skillNodes);
    fallbackText = fallbackText.replace(/^(你说|You said)\s*[:：]?\s*/i, "");
    if (fallbackText) return fallbackText;

    // 3. 最终兜底（保留 button 内可能包裹的折叠正文）
    return readTextExcludingSkills(
      el,
      `${baseStrip}, ${ALL_FILE_SELECTOR_STR}`,
      skillNodes,
    ).replace(/^(你说|You said)\s*[:：]?\s*/i, "");
  }

  function extractQueryData(el) {
    const images = extractImages(el);
    const { skills: domSkills, nodes: skillNodes } = extractDomSkills(el);
    const files = extractFiles(el, skillNodes);
    const rawText = extractPromptText(el, skillNodes);
    const { cleanedText, skills } = extractInlineSkillsFromText(
      rawText,
      domSkills,
    );

    return {
      text: cleanedText,
      images,
      files,
      skills,
    };
  }

  function buildItemSignature(d) {
    const imgKey = d.images.map((i) => i.src.slice(-28)).join(",");
    const fileKey = d.files.map((f) => `${f.ext}:${f.name}`).join(",");
    const skillKey = d.skills.join(",");
    return `${d.text.slice(0, 80)}#${imgKey}#${fileKey}#${skillKey}`;
  }

  // ---------- 5. 滚动容器与顶部留白修正 ----------

  function findScrollContainer(referenceEl) {
    let curr = referenceEl ? referenceEl.parentElement : null;
    while (
      curr &&
      curr !== document.body &&
      curr !== document.documentElement
    ) {
      const style = getComputedStyle(curr);
      const scrollable =
        style.overflowY === "auto" ||
        style.overflowY === "scroll" ||
        style.overflowY === "overlay";
      if (scrollable && curr.scrollHeight > curr.clientHeight + 20) {
        return curr;
      }
      curr = curr.parentElement;
    }
    return (
      document.querySelector("infinite-scroller") ||
      document.scrollingElement ||
      document.documentElement
    );
  }

  function getHeaderBottomOffset() {
    const header = document.querySelector(
      'header, [role="banner"], top-bar, .top-bar',
    );
    if (!header) return 0;
    const rect = header.getBoundingClientRect();
    if (rect.top <= 4 && rect.bottom > 0 && rect.bottom < 120) {
      return rect.bottom;
    }
    return 0;
  }

  function computeJumpTopOffset(container) {
    const headerBottom = getHeaderBottomOffset();
    if (
      container === document.documentElement ||
      container === document.body ||
      container === document.scrollingElement
    ) {
      return headerBottom + JUMP_TOP_MARGIN;
    }
    const containerTop = container.getBoundingClientRect().top;
    const overlap = Math.max(0, headerBottom - containerTop);
    return overlap + JUMP_TOP_MARGIN;
  }

  function flashTarget(el) {
    el.classList.remove("gemini-toc-highlight");
    void el.offsetWidth;
    el.classList.add("gemini-toc-highlight");
    setTimeout(() => el.classList.remove("gemini-toc-highlight"), 1200);
  }

  function jumpToIndex(index) {
    // 若节点被 Angular 替换或尚未更新，先实时重查 DOM
    if (
      !queryElements.length ||
      !queryElements[index] ||
      !queryElements[index].isConnected
    ) {
      queryElements = getQueryElements();
    }
    if (!queryElements.length) return;

    const clamped = Math.max(0, Math.min(index, queryElements.length - 1));
    const rawTarget = queryElements[clamped];
    const target = getMeasurableTarget(rawTarget);
    if (!target) return;

    const container = findScrollContainer(target);
    const topOffset = computeJumpTopOffset(container);
    const targetRect = target.getBoundingClientRect();

    if (
      container === document.documentElement ||
      container === document.body ||
      container === document.scrollingElement
    ) {
      const dest = Math.max(0, window.scrollY + targetRect.top - topOffset);
      window.scrollTo({ top: dest, behavior: "instant" });
    } else if (container) {
      const containerRect = container.getBoundingClientRect();
      const prevTop = container.scrollTop;
      const dest = Math.max(
        0,
        prevTop + (targetRect.top - containerRect.top) - topOffset,
      );
      container.scrollTo({ top: dest, behavior: "instant" });

      // 若目标仍在可视区外（例如容器嵌套变化），降级使用原生 instant 跳转
      const afterRect = target.getBoundingClientRect();
      if (
        afterRect.bottom < containerRect.top ||
        afterRect.top > containerRect.bottom
      ) {
        target.scrollIntoView({ behavior: "instant", block: "start" });
      }
    } else {
      target.scrollIntoView({ behavior: "instant", block: "start" });
    }

    flashTarget(target);
    manualJumpLockUntil = Date.now() + 260;
    setActiveIndex(clamped);
  }

  // ---------- 6. 高性能当前位置追踪（IntersectionObserver + 二分回退） ----------

  function setActiveIndex(index) {
    if (index === activeIndex || index < 0 || index >= renderedRecords.length) {
      return;
    }

    if (activeIndex >= 0 && renderedRecords[activeIndex]) {
      renderedRecords[activeIndex].el.classList.remove("active");
    }

    activeIndex = index;
    const activeEl = renderedRecords[activeIndex]?.el;
    if (activeEl) {
      activeEl.classList.add("active");
      if (!isCollapsed) {
        activeEl.scrollIntoView({ block: "nearest" });
      }
    }
  }

  function findActiveByBinarySearch() {
    if (!queryElements.length) return -1;
    const container = boundScrollEl || findScrollContainer(queryElements[0]);
    const containerTop =
      container &&
      container !== document.documentElement &&
      container !== document.body
        ? container.getBoundingClientRect().top
        : 0;
    const threshold = containerTop + JUMP_TOP_MARGIN + 100;

    let lo = 0;
    let hi = queryElements.length - 1;
    let ans = 0;

    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const target = getMeasurableTarget(queryElements[mid]);
      const top = target ? target.getBoundingClientRect().top : 0;
      if (top <= threshold) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  function updateActiveTurn() {
    if (Date.now() < manualJumpLockUntil) return;
    if (!queryElements.length) return;

    if (visibleIndices.size > 0) {
      const minVisible = Math.min(...visibleIndices);
      setActiveIndex(minVisible);
      return;
    }

    setActiveIndex(findActiveByBinarySearch());
  }

  function setupIntersectionObserver(container) {
    if (intersectionObserver) {
      intersectionObserver.disconnect();
      intersectionObserver = null;
    }
    visibleIndices.clear();

    const root =
      container &&
      container !== document.documentElement &&
      container !== document.body &&
      container !== document.scrollingElement
        ? container
        : null;

    intersectionObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          const idx = Number(entry.target.dataset.bgwQueryIdx);
          if (Number.isNaN(idx)) return;
          if (entry.isIntersecting) {
            visibleIndices.add(idx);
          } else {
            visibleIndices.delete(idx);
          }
        });
        updateActiveTurn();
      },
      {
        root,
        rootMargin: "-10px 0px -55% 0px",
        threshold: 0,
      },
    );

    queryElements.forEach((el, idx) => {
      el.dataset.bgwQueryIdx = String(idx);
      intersectionObserver.observe(el);
    });
  }

  function handleScroll() {
    if (scrollRafId) return;
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null;
      // 仅当视口内无提问节点（处于超长回答中段）时触发 O(log N) 二分校准
      if (visibleIndices.size === 0) {
        updateActiveTurn();
      }
    });
  }

  function bindScrollListener(container) {
    if (!container) return;
    if (container === boundScrollEl) return;

    if (boundScrollEl) {
      const oldTarget =
        boundScrollEl === document.documentElement ||
        boundScrollEl === document.scrollingElement
          ? window
          : boundScrollEl;
      oldTarget.removeEventListener("scroll", handleScroll);
    }

    boundScrollEl = container;
    const newTarget =
      boundScrollEl === document.documentElement ||
      boundScrollEl === document.scrollingElement
        ? window
        : boundScrollEl;
    newTarget.addEventListener("scroll", handleScroll, { passive: true });
    setupIntersectionObserver(boundScrollEl);
  }

  // ---------- 7. 极长对话懒加载感知与辅助加载 ----------

  function updateHistoryBar() {
    const count = queryElements.length;
    const url = location.href;

    if (isLoadingHistory) {
      historyBarEl.classList.remove("hidden");
      historyStatusEl.textContent =
        historyAddedTotal > 0
          ? `已追加 +${historyAddedTotal} 轮（共 ${count}）`
          : `正在向上加载（当前 ${count}）...`;
      btnLoadHistoryEl.textContent = "停止";
      btnLoadHistoryEl.classList.add("loading");
      return;
    }

    if (fullyLoadedUrls.has(url)) {
      if (historyAddedTotal > 0) {
        historyBarEl.classList.remove("hidden");
        historyStatusEl.textContent = `已全部加载 · 共 ${count} 轮`;
        btnLoadHistoryEl.textContent = "重新检测";
        btnLoadHistoryEl.classList.remove("loading");
      } else {
        historyBarEl.classList.add("hidden");
      }
      return;
    }

    if (count >= LAZY_BAR_MIN_TURNS) {
      historyBarEl.classList.remove("hidden");
      historyStatusEl.textContent = "长对话可能未加载全量历史";
      btnLoadHistoryEl.textContent = "加载全部";
      btnLoadHistoryEl.classList.remove("loading");
    } else {
      historyBarEl.classList.add("hidden");
    }
  }

  function stopHistoryLoading(markDone = false) {
    if (historyLoadTimer) {
      clearTimeout(historyLoadTimer);
      historyLoadTimer = null;
    }
    isLoadingHistory = false;
    if (markDone) {
      fullyLoadedUrls.add(location.href);
    }
    updateHistoryBar();
  }

  function stepLoadHistory() {
    if (!isLoadingHistory) return;

    const currentNodes = getQueryElements();
    const currentCount = currentNodes.length;

    if (currentCount > historyLastCount) {
      historyAddedTotal += currentCount - historyLastCount;
      historyLastCount = currentCount;
      historyNoChangeCount = 0;
      syncConversation();
    } else {
      historyNoChangeCount += 1;
    }

    const container = findScrollContainer(currentNodes[0]);
    if (container) {
      if (
        container === document.documentElement ||
        container === document.body ||
        container === document.scrollingElement
      ) {
        window.scrollTo({ top: 0, behavior: "instant" });
      } else {
        container.scrollTo({ top: 0, behavior: "instant" });
      }
    }

    updateHistoryBar();

    // 连续 4 次检测（约 2.8s）无新增历史且页面顶部无 loading 指示器则视为加载完毕
    const hasTopSpinner = Boolean(
      document.querySelector(
        'infinite-scroller mat-spinner, infinite-scroller [role="progressbar"]',
      ),
    );
    if (historyNoChangeCount >= 4 && !hasTopSpinner) {
      stopHistoryLoading(true);
      return;
    }

    historyLoadTimer = setTimeout(stepLoadHistory, 700);
  }

  function toggleLoadAllHistory() {
    if (isLoadingHistory) {
      stopHistoryLoading(false);
      return;
    }
    fullyLoadedUrls.delete(location.href);
    isLoadingHistory = true;
    historyNoChangeCount = 0;
    historyAddedTotal = 0;
    historyLastCount = queryElements.length;
    updateHistoryBar();
    stepLoadHistory();
  }

  // ---------- 8. 目录条目构建与增量 Diff 渲染 ----------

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

  function createSkillChip(skillName) {
    const chip = document.createElement("span");
    chip.className = "thumb-skill";
    chip.title = `Skill: @${skillName}`;

    const tagSpan = document.createElement("span");
    tagSpan.className = "thumb-skill-tag";
    tagSpan.textContent = "SKILL";

    const nameSpan = document.createElement("span");
    nameSpan.className = "thumb-skill-name";
    nameSpan.textContent = skillName;

    chip.append(tagSpan, nameSpan);
    return chip;
  }

  function createImageThumb(image) {
    const img = document.createElement("img");
    img.className = "thumb-img";
    if (image.referrerPolicy) {
      img.referrerPolicy = image.referrerPolicy;
    }
    img.src = image.src;
    img.alt = image.alt;
    img.title = image.alt;
    img.loading = "lazy";
    img.addEventListener("error", () => {
      // 降级为 IMG 徽章，避免缩略图静默消失
      img.replaceWith(
        createFileChip({ name: image.alt || "图片", ext: "IMG" }),
      );
    });
    return img;
  }

  function buildItemContent(btn, data, idx) {
    btn.dataset.index = String(idx);

    const tooltipParts = [];
    if (data.text) tooltipParts.push(data.text);
    if (data.skills.length) {
      tooltipParts.push(
        `[Skill: ${data.skills.map((s) => `@${s}`).join(", ")}]`,
      );
    }
    if (data.images.length) tooltipParts.push(`[${data.images.length} 张图片]`);
    if (data.files.length) {
      tooltipParts.push(`[文件: ${data.files.map((f) => f.name).join(", ")}]`);
    }
    btn.title = tooltipParts.join(" ") || "[空白提问]";

    const idxSpan = document.createElement("span");
    idxSpan.className = "item-index";
    idxSpan.textContent = `${idx + 1}.`;

    const bodyDiv = document.createElement("div");
    bodyDiv.className = "item-body";

    const hasAttachments =
      data.skills.length > 0 || data.images.length > 0 || data.files.length > 0;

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
        ...data.skills.map((item) => ({ type: "skill", item })),
        ...data.images.map((item) => ({ type: "image", item })),
        ...data.files.map((item) => ({ type: "file", item })),
      ];

      const visible = allItems.slice(0, MAX_VISIBLE_ATTACHMENTS);
      visible.forEach((entry) => {
        if (entry.type === "skill") {
          attachRow.appendChild(createSkillChip(entry.item));
        } else if (entry.type === "image") {
          attachRow.appendChild(createImageThumb(entry.item));
        } else {
          attachRow.appendChild(createFileChip(entry.item));
        }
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

    btn.replaceChildren(idxSpan, bodyDiv);
  }

  function createTOCButton(data, idx) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "item";
    buildItemContent(btn, data, idx);
    return btn;
  }

  function reconcileTOC(dataList) {
    countBadgeEl.textContent = String(dataList.length);
    const nextSigs = dataList.map(buildItemSignature);

    // 检测顶部是否插入了懒加载的更早对话，若命中则仅向头部前置插入，不重建下方已有节点
    const prevLen = renderedRecords.length;
    const nextLen = nextSigs.length;
    const diff = nextLen - prevLen;

    if (diff > 0 && prevLen > 0) {
      let isPrepended = true;
      for (let i = 0; i < prevLen; i++) {
        if (renderedRecords[i].sig !== nextSigs[i + diff]) {
          isPrepended = false;
          break;
        }
      }
      if (isPrepended) {
        const frag = document.createDocumentFragment();
        const prependedRecords = [];
        for (let i = 0; i < diff; i++) {
          const el = createTOCButton(dataList[i], i);
          prependedRecords.push({ sig: nextSigs[i], el });
          frag.appendChild(el);
        }
        tocListEl.insertBefore(frag, tocListEl.firstChild);

        renderedRecords.forEach((rec, oldIdx) => {
          const newIdx = oldIdx + diff;
          rec.el.dataset.index = String(newIdx);
          const idxSpan = rec.el.querySelector(".item-index");
          if (idxSpan) idxSpan.textContent = `${newIdx + 1}.`;
        });

        renderedRecords = [...prependedRecords, ...renderedRecords];
        if (activeIndex >= 0) activeIndex += diff;
        return;
      }
    }

    // 常规原地增量更新：仅更新签名发生变化的条目，未变条目保持 DOM 与图片缓存不动
    const minLen = Math.min(prevLen, nextLen);
    for (let i = 0; i < minLen; i++) {
      if (renderedRecords[i].sig !== nextSigs[i]) {
        buildItemContent(renderedRecords[i].el, dataList[i], i);
        renderedRecords[i].sig = nextSigs[i];
      } else {
        renderedRecords[i].el.dataset.index = String(i);
      }
    }

    if (nextLen > prevLen) {
      const frag = document.createDocumentFragment();
      for (let i = prevLen; i < nextLen; i++) {
        const el = createTOCButton(dataList[i], i);
        renderedRecords.push({ sig: nextSigs[i], el });
        frag.appendChild(el);
      }
      tocListEl.appendChild(frag);
    } else if (nextLen < prevLen) {
      for (let i = prevLen - 1; i >= nextLen; i--) {
        renderedRecords[i].el.remove();
      }
      renderedRecords.length = nextLen;
      if (activeIndex >= nextLen) activeIndex = -1;
    }
  }

  function resetConversationState() {
    stopHistoryLoading(false);
    historyAddedTotal = 0;
    queryElements = [];
    renderedRecords = [];
    tocListEl.replaceChildren();
    activeIndex = -1;
    visibleIndices.clear();
    if (intersectionObserver) {
      intersectionObserver.disconnect();
      intersectionObserver = null;
    }
  }

  function syncConversation() {
    syncTheme();
    const nodes = getQueryElements();

    // 无对话时自动隐藏面板（例如新建对话首页）
    if (nodes.length === 0) {
      panelEl.classList.add("hidden");
      if (renderedRecords.length > 0) resetConversationState();
      return;
    }

    panelEl.classList.remove("hidden");

    // 始终更新实时 DOM 引用，避免 Angular 重挂载导致最新提问持有旧节点引用
    const nodesChanged =
      nodes.length !== queryElements.length ||
      nodes.some((n, i) => n !== queryElements[i]);
    queryElements = nodes;

    const dataList = nodes.map(extractQueryData);
    reconcileTOC(dataList);

    const container = findScrollContainer(nodes[0]);
    const containerChanged = container !== boundScrollEl;
    bindScrollListener(container);
    if (nodesChanged && !containerChanged) {
      setupIntersectionObserver(container);
    }

    updateHistoryBar();
    updateActiveTurn();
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
    }, 280);
  }

  function handleRouteChange() {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    resetConversationState();
    scheduleSync();
  }

  // ---------- 9. 事件绑定（含事件委托与原生路由监听） ----------

  // 单个委托监听处理全部目录条目点击
  tocListEl.addEventListener("click", (e) => {
    const btn = e.target.closest(".item");
    if (!btn) return;
    const idx = Number(btn.dataset.index);
    if (!Number.isNaN(idx)) jumpToIndex(idx);
  });

  shadow
    .getElementById("toggleTitle")
    .addEventListener("click", toggleCollapse);
  btnToggleEl.addEventListener("click", toggleCollapse);
  btnLoadHistoryEl.addEventListener("click", toggleLoadAllHistory);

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
    if (!container) return;
    if (
      container === document.documentElement ||
      container === document.body ||
      container === document.scrollingElement
    ) {
      window.scrollTo({ top: 0, behavior: "instant" });
    } else {
      container.scrollTo({ top: 0, behavior: "instant" });
    }
  });

  shadow.getElementById("btnBottom").addEventListener("click", () => {
    const container = findScrollContainer(queryElements[0]);
    if (!container) return;
    if (
      container === document.documentElement ||
      container === document.body ||
      container === document.scrollingElement
    ) {
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior: "instant",
      });
    } else {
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

  // 监听用户提问内懒加载图片完成事件，及时刷新缩略图
  document.addEventListener(
    "load",
    (e) => {
      const target = e.target;
      if (
        target instanceof HTMLImageElement &&
        !host.contains(target) &&
        target.closest(QUERY_SELECTORS.join(", "))
      ) {
        scheduleSync();
      }
    },
    true,
  );

  // 监听 DOM 变化
  const domObserver = new MutationObserver((mutations) => {
    if (location.href !== lastUrl) {
      handleRouteChange();
      return;
    }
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

  // 使用原生 Navigation API 替代 setInterval 轮询路由
  if (
    window.navigation &&
    typeof window.navigation.addEventListener === "function"
  ) {
    window.navigation.addEventListener("navigatesuccess", handleRouteChange);
  } else {
    window.addEventListener("popstate", handleRouteChange);
  }

  applyCollapseState();
  syncConversation();
})();
