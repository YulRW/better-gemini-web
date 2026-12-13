(() => {
  "use strict";

  const HOST_ID = "gemini-enhancer-toc-host";
  const STORAGE_KEY_COLLAPSED = "gemini_enhancer_toc_collapsed";

  // 兼容 Gemini 的用户提问节点选择器（按优先级降级）
  const QUERY_SELECTORS = [
    "user-query",
    '[data-test-id="user-query"]',
    ".user-query-container",
  ];

  let queryElements = [];
  let activeIndex = -1;
  let lastSignature = "";
  let boundScrollEl = null;
  let scrollRafId = null;
  let syncTimer = null;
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

      .item-text {
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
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

  function extractQueryText(el) {
    const target =
      el.querySelector(
        '.query-text, .query-text-line, [data-test-id="query-text"]',
      ) || el;
    const clone = target.cloneNode(true);
    clone
      .querySelectorAll(
        '.cdk-visually-hidden, [aria-hidden="true"], button, mat-icon, img',
      )
      .forEach((node) => node.remove());
    const text = (clone.textContent || "").replace(/\s+/g, " ").trim();
    return text || "[图片 / 文件提问]";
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

    target.scrollIntoView({ behavior: "smooth", block: "start" });

    target.classList.remove("gemini-toc-highlight");
    void target.offsetWidth; // 强制重绘以重放动画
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

  function renderTOC() {
    countBadgeEl.textContent = String(queryElements.length);
    tocListEl.innerHTML = "";

    const frag = document.createDocumentFragment();
    queryElements.forEach((el, idx) => {
      const text = extractQueryText(el);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "item";
      btn.title = text;

      const idxSpan = document.createElement("span");
      idxSpan.className = "item-index";
      idxSpan.textContent = `${idx + 1}.`;

      const textSpan = document.createElement("span");
      textSpan.className = "item-text";
      textSpan.textContent = text;

      btn.append(idxSpan, textSpan);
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

    // 用轻量签名比对，避免 Gemini 流式输出回答时频繁重绘目录
    const signature = nodes
      .map((el) => extractQueryText(el).slice(0, 32))
      .join("|");

    if (signature !== lastSignature) {
      lastSignature = signature;
      queryElements = nodes;
      renderTOC();
    }

    bindScrollListener(findScrollContainer(nodes[0]));
  }

  function scheduleSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncConversation, 250);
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
    if (container) container.scrollTo({ top: 0, behavior: "smooth" });
  });

  shadow.getElementById("btnBottom").addEventListener("click", () => {
    const container = findScrollContainer(queryElements[0]);
    if (container)
      container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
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

  // 监听 SPA 路由切换、新消息加载与主题切换
  const domObserver = new MutationObserver(scheduleSync);
  domObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class"],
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
