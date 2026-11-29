"use strict";

const standards = {
  "Sales Floor": [
    "Entrance, layout, fitting rooms & till point",
    "Team deployment & floor readiness",
    "Out-of-lines, stock availability & floor replenishment",
    "Merchandising, fixtures, hangers & departments",
    "Signage, pricing & trade/NLP execution",
    "Housekeeping & floor safety"
  ],
  "Back of House": [
    "Stockroom organisation, walkways & safety",
    "Stock handling, boxes & hanger station",
    "Deliveries, stock-in-transit & lay-bye controls",
    "Damages, write-offs, maintenance & manager admin"
  ],
  "Leadership and Culture": [
    "Lead: Be on the floor & visible",
    "Align: One team, one plan",
    "Recognise & empower on the day",
    "Sustain: Protect team energy"
  ],
  "Previous Actions": [
    "Previous visit actions completed and evidence available"
  ]
};

const PRELOADED_STORES = [
  ["CC22", "Clothing Highveld"],
  ["CC67", "Clothing Middelburg"],
  ["CD19", "Clothing Brooklyn"],
  ["CD92", "Clothing Groblersdal"],
  ["CE16", "Clothing Ben Fleur"],
  ["CE29", "Clothing Queenswood"],
  ["CE47", "Clothing Midwater"],
  ["CE50", "Clothing Waverley Plaza"],
  ["CE58", "Clothing Glenfair Boulevard"],
  ["CH41", "Clothing Bronkhorstspruit"],
  ["CH43", "Clothing Hillcrest Boulevard"],
  ["CH71", "Clothing Saveways Crescent"],
  ["CJ42", "Clothing Silver Water"]
].map(([storeCode, storeName]) => ({ storeCode, storeName, manager: "" }));

const OPERATIONAL_SECTIONS = ["Sales Floor", "Back of House", "Previous Actions"];
const LEADERSHIP_SECTIONS = ["Leadership and Culture"];
const AUDIT_SECTIONS = Object.keys(standards);

const STORAGE_KEYS = {
  actions: "actions",
  visits: "visits",
  draft: "draft",
  settings: "settings"
};

const IDB_CONFIG = {
  name: "pnp_store_visits_db",
  version: 1,
  storeName: "kv"
};

const $ = (selector, root = document) => root.querySelector(selector);
const content = $("#content");
const statusMessage = $("#statusMessage");
const pendingPhotoReads = new Set();

let actionStatusFilter = "All statuses";
let activeTab = "Sales Floor";
let activeStandardIndex = 0;
let autoSaveTimer = null;
const actionFilters = { store: "All stores", status: "All statuses", priority: "All priorities", overdue: false };

const state = {
  visits: [],
  actions: [],
  draft: null,
  settings: {
    areaManager: "Johann Janse van Rensburg",
    reportBrand: "PnP Clothing"
  }
};

let dbInstance = null;

function openIdb() {
  if (dbInstance) return Promise.resolve(dbInstance);
  if (!("indexedDB" in window)) {
    return Promise.reject(new Error("IndexedDB is not supported in this browser."));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_CONFIG.name, IDB_CONFIG.version);
    request.addEventListener("upgradeneeded", () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDB_CONFIG.storeName)) {
        db.createObjectStore(IDB_CONFIG.storeName);
      }
    });
    request.addEventListener("success", () => {
      dbInstance = request.result;
      resolve(dbInstance);
    });
    request.addEventListener("error", () => {
      reject(request.error || new Error("Could not open local database."));
    });
  });
}

function idbGet(key) {
  return openIdb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_CONFIG.storeName, "readonly");
    const store = tx.objectStore(IDB_CONFIG.storeName);
    const req = store.get(key);
    req.addEventListener("success", () => resolve(req.result));
    req.addEventListener("error", () => reject(req.error || new Error(`Failed reading ${key}`)));
  }));
}

function idbSet(key, value) {
  return openIdb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_CONFIG.storeName, "readwrite");
    const store = tx.objectStore(IDB_CONFIG.storeName);
    const req = store.put(value, key);
    req.addEventListener("success", () => resolve());
    req.addEventListener("error", () => reject(req.error || new Error(`Failed saving ${key}`)));
  }));
}

function idbDelete(key) {
  return openIdb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_CONFIG.storeName, "readwrite");
    const store = tx.objectStore(IDB_CONFIG.storeName);
    const req = store.delete(key);
    req.addEventListener("success", () => resolve());
    req.addEventListener("error", () => reject(req.error || new Error(`Failed deleting ${key}`)));
  }));
}

function safeJsonParse(raw, fallback) {
  if (raw === null || raw === undefined || raw === "") return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function createId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  return `visit-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function createDraft() {
  return {
    id: createId(),
    date: new Date().toISOString().slice(0, 10),
    answers: {},
    issues: []
  };
}

function normalizeDraft(rawDraft) {
  if (!rawDraft || typeof rawDraft !== "object") return createDraft();
  const normalizedAnswers = {};
  Object.entries(rawDraft.answers || {}).forEach(([key, ans]) => {
    if (!ans || typeof ans !== "object") return;
    const photos = Array.isArray(ans.photos)
      ? ans.photos.filter(Boolean)
      : (ans.photo ? [ans.photo] : []);
    normalizedAnswers[key] = {
      ...ans,
      photos,
      photo: photos[0] || ""
    };
  });
  const normalizedIssues = (Array.isArray(rawDraft.issues) ? rawDraft.issues : []).map((issue) => {
    const photos = Array.isArray(issue.photos)
      ? issue.photos.filter(Boolean)
      : (issue.imageUrl ? [issue.imageUrl] : []);
    return {
      ...issue,
      photos,
      imageUrl: photos[0] || ""
    };
  });
  return {
    ...createDraft(),
    ...rawDraft,
    answers: normalizedAnswers,
    issues: normalizedIssues
  };
}

async function initStorage() {
  const defaultSettings = {
    areaManager: "Johann Janse van Rensburg",
    reportBrand: "PnP Clothing"
  };

  let migrated = false;
  let lsVisits = null;
  let lsActions = null;
  let lsDraft = null;
  let lsSettings = null;

  try {
    lsVisits = safeJsonParse(localStorage.getItem(STORAGE_KEYS.visits), null);
    lsActions = safeJsonParse(localStorage.getItem(STORAGE_KEYS.actions), null);
    lsDraft = safeJsonParse(localStorage.getItem(STORAGE_KEYS.draft), null);
    lsSettings = safeJsonParse(localStorage.getItem(STORAGE_KEYS.settings), null);
  } catch {
    // Ignore localStorage read issues
  }

  try {
    const [dbVisits, dbActions, dbDraft, dbSettings] = await Promise.all([
      idbGet(STORAGE_KEYS.visits),
      idbGet(STORAGE_KEYS.actions),
      idbGet(STORAGE_KEYS.draft),
      idbGet(STORAGE_KEYS.settings)
    ]);

    state.visits = Array.isArray(dbVisits)
      ? dbVisits
      : (Array.isArray(lsVisits) ? lsVisits : []);
    state.actions = Array.isArray(dbActions)
      ? dbActions
      : (Array.isArray(lsActions) ? lsActions : []);
    state.draft = normalizeDraft(dbDraft || lsDraft);
    state.settings = { ...defaultSettings, ...(lsSettings || {}), ...(dbSettings || {}) };

    if (!Array.isArray(dbVisits) && Array.isArray(lsVisits)) {
      await idbSet(STORAGE_KEYS.visits, state.visits);
      migrated = true;
    }
    if (!Array.isArray(dbActions) && Array.isArray(lsActions)) {
      await idbSet(STORAGE_KEYS.actions, state.actions);
      migrated = true;
    }
    if (!dbDraft && lsDraft) {
      await idbSet(STORAGE_KEYS.draft, state.draft);
      migrated = true;
    }
    if (!dbSettings && lsSettings) {
      await idbSet(STORAGE_KEYS.settings, state.settings);
    }

    if (migrated) {
      try {
        localStorage.removeItem(STORAGE_KEYS.visits);
        localStorage.removeItem(STORAGE_KEYS.actions);
        localStorage.removeItem(STORAGE_KEYS.draft);
      } catch {
        // Ignore cleanup errors
      }
    }
  } catch {
    state.visits = Array.isArray(lsVisits) ? lsVisits : [];
    state.actions = Array.isArray(lsActions) ? lsActions : [];
    state.draft = normalizeDraft(lsDraft);
    state.settings = { ...defaultSettings, ...(lsSettings || {}) };
  }
}

function persistVisits(nextVisits) {
  state.visits = nextVisits;
  return idbSet(STORAGE_KEYS.visits, nextVisits);
}

function persistActions(nextActions) {
  state.actions = nextActions;
  return idbSet(STORAGE_KEYS.actions, nextActions);
}

function persistDraft(nextDraft) {
  state.draft = nextDraft;
  return idbSet(STORAGE_KEYS.draft, nextDraft);
}

function clearPersistedDraft() {
  state.draft = createDraft();
  return idbDelete(STORAGE_KEYS.draft);
}

function persistSettings(nextSettings) {
  state.settings = nextSettings;
  try {
    localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(nextSettings));
  } catch {
    // Ignore localStorage quota
  }
  return idbSet(STORAGE_KEYS.settings, nextSettings).catch(() => {});
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function showStatus(message, isError = false) {
  if (!statusMessage) return;
  statusMessage.textContent = message;
  statusMessage.classList.toggle("error", isError);
  statusMessage.hidden = !message;
}

function actions() {
  return state.actions;
}

function visits() {
  return state.visits;
}

function getDraft() {
  if (!state.draft) state.draft = createDraft();
  return state.draft;
}

function badge() {
  const openCount = actions().filter((action) => action.status !== "Closed").length;
  const el = $("#actionBadge");
  if (el) el.textContent = String(openCount);
}

function toggleSidebar(forceOpen) {
  const sidebar = $("#sidebar");
  const backdrop = $("#sidebarBackdrop");
  const isOpen = typeof forceOpen === "boolean"
    ? forceOpen
    : !sidebar.classList.contains("is-open");
  sidebar.classList.toggle("is-open", isOpen);
  if (backdrop) backdrop.classList.toggle("is-open", isOpen);
  if (backdrop) backdrop.setAttribute("aria-hidden", String(!isOpen));
  $("#menuBtn")?.setAttribute("aria-expanded", String(isOpen));
}

function addDaysToIsoDate(baseIso, days) {
  const start = baseIso ? new Date(`${baseIso}T00:00:00`) : new Date();
  if (Number.isNaN(start.getTime())) return "";
  start.setDate(start.getDate() + days);
  return start.toISOString().slice(0, 10);
}

function getKnownStores() {
  const map = new Map(PRELOADED_STORES.map((store) => [store.storeCode.toLowerCase(), { ...store }]));
  visits().forEach((item) => {
    const storeCode = (item.storeCode || "").trim();
    const storeName = (item.storeName || "").trim();
    const codeKey = storeCode.toLowerCase();
    const nameKey = storeName.toLowerCase();
    const existing = codeKey && map.has(codeKey)
      ? [codeKey, map.get(codeKey)]
      : [...map.entries()].find(([, store]) => store.storeName.trim().toLowerCase() === nameKey);
    if (existing) {
      const [key, store] = existing;
      map.set(key, { ...store, manager: store.manager || item.manager || "" });
      return;
    }
    const key = codeKey || nameKey;
    if (!key) return;
    map.set(key, {
      storeName,
      storeCode,
      manager: item.manager || ""
    });
  });
  return [...map.values()];
}

function go(page) {
  const pages = {
    dashboard: ["Dashboard", "Store standards, actions and visit follow-up.", dashboard],
    visit: ["Store Visit Audit - Data Capture", "Complete the audit, capture findings and generate a professional report.", visit],
    actions: ["Action Tracker", "Track owners, due dates and follow-up status.", actionPage],
    history: ["Visit History", "Review completed store visits.", history],
    reports: ["Reports", "Open and download completed visit reports.", reports],
    stores: ["Store List", "Stores are collected from your completed visits.", stores],
    settings: ["Settings", "Manage defaults and device backups for your visit reports.", settings]
  };
  const pageInfo = pages[page] || pages.dashboard;
  document.body.classList.toggle("visit-mode", page === "visit");
  document.querySelectorAll("nav button[data-page]").forEach((button) => {
    button.classList.toggle("active", button.dataset.page === page);
  });
  $("#pageTitle").textContent = pageInfo[0];
  $("#pageSub").textContent = pageInfo[1];
  pageInfo[2]();
  toggleSidebar(false);
  showStatus("");
}

function visitTable(items) {
  return `<div class="tableWrap"><table>
    <thead><tr><th>Store</th><th>Date</th><th>Type</th><th>Operational</th><th>Leadership</th><th></th></tr></thead>
    <tbody>${items.map((item) => `<tr>
      <td>${escapeHtml(item.storeName)} (${escapeHtml(item.storeCode)})</td>
      <td>${escapeHtml(item.date)}</td>
      <td>${escapeHtml(item.visitType || "Store audit")}</td>
      <td>${Number(item.operational || 0)}%</td>
      <td>${Number(item.leadership || 0)}%</td>
      <td><button class="secondary" data-open-report="${escapeHtml(item.id)}">Open report</button></td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}

function dashboard() {
  const allActions = actions();
  const allVisits = visits();
  const openActions = allActions.filter((action) => action.status !== "Closed");
  const today = new Date().toISOString().slice(0, 10);
  const overdue = openActions.filter((action) => action.dueDate && action.dueDate < today);
  const currentMonth = today.slice(0, 7);
  const metrics = [
    ["Open Actions", openActions.length],
    ["Overdue Actions", overdue.length],
    ["Visits This Month", allVisits.filter((item) => item.date?.slice(0, 7) === currentMonth).length],
    ["Awaiting Verification", allActions.filter((action) => action.status === "Awaiting Verification").length]
  ];
  content.innerHTML = `<div class="grid">${metrics.map(([label, value]) => `
    <div class="card metric"><small>${label}</small><strong>${value}</strong></div>`).join("")}
  </div><div class="split">
    <div class="card"><div class="sectionTitle"><h2>Recent Visits</h2><button class="secondary" data-page="history">View history</button></div>
      ${allVisits.length ? visitTable(allVisits.slice(-5).reverse()) : '<div class="empty">No visits yet. Start your first store visit.</div>'}
    </div>
    <div class="card"><div class="sectionTitle"><h2>Priority Actions</h2><button class="secondary" data-page="actions">View actions</button></div>
      ${openActions.length ? openActions.slice(0, 6).map((action) => `<p class="priorityItem">
        <span class="pill ${["High", "Critical"].includes(action.priority) ? "open" : "amber"}">${escapeHtml(action.priority || "Medium")}</span>
        <b>${escapeHtml(action.store)}</b><br><small>${escapeHtml(action.action || action.issue)}</small>
      </p>`).join("") : '<div class="empty">No open actions.</div>'}
    </div>
  </div>`;
}

function visit() {
  const currentDraft = getDraft();
  const savedSettings = getSettings();
  const knownStores = getKnownStores();
  const draftStoreCode = (currentDraft.storeCode || "").trim().toLowerCase();
  const draftStoreName = (currentDraft.storeName || "").trim().toLowerCase();
  const savedStoreIndex = knownStores.findIndex((store) => draftStoreCode
    ? store.storeCode.trim().toLowerCase() === draftStoreCode
    : draftStoreName && store.storeName.trim().toLowerCase() === draftStoreName);
  const savedStore = savedStoreIndex >= 0 ? knownStores[savedStoreIndex] : null;
  const selectedStore = savedStoreIndex >= 0
    ? String(savedStoreIndex)
    : (draftStoreName || draftStoreCode || !knownStores.length ? "new" : "");
  content.innerHTML = `<div class="visitToolbar">
    <div class="visitToolbarCopy"><span class="stepBadge">1</span><div>
      <h2>Store Visit Audit - Data Capture</h2>
      <p>Complete the audit, capture findings and generate a professional report.</p>
    </div></div>
    <div class="visitToolbarActions">
      <button class="secondary" data-save-draft>Save Draft</button>
      <button class="secondary" data-preview-draft>Preview Report</button>
      <button class="primary" data-complete-visit>Generate Report</button>
    </div>
  </div>
  <div class="card visitDetailsCard">
    <div class="sectionTitle"><h2>Visit Details</h2><span class="pill amber" id="draftStatusPill">Draft · Auto-saved</span></div>
    <div class="formGrid visitDetailsGrid">
      <div class="field"><label for="storeSelect">SELECT STORE *</label><select id="storeSelect">
        <option value="" ${selectedStore === "" ? "selected" : ""}>Select a saved store</option>
        ${knownStores.map((store, index) => `<option value="${index}" ${selectedStore === String(index) ? "selected" : ""}>${escapeHtml(store.storeName)} (${escapeHtml(store.storeCode || "No code")})</option>`).join("")}
        <option value="new" ${selectedStore === "new" ? "selected" : ""}>+ Add a new store</option>
      </select></div>
      <div class="field" id="storeNameField" ${selectedStore === "new" ? "" : "hidden"}><label for="storeName">STORE NAME *</label><input id="storeName" value="${escapeHtml(savedStore?.storeName || currentDraft.storeName)}" placeholder="Store name"></div>
      <div class="field" id="storeCodeField" ${selectedStore === "new" ? "" : "hidden"}><label for="storeCode">STORE CODE *</label><input id="storeCode" value="${escapeHtml(savedStore?.storeCode || currentDraft.storeCode)}" placeholder="Store code"></div>
      <div class="field"><label for="manager">STORE MANAGER</label><input id="manager" value="${escapeHtml(currentDraft.manager || savedStore?.manager)}" placeholder="Store manager"></div>
      <div class="field"><label for="areaManager">AREA MANAGER</label><input id="areaManager" value="${escapeHtml(currentDraft.areaManager || savedSettings.areaManager)}"></div>
      <div class="field"><label for="visitDate">VISIT DATE *</label><input id="visitDate" type="date" value="${escapeHtml(currentDraft.date)}"></div>
      <div class="field"><label for="visitType">VISIT TYPE</label><select id="visitType">
        ${["Routine visit", "Follow-up visit", "Peak trade visit", "Stocktake follow-up", "Regional action follow-up"].map((type) =>
    `<option ${currentDraft.visitType === type ? "selected" : ""}>${type}</option>`).join("")}
      </select></div>
      <div class="field visitNotesField"><label for="focus">STORE BRIEFING &amp; MANAGEMENT FOCUS (OPTIONAL)</label>
        <textarea id="focus" rows="2" placeholder="Key store focus, deadlines and required proof (e.g. photos by EOD)">${escapeHtml(currentDraft.focus)}</textarea>
      </div>
    </div>
  </div>
  <div id="audit" class="auditWorkspace"></div>
  <div class="workspacePanels">${renderActionPanel()}${renderHistoryPanel()}</div>
  ${renderReportPreview()}`;
  renderAudit();
}

function getIssuePhotos(issue) {
  if (Array.isArray(issue.photos) && issue.photos.length) return issue.photos;
  return issue.imageUrl ? [issue.imageUrl] : [];
}

function getAnswerPhotos(answer) {
  if (!answer) return [];
  if (Array.isArray(answer.photos) && answer.photos.length) return answer.photos;
  return answer.photo ? [answer.photo] : [];
}

function resolveStandardLabel(key) {
  const section = key.split("-").slice(0, -1).join("-");
  const index = Number(key.split("-").at(-1));
  const title = standards[section]?.[index] || key;
  return { section, index, title, fullTitle: `${section}: ${title}` };
}

function renderIssueCards(issues) {
  if (!issues.length) return '<div class="empty">No issues added. Add a note or photo above.</div>';
  return issues.map((issue) => {
    const photos = getIssuePhotos(issue);
    return `<article class="issueCard">
      ${photos.length
    ? `<img class="issueImage" src="${photos[0]}" alt="Photo attached to issue">`
    : '<div class="issueImage issuePlaceholder" aria-hidden="true">!</div>'}
      <div class="issueCopy"><strong>${escapeHtml(issue.comment || "Photo added; no comment.")}</strong>
        <small>${escapeHtml(new Date(issue.createdAt).toLocaleString())}${photos.length > 1 ? ` · ${photos.length} photos` : ""}</small>
      </div>
      <button class="danger" type="button" data-remove-issue="${escapeHtml(issue.id)}" aria-label="Remove issue">Remove</button>
    </article>`;
  }).join("");
}

function getFlaggedStandards(answers = getDraft().answers) {
  return Object.entries(answers)
    .filter(([, answer]) => ["Action Required", "Partially Compliant"].includes(answer?.result))
    .map(([key, answer]) => {
      const { section, index, title } = resolveStandardLabel(key);
      const photos = getAnswerPhotos(answer);
      return {
        key,
        section,
        index,
        title,
        result: answer.result,
        observation: answer.observation || "",
        action: answer.action || "",
        owner: answer.owner || "Store Manager",
        priority: answer.priority || "Medium",
        dueDate: answer.dueDate || "",
        hasPhoto: photos.length > 0
      };
    });
}

function renderAudit() {
  const currentDraft = getDraft();
  const audit = $("#audit");
  const summaryBadgeCount = getFlaggedStandards(currentDraft.answers).length + (currentDraft.issues?.length || 0);
  const tabs = [
    ...Object.entries(standards).map(([name, items]) => [name, items.length]),
    ["Summary", summaryBadgeCount]
  ];
  audit.innerHTML = `<div class="auditTabs" role="tablist">
    ${tabs.map(([name, count]) => `<button role="tab" class="${activeTab === name ? "active" : ""}" aria-selected="${activeTab === name}"
      data-audit-tab="${escapeHtml(name)}">${escapeHtml(name)} <span>${count}</span></button>`).join("")}
  </div>
  ${activeTab === "Summary" ? renderAuditSummary() : renderStandardWorkspace(activeTab)}`;
}

function renderStandardWorkspace(section) {
  const currentDraft = getDraft();
  const items = standards[section];
  if (!items) return "";
  activeStandardIndex = Math.min(activeStandardIndex, items.length - 1);
  const selectedKey = `${section}-${activeStandardIndex}`;
  const selected = currentDraft.answers[selectedKey] || {};
  const selectedPhotos = getAnswerPhotos(selected);
  const list = items.map((item, index) => {
    const answer = currentDraft.answers[`${section}-${index}`] || {};
    const color = answer.result === "Compliant" ? "green" :
      answer.result === "Action Required" ? "red" :
        answer.result === "Partially Compliant" ? "amber" : "muted";
    return `<button class="standardNavItem ${index === activeStandardIndex ? "active" : ""}" data-standard-index="${index}">
      <span class="standardNumber">${index + 1}</span><span>${escapeHtml(item)}</span><i class="statusDot ${color}"></i>
    </button>`;
  }).join("");
  const resultOptions = ["Compliant", "Partially Compliant", "Action Required", "Not Observed", "Not Applicable"];
  const primaryResults = ["Compliant", "Partially Compliant", "Action Required"];
  const isLastStandard = activeStandardIndex === items.length - 1;
  const hasNextSection = AUDIT_SECTIONS.indexOf(section) < AUDIT_SECTIONS.length - 1;
  const nextButtonLabel = isLastStandard
    ? hasNextSection ? "Next section" : "View summary"
    : "Next standard";
  return `<div class="auditPanel">
    <aside class="standardNav"><h2>${escapeHtml(section)} Standards</h2>${list}</aside>
    <section class="standardEditor">
      <div class="standardEditorHeading"><div><p class="eyebrow">${escapeHtml(section)}</p>
        <h2>${activeStandardIndex + 1}. ${escapeHtml(items[activeStandardIndex])}</h2>
        <p>Check that the standard is in place, open and customer-ready.</p>
      </div><span class="standardCount">${activeStandardIndex + 1} / ${items.length}</span></div>
      <fieldset class="resultField"><legend>Result *</legend><div class="resultOptions">
        ${resultOptions.map((result) => `<button type="button" class="resultOption ${primaryResults.includes(result) ? "primaryResult" : "secondaryResult"} ${selected.result === result ? `selected ${statusClass(result)}` : ""}"
          data-result-key="${escapeHtml(selectedKey)}" data-result-value="${escapeHtml(result)}">${escapeHtml(result)}</button>`).join("")}
      </div></fieldset>
      <div class="standardEvidence">
        <div class="field"><label for="observation-${safe(selectedKey)}">OBSERVATION / COMMENT</label>
          <textarea id="observation-${safe(selectedKey)}" data-f="observation" rows="3" placeholder="Describe what you observed (e.g. out-of-line departments, missing signage, BOH gaps)">${escapeHtml(selected.observation)}</textarea>
        </div>
        <div class="field"><label>PHOTOS (OPTIONAL)</label>
          <label class="photoUpload"><input type="file" data-photo-key="${escapeHtml(selectedKey)}" accept="image/*" multiple>
            <span>Upload or take photos</span></label>
          <div class="photoPreviewList">
            ${selectedPhotos.map((src) => `<img class="photoPreview" src="${src}" alt="Evidence photo">`).join("")}
          </div>
        </div>
      </div>
      <div class="correctionPanel ${["Partially Compliant", "Action Required"].includes(selected.result) ? "show" : ""}">
        <h3>If action is required or partially compliant</h3>
        <div class="issueGrid">
          <div class="field"><label>REQUIRED ACTION</label><input data-f="action" value="${escapeHtml(selected.action)}" placeholder="Enter corrective action"></div>
          <div class="field"><label>OWNER</label><input data-f="owner" value="${escapeHtml(selected.owner || "Store Manager")}"></div>
          <div class="field"><label>PRIORITY</label><select data-f="priority">
            ${["Medium", "Low", "High", "Critical"].map((priority) => `<option ${selected.priority === priority || (!selected.priority && priority === "Medium") ? "selected" : ""}>${priority}</option>`).join("")}
          </select></div>
          <div class="field"><label>DUE DATE</label><input data-f="dueDate" type="date" value="${escapeHtml(selected.dueDate)}"></div>
        </div>
      </div>
      <div class="standardPager">
        <button class="secondary" data-standard-prev ${activeStandardIndex === 0 ? "disabled" : ""}>Previous</button>
        <button class="secondary" data-standard-next>${nextButtonLabel}</button>
      </div>
    </section>
  </div>`;
}

function sectionScore(section, answers = getDraft().answers) {
  const keys = standards[section].map((_, index) => `${section}-${index}`);
  return score(keys, answers);
}

function renderAuditSummary() {
  const currentDraft = getDraft();
  const allStandardKeys = Object.entries(standards)
    .flatMap(([section, items]) => items.map((_, index) => `${section}-${index}`));
  const totalStandards = allStandardKeys.length;
  const ratedCount = allStandardKeys.filter((key) => Boolean(currentDraft.answers[key]?.result)).length;
  const flagged = getFlaggedStandards(currentDraft.answers);
  const opScore = operationalScore(currentDraft.answers);
  const leadScore = leadershipScore(currentDraft.answers);

  const sectionBreakdown = Object.entries(standards).map(([section, items]) => {
    const sectionKeys = items.map((_, index) => `${section}-${index}`);
    const completed = sectionKeys.filter((key) => Boolean(currentDraft.answers[key]?.result)).length;
    const scoredCount = sectionKeys.filter((key) =>
      ["Compliant", "Partially Compliant", "Action Required"].includes(currentDraft.answers[key]?.result)
    ).length;
    const pct = sectionScore(section, currentDraft.answers);
    const actionCount = sectionKeys.filter((key) =>
      ["Action Required", "Partially Compliant"].includes(currentDraft.answers[key]?.result)
    ).length;
    const scorePillClass = !scoredCount ? "neutral" : pct >= 80 ? "closed" : pct >= 60 ? "amber" : "open";
    return `<div class="summarySectionRow">
      <div><strong>${escapeHtml(section)}</strong><small>${completed} / ${items.length} rated</small></div>
      <div class="summarySectionPills">
        <span class="pill ${scorePillClass}">${scoredCount ? `${pct}% score` : "Unscored"}</span>
        <span class="pill ${actionCount ? "open" : "neutral"}">${actionCount} flagged</span>
      </div>
    </div>`;
  }).join("");

  const flaggedHtml = flagged.length
    ? flagged.map((item) => `<article class="summaryFlaggedItem">
        <div>
          <span class="pill ${statusClass(item.result)}">${escapeHtml(item.result)}</span>
          <strong>${escapeHtml(item.section)} — ${item.index + 1}. ${escapeHtml(item.title)}</strong>
          ${item.observation ? `<p class="muted">${escapeHtml(item.observation)}</p>` : ""}
          <small>Action: ${escapeHtml(item.action || "Corrective action needed")} · Owner: ${escapeHtml(item.owner)}${item.dueDate ? ` · Due: ${escapeHtml(item.dueDate)}` : ""}${item.hasPhoto ? " · Photo attached" : ""}</small>
        </div>
        <button class="secondary" type="button" data-jump-section="${escapeHtml(item.section)}" data-jump-index="${item.index}">Review</button>
      </article>`).join("")
    : '<div class="empty">No standards marked Action Required or Partially Compliant yet.</div>';

  return `<div class="summaryWorkspace">
    <section class="card summaryChecklist">
      <div class="sectionTitle">
        <div><h2>Visit Results Roll-Up</h2><p class="muted">Live ratings and follow-ups from your audit tabs.</p></div>
        <span class="pill amber">${ratedCount} / ${totalStandards} rated</span>
      </div>
      <div class="summaryStatsGrid">
        <div class="metric"><small>OPERATIONAL</small><strong>${opScore}%</strong></div>
        <div class="metric"><small>LEADERSHIP</small><strong>${leadScore}%</strong></div>
        <div class="metric"><small>FLAGGED ITEMS</small><strong>${flagged.length}</strong></div>
        <div class="metric"><small>VISIT ISSUES</small><strong>${currentDraft.issues.length}</strong></div>
      </div>
      <div class="summarySectionList">${sectionBreakdown}</div>
      <div class="summaryFlaggedBlock">
        <h3>Action Required &amp; Partially Compliant (${flagged.length})</h3>
        <div class="summaryFlaggedList">${flaggedHtml}</div>
      </div>
    </section>
    <section class="card summaryIssues">
      <div class="sectionTitle"><h2>Issues &amp; Notes</h2>
        <span class="pill amber">${currentDraft.issues.length} ${currentDraft.issues.length === 1 ? "issue" : "issues"}</span></div>
      <p class="muted">Add an issue note, photos, or both. Issues are added to the Action Tracker when the visit is completed.</p>
      <form id="issueForm" class="issueForm">
        <div class="field"><label for="issueComment">ISSUE NOTE</label><textarea id="issueComment" rows="2" placeholder="What needs follow-up?"></textarea></div>
        <div class="field"><label for="issuePhoto">PHOTOS</label><input id="issuePhoto" type="file" accept="image/*" multiple></div>
        <button class="secondary" type="submit">+ Add Issue</button>
      </form>
      <div class="issueList" id="issueList">${renderIssueCards(currentDraft.issues)}</div>
    </section>
  </div>`;
}

function statusClass(result) {
  return result === "Compliant" ? "compliant" :
    result === "Partially Compliant" ? "partial" :
      result === "Action Required" ? "required" : "neutral";
}

function renderActionPanel() {
  const currentDraft = getDraft();
  const allActions = actions();
  const openActions = allActions.filter((action) => action.status !== "Closed");
  const today = new Date().toISOString().slice(0, 10);
  const overdue = openActions.filter((action) => action.dueDate && action.dueDate < today);
  const filtered = allActions.filter((action) =>
    (actionFilters.store === "All stores" || action.store?.startsWith(actionFilters.store)) &&
    (actionFilters.status === "All statuses" || action.status === actionFilters.status) &&
    (actionFilters.priority === "All priorities" || action.priority === actionFilters.priority) &&
    (!actionFilters.overdue || (action.dueDate && action.dueDate < today && action.status !== "Closed"))
  );
  const storesList = [...new Set(allActions.map((action) => action.store).filter(Boolean))];
  const metrics = [
    ["Open actions", openActions.length, "blue"],
    ["Overdue actions", overdue.length, "red"],
    ["Awaiting verification", allActions.filter((action) => action.status === "Awaiting Verification").length, "blue"],
    ["Closed this month", allActions.filter((action) => action.status === "Closed").length, "green"],
    ["High priority", openActions.filter((action) => ["High", "Critical"].includes(action.priority)).length, "red"]
  ];
  return `<section class="card workspaceCard actionWorkspace">
    <div class="panelHeading"><div><span class="stepBadge">2</span><div><h2>Action Tracker</h2><p>All actions from store visits in one place.</p></div></div>
      <button class="primary" data-toggle-action-form>+ Add Action</button>
    </div>
    <form class="addActionForm" id="addActionForm" hidden>
      <div class="formGrid">
        <div class="field"><label>STORE</label><input name="store" value="${escapeHtml(currentDraft.storeName && currentDraft.storeCode ? `${currentDraft.storeCode} ${currentDraft.storeName}` : "")}" required></div>
        <div class="field"><label>AREA</label><input name="area" value="Sales Floor" required></div>
        <div class="field"><label>ISSUE</label><input name="issue" required></div>
        <div class="field"><label>REQUIRED ACTION</label><input name="action" required></div>
        <div class="field"><label>OWNER</label><input name="owner" value="Store Manager"></div>
        <div class="field"><label>PRIORITY</label><select name="priority"><option>Medium</option><option>Low</option><option>High</option><option>Critical</option></select></div>
        <div class="field"><label>DUE DATE</label><input name="dueDate" type="date" value="${addDaysToIsoDate(currentDraft.date, 7)}"></div>
      </div>
      <button class="primary" type="submit">Save Action</button>
    </form>
    <div class="actionFilters">
      <select data-action-filter="store"><option>All stores</option>${storesList.map((store) => `<option ${actionFilters.store === store ? "selected" : ""}>${escapeHtml(store)}</option>`).join("")}</select>
      <select data-action-filter="status">${["All statuses", "Open", "In Progress", "Awaiting Verification", "Closed"].map((status) => `<option ${actionFilters.status === status ? "selected" : ""}>${status}</option>`).join("")}</select>
      <select data-action-filter="priority">${["All priorities", "Low", "Medium", "High", "Critical"].map((priority) => `<option ${actionFilters.priority === priority ? "selected" : ""}>${priority}</option>`).join("")}</select>
      <label class="overdueToggle"><input type="checkbox" data-action-overdue ${actionFilters.overdue ? "checked" : ""}> Overdue only</label>
    </div>
    <div class="actionMetrics">${metrics.map(([label, count, color]) => `<div class="actionMetric ${color}"><strong>${count}</strong><span>${label}</span></div>`).join("")}</div>
    ${filtered.length ? `<div class="tableWrap"><table class="denseTable"><thead><tr><th>#</th><th>Store</th><th>Area</th><th>Issue</th><th>Owner</th><th>Priority</th><th>Due Date</th><th>Status</th><th>Days Overdue</th><th>Photo</th></tr></thead>
      <tbody>${filtered.map((action, index) => `<tr><td>${index + 1}</td><td>${escapeHtml(action.store)}</td><td>${escapeHtml(action.area)}</td><td>${escapeHtml(action.issue)}</td>
        <td>${escapeHtml(action.owner)}</td><td>${escapeHtml(action.priority || "Medium")}</td><td>${escapeHtml(action.dueDate || "-")}</td>
        <td><select data-action-status="${escapeHtml(action.id)}">${["Open", "In Progress", "Awaiting Verification", "Closed"].map((status) => `<option ${action.status === status ? "selected" : ""}>${status}</option>`).join("")}</select></td>
        <td>${action.dueDate && action.dueDate < today && action.status !== "Closed" ? Math.floor((Date.now() - new Date(`${action.dueDate}T00:00:00`).getTime()) / 86400000) : 0}</td>
        <td>${action.photo ? `<img class="actionPhoto" src="${action.photo}" alt="Action photo">` : "-"}</td></tr>`).join("")}</tbody>
      </table></div>` : '<div class="empty">No actions match these filters.</div>'}
  </section>`;
}

function renderHistoryPanel() {
  const allVisits = visits().slice().reverse().slice(0, 6);
  return `<section class="card workspaceCard historyWorkspace">
    <div class="panelHeading"><div><span class="stepBadge">3</span><div><h2>Visit History</h2><p>View past visits, scores and follow-up actions.</p></div></div>
      <button class="secondary" data-page="history">View all</button>
    </div>
    ${allVisits.length ? `<div class="tableWrap"><table class="denseTable historyTable">
      <thead><tr><th>Date</th><th>Store</th><th>Type</th><th>Operational</th><th>Leadership</th><th>Actions</th><th>Report</th></tr></thead>
      <tbody>${allVisits.map((item) => `<tr><td>${escapeHtml(item.date)}</td><td>${escapeHtml(item.storeCode)}</td><td>${escapeHtml(item.visitType || "Routine")}</td>
        <td>${Number(item.operational || 0)}%</td><td>${Number(item.leadership || 0)}%</td><td>${(item.issues || []).length}</td>
        <td><button class="textButton" data-open-report="${escapeHtml(item.id)}">View</button></td></tr>`).join("")}</tbody>
    </table></div>` : '<div class="empty">Completed visits will appear here.</div>'}
  </section>`;
}

function renderReportPreview() {
  const latest = visits().slice(-1)[0];
  if (!latest) return `<section class="card reportPreviewSection">
    <div class="panelHeading"><div><span class="stepBadge">4</span><div><h2>Example PDF Report - Store Visit Report (Preview)</h2><p>Reports include the summary, findings, actions and photo evidence.</p></div></div></div>
    <div class="empty">Complete a visit to see its report preview here.</div>
  </section>`;
  const findings = Object.entries(latest.answers || {}).filter(([, answer]) => answer.result);
  const issueCards = (section) => findings.filter(([key]) => key.startsWith(section)).slice(0, 3).map(([key, answer]) => {
    const photos = getAnswerPhotos(answer);
    const { title } = resolveStandardLabel(key);
    return `
      <div class="previewFinding"><b>${escapeHtml(title)}</b>
        <span class="pill ${statusClass(answer.result)}">${escapeHtml(answer.result)}</span>
        ${answer.observation ? `<small>${escapeHtml(answer.observation)}</small>` : ""}
        ${photos[0] ? `<img src="${photos[0]}" alt="Finding photo">` : ""}
      </div>`;
  }).join("") || '<p class="muted">No findings in this section.</p>';
  return `<section class="card reportPreviewSection">
    <div class="panelHeading"><div><span class="stepBadge">4</span><div><h2>Example PDF Report - Store Visit Report (Preview)</h2><p>Latest completed visit · ${escapeHtml(latest.storeName)} (${escapeHtml(latest.storeCode)})</p></div></div>
      <button class="secondary" data-open-report="${escapeHtml(latest.id)}">Open full report</button></div>
    <div class="pdfPreviewGrid">
      <article class="pdfPage"><div class="pdfBrand">PnP <span>Clothing</span></div><h3>Store Visit Report</h3>
        <p>${escapeHtml(latest.storeName)} (${escapeHtml(latest.storeCode)})</p><p>${escapeHtml(latest.date)}</p>
        <div class="previewScores"><b>Operational ${Number(latest.operational || 0)}%</b><b>Leadership ${Number(latest.leadership || 0)}%</b></div>
        <h4>Visit Summary</h4><p>Store manager: ${escapeHtml(latest.manager || "Not recorded")}</p>
        <p>Area manager: ${escapeHtml(latest.areaManager || "Not recorded")}</p><small>Page 1 · Summary and scores</small>
      </article>
      <article class="pdfPage"><div class="pdfBrand">PnP <span>Clothing</span></div><h3>Sales Floor Findings</h3>
        ${issueCards("Sales Floor")}<small>Page 2 · Sales floor findings</small>
      </article>
      <article class="pdfPage"><div class="pdfBrand">PnP <span>Clothing</span></div><h3>Leadership &amp; Back of House</h3>
        ${issueCards("Leadership and Culture")}${issueCards("Back of House")}<h4>Visit Issues</h4><p>${(latest.issues || []).length} issue(s) recorded</p><small>Page 3 · Follow-up and evidence</small>
      </article>
    </div>
  </section>`;
}

function safe(value) {
  return value.replaceAll(" ", "_");
}

function trackPhotoRead(promise) {
  pendingPhotoReads.add(promise);
  promise.then(
    () => pendingPhotoReads.delete(promise),
    () => pendingPhotoReads.delete(promise)
  );
  return promise;
}

function collectVisit() {
  const currentDraft = getDraft();
  const storeNameEl = $("#storeName");
  const storeCodeEl = $("#storeCode");
  if (storeNameEl) currentDraft.storeName = storeNameEl.value.trim();
  if (storeCodeEl) currentDraft.storeCode = storeCodeEl.value.trim();
  const managerEl = $("#manager");
  const areaManagerEl = $("#areaManager");
  const visitDateEl = $("#visitDate");
  const visitTypeEl = $("#visitType");
  const focusEl = $("#focus");
  if (managerEl) currentDraft.manager = managerEl.value.trim();
  if (areaManagerEl) currentDraft.areaManager = areaManagerEl.value.trim();
  if (visitDateEl) currentDraft.date = visitDateEl.value;
  if (visitTypeEl) currentDraft.visitType = visitTypeEl.value;
  if (focusEl) currentDraft.focus = focusEl.value.trim();
  const activeKey = `${activeTab}-${activeStandardIndex}`;
  const activeAnswer = currentDraft.answers[activeKey];
  if (activeAnswer) {
    document.querySelectorAll("#audit [data-f]").forEach((field) => {
      activeAnswer[field.dataset.f] = field.value;
    });
  }
  return currentDraft;
}

async function quietAutoSave() {
  try {
    const currentDraft = collectVisit();
    await persistDraft(currentDraft);
    const pill = $("#draftStatusPill");
    if (pill) pill.textContent = `Draft · Saved ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  } catch {
    // Ignore background storage issues until explicit save
  }
}

function scheduleAutoSave() {
  window.clearTimeout(autoSaveTimer);
  autoSaveTimer = window.setTimeout(() => {
    quietAutoSave();
  }, 450);
}

function compressPhoto(file) {
  if (!file || !file.type.startsWith("image/")) {
    return Promise.reject(new Error("Choose a valid image file."));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("error", () => reject(new Error("The selected photo could not be read. Try another image.")));
    reader.addEventListener("load", () => {
      if (typeof reader.result !== "string") {
        reject(new Error("The selected photo could not be read. Try another image."));
        return;
      }
      const image = new Image();
      image.addEventListener("error", () => reject(new Error("The selected photo could not be prepared.")));
      image.addEventListener("load", () => {
        const maxDimension = 1024;
        const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext("2d");
        if (!context) {
          reject(new Error("The selected photo could not be prepared."));
          return;
        }
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.72));
      });
      image.src = reader.result;
    });
    reader.readAsDataURL(file);
  });
}

async function saveDraft() {
  try {
    await Promise.all([...pendingPhotoReads]);
    const currentDraft = collectVisit();
    await persistDraft(currentDraft);
    const pill = $("#draftStatusPill");
    if (pill) pill.textContent = `Draft · Saved ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    showStatus("Draft saved on this device.");
  } catch (error) {
    showStatus(error.message || "The draft could not be saved. Check available device storage.", true);
  }
}

function score(keys, answers = getDraft().answers) {
  let points = 0;
  let count = 0;
  keys.forEach((key) => {
    const result = answers[key]?.result;
    if (result === "Compliant") {
      points += 1;
      count += 1;
    } else if (result === "Partially Compliant") {
      points += 0.5;
      count += 1;
    } else if (result === "Action Required") {
      count += 1;
    }
  });
  return count ? Math.round((points / count) * 100) : 0;
}

function operationalScore(answers = getDraft().answers) {
  const keys = OPERATIONAL_SECTIONS
    .flatMap((section) => standards[section].map((_, index) => `${section}-${index}`));
  return score(keys, answers);
}

function leadershipScore(answers = getDraft().answers) {
  const keys = LEADERSHIP_SECTIONS
    .flatMap((section) => standards[section].map((_, index) => `${section}-${index}`));
  return score(keys, answers);
}

function buildActions(completedDraft = getDraft()) {
  const newActions = [];
  Object.entries(completedDraft.answers || {}).forEach(([key, answer]) => {
    if (!["Partially Compliant", "Action Required"].includes(answer.result)) return;
    const photos = getAnswerPhotos(answer);
    const { section, fullTitle } = resolveStandardLabel(key);
    newActions.push({
      id: `${completedDraft.id}-standard-${safe(key)}`,
      visitId: completedDraft.id,
      store: `${completedDraft.storeName} ${completedDraft.storeCode}`,
      area: section,
      issue: answer.observation || fullTitle,
      action: answer.action || "Correct standard",
      owner: answer.owner || "Store Manager",
      priority: answer.priority || "Medium",
      dueDate: answer.dueDate || addDaysToIsoDate(completedDraft.date, 7),
      photo: photos[0] || "",
      photos,
      status: "Open"
    });
  });
  (completedDraft.issues || []).forEach((issue) => {
    const photos = getIssuePhotos(issue);
    newActions.push({
      id: `${completedDraft.id}-issue-${issue.id}`,
      visitId: completedDraft.id,
      store: `${completedDraft.storeName} ${completedDraft.storeCode}`,
      area: "Visit Issue",
      issue: issue.comment || "Photo added; no comment.",
      action: "Review and resolve the visit issue",
      owner: "Store Manager",
      priority: "Medium",
      dueDate: addDaysToIsoDate(completedDraft.date, 7),
      photo: photos[0] || "",
      photos,
      status: "Open"
    });
  });
  return newActions;
}

async function completeVisit() {
  try {
    await Promise.all([...pendingPhotoReads]);
    const currentDraft = collectVisit();
    if (!currentDraft.storeName || !currentDraft.storeCode) {
      showStatus("Store name and store code are required before completing a visit.", true);
      $("#storeName")?.focus();
      return;
    }
    const completed = {
      ...currentDraft,
      operational: operationalScore(currentDraft.answers),
      leadership: leadershipScore(currentDraft.answers),
      completedAt: new Date().toISOString()
    };
    const savedVisits = [...visits()];
    const visitIndex = savedVisits.findIndex((item) => item.id === completed.id);
    if (visitIndex >= 0) savedVisits[visitIndex] = completed;
    else savedVisits.push(completed);

    const savedActions = [...actions()];
    const actionIds = new Set(savedActions.map((action) => action.id));
    buildActions(completed).forEach((action) => {
      if (!actionIds.has(action.id)) savedActions.push(action);
    });

    await persistVisits(savedVisits);
    await persistActions(savedActions);
    await clearPersistedDraft();

    badge();
    activeTab = "Sales Floor";
    activeStandardIndex = 0;
    showReport(completed);
    try {
      await downloadReport(completed);
      showStatus("Report generated and downloaded. Use Print / Save PDF if it did not download automatically.");
    } catch (error) {
      showStatus(error.message || "The visit was saved, but its PDF could not be generated. Use Print / Save PDF to try again.", true);
    }
  } catch (error) {
    showStatus(error.message || "The visit could not be saved. Check available device storage and try again.", true);
  }
}

function actionPage() {
  const allActions = actions();
  const filtered = actionStatusFilter === "All statuses"
    ? allActions
    : allActions.filter((action) => action.status === actionStatusFilter);
  content.innerHTML = `<div class="card">
    <div class="toolbar"><label for="statusFilter">STATUS</label><select id="statusFilter">
      ${["All statuses", "Open", "In Progress", "Awaiting Verification", "Closed"].map((status) =>
    `<option ${actionStatusFilter === status ? "selected" : ""}>${status}</option>`).join("")}
    </select></div>
    ${filtered.length ? `<div class="tableWrap"><table>
      <thead><tr><th>Store</th><th>Area</th><th>Issue</th><th>Action</th><th>Owner</th><th>Priority</th><th>Due</th><th>Status</th></tr></thead>
      <tbody>${filtered.map((action) => `<tr>
        <td>${escapeHtml(action.store)}</td><td>${escapeHtml(action.area)}</td>
        <td>${escapeHtml(action.issue)}${action.photo ? `<br><img class="actionPhoto" src="${action.photo}" alt="Issue photo">` : ""}</td>
        <td>${escapeHtml(action.action)}</td><td>${escapeHtml(action.owner)}</td>
        <td><span class="pill ${["High", "Critical"].includes(action.priority) ? "open" : "amber"}">${escapeHtml(action.priority)}</span></td>
        <td>${escapeHtml(action.dueDate || "-")}</td><td><select data-action-status="${escapeHtml(action.id)}" aria-label="Status for ${escapeHtml(action.issue)}">
          ${["Open", "In Progress", "Awaiting Verification", "Closed"].map((status) =>
    `<option ${action.status === status ? "selected" : ""}>${status}</option>`).join("")}
        </select></td>
      </tr>`).join("")}</tbody>
    </table></div>` : '<div class="empty">No actions match this status.</div>'}
  </div>`;
}

function history() {
  const allVisits = visits().slice().reverse();
  content.innerHTML = `<div class="card">${allVisits.length ? visitTable(allVisits) : '<div class="empty">No completed visits yet.</div>'}</div>`;
}

function reports() {
  const allVisits = visits().slice().reverse();
  content.innerHTML = `<div class="card"><div class="sectionTitle"><h2>Completed reports</h2></div>
    ${allVisits.length ? `<div class="reportList">${allVisits.map((item) => `<div class="reportItem">
      <div><strong>${escapeHtml(item.storeName)} (${escapeHtml(item.storeCode)})</strong><small>${escapeHtml(item.date)} · ${escapeHtml(item.visitType || "Store audit")}</small></div>
      <button class="secondary" data-open-report="${escapeHtml(item.id)}">Open report</button>
    </div>`).join("")}</div>` : '<div class="empty">Reports will appear after a visit is completed.</div>'}
  </div>`;
}

function stores() {
  const allStores = getKnownStores();
  content.innerHTML = `<div class="card"><div class="sectionTitle"><h2>Stores</h2></div>
    ${allStores.length ? allStores.map((item) => `<div class="storeItem">
      <div><strong>${escapeHtml(item.storeName)}</strong><small>Manager: ${escapeHtml(item.manager || "Not recorded")}</small></div>
      <span class="pill amber">${escapeHtml(item.storeCode || "No code")}</span>
    </div>`).join("") : '<div class="empty">Stores are added automatically from completed visits.</div>'}
  </div>`;
}

function getSettings() {
  return state.settings;
}

function exportBackup() {
  try {
    const currentDraft = collectVisit();
    const payload = {
      app: "pnp-clothing-store-visits",
      version: 2,
      exportedAt: new Date().toISOString(),
      data: {
        visits: visits(),
        actions: actions(),
        draft: currentDraft,
        settings: getSettings()
      }
    };
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const link = document.createElement("a");
    link.href = url;
    link.download = `pnp-store-visits-backup-${dateStamp}.json`;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    showStatus(`Backup exported (${payload.data.visits.length} visits, ${payload.data.actions.length} actions).`);
  } catch (error) {
    showStatus(error.message || "Backup could not be exported.", true);
  }
}

function mergeById(existingList, incomingList) {
  const map = new Map();
  existingList.forEach((item) => {
    if (item && item.id) map.set(item.id, item);
  });
  incomingList.forEach((item) => {
    if (item && item.id) map.set(item.id, item);
  });
  return [...map.values()];
}

function importBackup(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.addEventListener("error", () => {
    showStatus("The selected backup file could not be read.", true);
  });
  reader.addEventListener("load", async () => {
    try {
      const parsed = JSON.parse(String(reader.result || ""));
      const incoming = parsed?.data || parsed;
      if (!incoming || !Array.isArray(incoming.visits) || !Array.isArray(incoming.actions)) {
        throw new Error("Invalid backup file. Choose a JSON backup exported from this app.");
      }
      const mergedVisits = mergeById(visits(), incoming.visits);
      const mergedActions = mergeById(actions(), incoming.actions);
      await persistVisits(mergedVisits);
      await persistActions(mergedActions);

      if (incoming.settings && typeof incoming.settings === "object") {
        await persistSettings({ ...getSettings(), ...incoming.settings });
      }
      const currentDraft = getDraft();
      if (incoming.draft && typeof incoming.draft === "object") {
        const hasCurrentWork = Boolean(
          currentDraft.storeName ||
          currentDraft.storeCode ||
          Object.keys(currentDraft.answers || {}).length ||
          (currentDraft.issues || []).length
        );
        if (!hasCurrentWork) {
          const restoredDraft = normalizeDraft(incoming.draft);
          await persistDraft(restoredDraft);
        }
      }
      badge();
      settings();
      showStatus(`Backup restored: ${mergedVisits.length} total visits and ${mergedActions.length} total actions on this device.`);
    } catch (error) {
      showStatus(error.message || "The backup file could not be restored.", true);
    }
  });
  reader.readAsText(file);
}

function settings() {
  const saved = getSettings();
  const savedVisitsCount = visits().length;
  const savedActionsCount = actions().length;
  content.innerHTML = `<div class="card"><h2>Settings</h2>
    <form id="settingsForm" class="formGrid settingsForm">
      <div class="field"><label for="settingManager">DEFAULT AREA MANAGER</label><input id="settingManager" value="${escapeHtml(saved.areaManager)}"></div>
      <div class="field"><label for="settingBrand">REPORT BRAND</label><input id="settingBrand" value="${escapeHtml(saved.reportBrand)}"></div>
      <button class="primary" type="submit">Save Settings</button>
    </form>
    <p class="note">Install this app by opening its secure HTTPS address in Microsoft Edge or Chrome and choosing <b>Install this site as an app</b> from the browser menu. The installed app checks for updates automatically. Visits stay on this device unless you transfer them with Backup &amp; Device Transfer below.</p>
  </div>
  <div class="card" style="margin-top:16px">
    <div class="sectionTitle">
      <div><h2>Backup &amp; Device Transfer</h2><p class="muted">Export your visits, actions, photos and current draft to move them between devices or keep a safe copy.</p></div>
      <span class="pill amber">${savedVisitsCount} visits · ${savedActionsCount} actions</span>
    </div>
    <p class="backupTransferGuide">Whenever you want to move your visits between your phone and laptop, open Settings, tap <b>Export Backup (.json)</b>, send that file to your other device, and tap <b>Restore Backup (.json)</b>.</p>
    <div class="toolbar">
      <button class="primary" type="button" data-export-backup>Export Backup (.json)</button>
      <label class="secondary" style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
        <span>Restore Backup (.json)</span>
        <input type="file" id="importBackupInput" accept=".json,application/json" hidden>
      </label>
    </div>
    <p class="note">Restoring a backup safely merges imported visits and actions with any existing records on this device without overwriting duplicates.</p>
  </div>`;
}

function findVisit(id) {
  return visits().find((item) => item.id === id);
}

function renderReportFindingsGroup(entries, allowedSections, emptyMessage) {
  const filtered = entries.filter(([key]) => {
    const section = key.split("-").slice(0, -1).join("-");
    return allowedSections.includes(section);
  });
  if (!filtered.length) return `<div class="empty">${emptyMessage}</div>`;
  return filtered.map(([key, answer]) => {
    const { fullTitle } = resolveStandardLabel(key);
    const photos = getAnswerPhotos(answer);
    return `<div class="standard reportStandard">
      <div><h3>${escapeHtml(fullTitle)}</h3>
        <p><b>Result:</b> ${escapeHtml(answer.result || "Not recorded")}</p>
        ${answer.observation ? `<p><b>Observation:</b> ${escapeHtml(answer.observation)}</p>` : ""}
        ${answer.action ? `<p><b>Required:</b> ${escapeHtml(answer.action)}</p>` : ""}
      </div>
      <div>${photos.map((src) => `<img class="reportPhoto" src="${src}" alt="Audit evidence photo">`).join("")}</div>
    </div>`;
  }).join("");
}

function showReport(item, isDraft = false) {
  if (!item) {
    go("reports");
    showStatus("That visit report could not be found.", true);
    return;
  }
  const answerEntries = Object.entries(item.answers || {});
  const flaggedItems = answerEntries.filter(([, answer]) => ["Partially Compliant", "Action Required"].includes(answer.result));
  content.innerHTML = `<div class="card">
    <div class="sectionTitle"><div><small>${escapeHtml(getSettings().reportBrand)}</small>
      <h2>${escapeHtml(item.storeName)} (${escapeHtml(item.storeCode)})</h2>
      <p class="muted">Store visit feedback and required execution standards.</p>
    </div><div class="reportButtons"><button class="secondary noPrint" data-download-report="${escapeHtml(item.id)}">Download PDF</button>
      <button class="primary noPrint" type="button" onclick="window.print()">Print / Save PDF</button></div></div>
    <div class="grid reportMetrics">
      <div class="metric"><small>VISIT DATE</small><strong>${escapeHtml(item.date)}</strong></div>
      <div class="metric"><small>OPERATIONAL</small><strong>${Number(item.operational || 0)}%</strong></div>
      <div class="metric"><small>LEADERSHIP</small><strong>${Number(item.leadership || 0)}%</strong></div>
      <div class="metric"><small>ACTIONS</small><strong>${(item.issues || []).length + flaggedItems.length}</strong></div>
    </div>
    <div class="reportMeta"><span><b>Visit type:</b> ${escapeHtml(item.visitType || "Store audit")}</span>
      <span><b>Store manager:</b> ${escapeHtml(item.manager || "Not recorded")}</span>
      <span><b>Area manager:</b> ${escapeHtml(item.areaManager || "")}</span></div>
  </div>
  ${item.focus ? `<div class="note" style="margin-bottom:16px"><b>Store briefing &amp; management focus:</b> ${escapeHtml(item.focus)}</div>` : ""}
  <div class="card"><div class="sectionTitle"><h2>Store Action Plan (${flaggedItems.length + (item.issues || []).length})</h2></div>
    ${flaggedItems.length || (item.issues || []).length ? `<div class="tableWrap"><table>
      <thead><tr><th>#</th><th>Area / Standard</th><th>Finding &amp; Required Action</th><th>Owner</th><th>Priority</th><th>Due Date</th></tr></thead>
      <tbody>
        ${flaggedItems.map(([key, answer], idx) => {
          const { fullTitle } = resolveStandardLabel(key);
          const summary = [answer.observation, answer.action ? `Action: ${answer.action}` : ""].filter(Boolean).join(" — ") || answer.result;
          return `<tr>
            <td>${idx + 1}</td>
            <td><b>${escapeHtml(fullTitle)}</b></td>
            <td>${escapeHtml(summary)}</td>
            <td>${escapeHtml(answer.owner || "Store Manager")}</td>
            <td><span class="pill ${["High", "Critical"].includes(answer.priority) ? "open" : "amber"}">${escapeHtml(answer.priority || "Medium")}</span></td>
            <td>${escapeHtml(answer.dueDate || addDaysToIsoDate(item.date, 7))}</td>
          </tr>`;
        }).join("")}
        ${(item.issues || []).map((issue, idx) => `<tr>
          <td>${flaggedItems.length + idx + 1}</td>
          <td><b>Visit Issue</b></td>
          <td>${escapeHtml(issue.comment || "Photo added; review and resolve.")}</td>
          <td>Store Manager</td>
          <td><span class="pill amber">Medium</span></td>
          <td>${escapeHtml(addDaysToIsoDate(item.date, 7))}</td>
        </tr>`).join("")}
      </tbody>
    </table></div>` : '<div class="empty">No standards flagged for follow-up.</div>'}
  </div>
  <div class="card"><div class="sectionTitle"><h2>Operational Standards (${Number(item.operational || 0)}%)</h2></div>
    ${renderReportFindingsGroup(answerEntries, OPERATIONAL_SECTIONS, "No operational standards were recorded.")}</div>
  <div class="card"><div class="sectionTitle"><h2>Leadership &amp; Culture Standards (${Number(item.leadership || 0)}%)</h2></div>
    ${renderReportFindingsGroup(answerEntries, LEADERSHIP_SECTIONS, "No leadership & culture standards were recorded.")}</div>
  <div class="card"><div class="sectionTitle"><h2>Issues &amp; Notes</h2></div>
    ${item.issues?.length ? item.issues.map((issue) => {
    const photos = getIssuePhotos(issue);
    return `<div class="issueCard">
        ${photos[0] ? `<img class="issueImage" src="${photos[0]}" alt="Issue photo">` : '<div class="issueImage issuePlaceholder">!</div>'}
        <div class="issueCopy">${escapeHtml(issue.comment || "Photo added; no comment.")}${photos.length > 1 ? `<small>${photos.length} photos attached</small>` : ""}</div>
      </div>`;
  }).join("") : '<div class="empty">No issues or follow-up actions were recorded.</div>'}
  </div>
  <div class="footerActions noPrint">${isDraft
    ? '<button class="secondary" data-back-to-visit>Back to Visit</button>'
    : '<button class="secondary" data-page="reports">Back to Reports</button>'}</div>`;
}

function imageAsJpeg(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener("error", () => reject(new Error("An issue photo could not be loaded for the PDF.")));
    image.addEventListener("load", () => {
      const maxDimension = 1400;
      const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) {
        reject(new Error("A photo could not be prepared for the PDF."));
        return;
      }
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      resolve({ data: canvas.toDataURL("image/jpeg", 0.86), width: canvas.width, height: canvas.height });
    });
    image.src = dataUrl;
  });
}

function getPdfLibraries() {
  const JsPdf = window.jspdf && window.jspdf.jsPDF;
  if (!JsPdf) {
    throw new Error("The PDF tools could not be loaded. Check your connection or use Print / Save PDF.");
  }
  return JsPdf;
}

function drawReportContinuationHeader(pdf, storeName, margin) {
  const pageWidth = pdf.internal.pageSize.getWidth();
  pdf.setFillColor(0, 86, 145);
  pdf.rect(0, 0, pageWidth, 19, "F");
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(10);
  pdf.setTextColor(255, 255, 255);
  pdf.text("PnP", margin, 12);
  const pnpWidth = pdf.getTextWidth("PnP ");
  pdf.setTextColor(217, 45, 32);
  pdf.text("Clothing", margin + pnpWidth, 12);
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9);
  pdf.setTextColor(255, 255, 255);
  pdf.text(storeName, pageWidth - margin, 12, { align: "right" });
  pdf.setTextColor(38, 50, 56);
}

function startReportPage(pdf, storeName, margin) {
  pdf.addPage();
  drawReportContinuationHeader(pdf, storeName, margin);
  return 28;
}

function ensureReportSpace(pdf, y, needed, pageHeight, margin, storeName) {
  return y + needed <= pageHeight - margin - 8
    ? y
    : startReportPage(pdf, storeName, margin);
}

function drawReportFooter(pdf, margin, pageHeight, pageNumber, totalPages) {
  const pageWidth = pdf.internal.pageSize.getWidth();
  pdf.setDrawColor(221, 228, 234);
  pdf.setLineWidth(0.3);
  pdf.line(margin, pageHeight - 13, pageWidth - margin, pageHeight - 13);
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(8);
  pdf.setTextColor(107, 119, 133);
  pdf.text("PnP Clothing  |  Store Visit Feedback & Execution Report", margin, pageHeight - 8);
  pdf.text(`Page ${pageNumber} of ${totalPages}`, pageWidth - margin, pageHeight - 8, { align: "right" });
}

function drawSectionHeading(pdf, title, x, y) {
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(12);
  pdf.setTextColor(0, 86, 145);
  pdf.text(title, x, y);
  pdf.setDrawColor(217, 45, 32);
  pdf.setLineWidth(0.8);
  pdf.line(x, y + 2.5, x + 18, y + 2.5);
}

function drawStoreActionPlanPdfTable(pdf, actionRows, y, pageHeight, margin, contentWidth, storeName, navy, red, ink, muted) {
  if (!actionRows.length) return y;
  y = ensureReportSpace(pdf, y, 24, pageHeight, margin, storeName);
  drawSectionHeading(pdf, `Store Action Plan (${actionRows.length})`, margin, y);
  y += 8;

  const colWidths = [
    contentWidth * 0.06,
    contentWidth * 0.25,
    contentWidth * 0.37,
    contentWidth * 0.17,
    contentWidth * 0.15
  ];
  const colX = [
    margin,
    margin + colWidths[0],
    margin + colWidths[0] + colWidths[1],
    margin + colWidths[0] + colWidths[1] + colWidths[2],
    margin + colWidths[0] + colWidths[1] + colWidths[2] + colWidths[3]
  ];

  const drawActionHeader = () => {
    pdf.setFillColor(...navy);
    pdf.roundedRect(margin, y, contentWidth, 11, 1.5, 1.5, "F");
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(7.5);
    pdf.setTextColor(255, 255, 255);
    pdf.text("#", colX[0] + 2.5, y + 7.2);
    pdf.text("AREA / STANDARD", colX[1] + 2, y + 7.2);
    pdf.text("FINDING & REQUIRED ACTION", colX[2] + 2, y + 7.2);
    pdf.text("OWNER", colX[3] + 2, y + 7.2);
    pdf.text("DUE / PRIORITY", colX[4] + 2, y + 7.2);
    y += 11;
  };

  drawActionHeader();

  actionRows.forEach((row, idx) => {
    const areaLines = pdf.splitTextToSize(row.areaLabel, colWidths[1] - 4);
    const detailText = [
      row.observation ? `Finding: ${row.observation}` : "",
      row.action ? `Action: ${row.action}` : ""
    ].filter(Boolean).join("\n") || row.result || "Action required";
    const detailLines = pdf.splitTextToSize(detailText, colWidths[2] - 4);
    const ownerLines = pdf.splitTextToSize(row.owner || "Store Manager", colWidths[3] - 4);
    const dueLines = pdf.splitTextToSize(`${row.dueDate || "7 days"}\n(${row.priority || "Medium"})`, colWidths[4] - 4);

    const maxLines = Math.max(areaLines.length, detailLines.length, ownerLines.length, dueLines.length);
    const rowHeight = Math.max(12, maxLines * 4.3 + 5);
    const previousY = y;
    y = ensureReportSpace(pdf, y, rowHeight, pageHeight, margin, storeName);
    if (y < previousY) drawActionHeader();

    if (idx % 2 === 0) {
      pdf.setFillColor(246, 248, 250);
      pdf.rect(margin, y, contentWidth, rowHeight, "F");
    }
    pdf.setDrawColor(225, 231, 236);
    pdf.line(margin, y + rowHeight, margin + contentWidth, y + rowHeight);

    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(8);
    pdf.setTextColor(...navy);
    pdf.text(String(idx + 1), colX[0] + 2.5, y + 5.5);
    pdf.text(areaLines, colX[1] + 2, y + 5.5);

    pdf.setFont("helvetica", "normal");
    pdf.setTextColor(...ink);
    pdf.text(detailLines, colX[2] + 2, y + 5.5);

    pdf.setTextColor(...muted);
    pdf.text(ownerLines, colX[3] + 2, y + 5.5);

    pdf.setFont("helvetica", "bold");
    pdf.setTextColor(...(["High", "Critical"].includes(row.priority) ? red : ink));
    pdf.text(dueLines, colX[4] + 2, y + 5.5);

    y += rowHeight;
  });

  return y + 8;
}

function drawStandardsPdfGroup(pdf, title, entries, y, pageHeight, margin, contentWidth, storeName, navy, ink, muted) {
  if (!entries.length) return y;
  y = ensureReportSpace(pdf, y, 22, pageHeight, margin, storeName);
  drawSectionHeading(pdf, title, margin, y);
  y += 8;
  const standardWidths = [contentWidth * 0.55, contentWidth * 0.23, contentWidth * 0.22];
  const standardX = [margin, margin + standardWidths[0], margin + standardWidths[0] + standardWidths[1]];
  const drawStandardsHeader = () => {
    pdf.setFillColor(...navy);
    pdf.roundedRect(margin, y, contentWidth, 12, 1.5, 1.5, "F");
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(7.5);
    pdf.setTextColor(255, 255, 255);
    pdf.text("STANDARD", standardX[0] + 3, y + 7.7);
    pdf.text("RESULT", standardX[1] + 2, y + 7.7);
    pdf.text("FOLLOW-UP", standardX[2] + 2, y + 7.7);
    y += 12;
  };
  drawStandardsHeader();
  entries.forEach(([key, answer], rowIndex) => {
    const { fullTitle } = resolveStandardLabel(key);
    const labelLines = pdf.splitTextToSize(fullTitle, standardWidths[0] - 7);
    const resultLines = pdf.splitTextToSize(answer.result, standardWidths[1] - 5);
    const followUpLines = pdf.splitTextToSize(answer.action || (["Action Required", "Partially Compliant"].includes(answer.result) ? "Action open" : "-"), standardWidths[2] - 5);
    const rowHeight = Math.max(11, Math.max(labelLines.length, resultLines.length, followUpLines.length) * 4.5 + 5);
    const previousY = y;
    y = ensureReportSpace(pdf, y, rowHeight, pageHeight, margin, storeName);
    if (y < previousY) drawStandardsHeader();
    if (rowIndex % 2 === 0) {
      pdf.setFillColor(246, 248, 250);
      pdf.rect(margin, y, contentWidth, rowHeight, "F");
    }
    pdf.setDrawColor(225, 231, 236);
    pdf.line(margin, y + rowHeight, margin + contentWidth, y + rowHeight);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(8.5);
    pdf.setTextColor(...ink);
    pdf.text(labelLines, standardX[0] + 3, y + 5.7);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(7.5);
    pdf.setTextColor(...(answer.result === "Compliant" ? [35, 128, 80] : [83, 91, 99]));
    pdf.text(resultLines, standardX[1] + 2, y + 5.7);
    pdf.setFont("helvetica", "normal");
    pdf.setTextColor(...muted);
    pdf.text(followUpLines, standardX[2] + 2, y + 5.7);
    y += rowHeight;
  });
  return y + 8;
}

async function downloadReport(item) {
  const JsPdf = getPdfLibraries();
  const pdf = new JsPdf({ orientation: "portrait", unit: "mm", format: "a4" });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 16;
  const contentWidth = pageWidth - margin * 2;
  const navy = [0, 86, 145];
  const red = [217, 45, 32];
  const ink = [38, 50, 56];
  const muted = [107, 119, 133];
  const storeName = `${item.storeName} (${item.storeCode})`;
  const manager = item.areaManager || getSettings().areaManager;
  const dateValue = item.date
    ? new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", year: "numeric" }).format(new Date(`${item.date}T00:00:00`))
    : "Not recorded";
  const answerEntries = Object.entries(item.answers || {}).filter(([, answer]) => answer.result);
  const operationalEntries = answerEntries.filter(([key]) => OPERATIONAL_SECTIONS.includes(key.split("-").slice(0, -1).join("-")));
  const leadershipEntries = answerEntries.filter(([key]) => LEADERSHIP_SECTIONS.includes(key.split("-").slice(0, -1).join("-")));
  let y = 20;
  const brand = getSettings().reportBrand || "PnP Clothing";

  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(23);
  pdf.setTextColor(...navy);
  pdf.text("PnP", margin, y);
  const pnpWidth = pdf.getTextWidth("PnP ");
  pdf.setTextColor(...red);
  pdf.text(brand.startsWith("PnP ") ? brand.slice(4) : brand, margin + pnpWidth, y);
  pdf.setFontSize(22);
  pdf.setTextColor(...ink);
  pdf.text("Store Visit Report", margin, 36);
  pdf.setDrawColor(...red);
  pdf.setLineWidth(1.1);
  pdf.line(margin, 40, margin + 28, 40);

  const infoY = 47;
  const infoHeight = 29;
  const infoGutter = 4;
  const infoWidth = (contentWidth - infoGutter) / 2;
  [
    { x: margin, label: "AREA MANAGER", value: manager },
    { x: margin + infoWidth + infoGutter, label: "VISIT DATE", value: dateValue }
  ].forEach((block) => {
    pdf.setFillColor(245, 248, 251);
    pdf.setDrawColor(221, 228, 234);
    pdf.roundedRect(block.x, infoY, infoWidth, infoHeight, 2, 2, "FD");
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(8);
    pdf.setTextColor(...muted);
    pdf.text(block.label, block.x + 5, infoY + 8);
    pdf.setFontSize(10);
    pdf.setTextColor(...ink);
    pdf.text(pdf.splitTextToSize(block.value || "Not recorded", infoWidth - 10), block.x + 5, infoY + 17);
  });
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9);
  pdf.setTextColor(...muted);
  pdf.text(`STORE  ${item.storeName || "Not recorded"} (${item.storeCode || "No code"})`, margin + 1, infoY + infoHeight + 7);
  pdf.setFont("helvetica", "bold");
  pdf.setTextColor(...navy);
  pdf.text(`OPERATIONAL ${Number(item.operational || 0)}%  ·  LEADERSHIP ${Number(item.leadership || 0)}%`, pageWidth - margin, infoY + infoHeight + 7, { align: "right" });
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(8.5);
  pdf.setTextColor(...muted);
  pdf.text(`STORE MANAGER  ${item.manager || "Not recorded"}     VISIT TYPE  ${item.visitType || "Store audit"}`, margin + 1, infoY + infoHeight + 13);

  y = infoY + infoHeight + 21;

  if (item.focus) {
    const focusLines = pdf.splitTextToSize(item.focus, contentWidth - 12);
    const focusBoxHeight = Math.max(18, focusLines.length * 4.5 + 12);
    y = ensureReportSpace(pdf, y, focusBoxHeight + 6, pageHeight, margin, storeName);
    pdf.setFillColor(245, 248, 251);
    pdf.setDrawColor(210, 220, 228);
    pdf.roundedRect(margin, y, contentWidth, focusBoxHeight, 2, 2, "FD");
    pdf.setFillColor(...red);
    pdf.rect(margin, y, 2.2, focusBoxHeight, "F");
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(8.5);
    pdf.setTextColor(...navy);
    pdf.text("STORE BRIEFING & MANAGEMENT FOCUS", margin + 6, y + 6.5);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9);
    pdf.setTextColor(...ink);
    pdf.text(focusLines, margin + 6, y + 12.5);
    y += focusBoxHeight + 8;
  } else {
    y += 4;
  }

  const actionPlanRows = [
    ...answerEntries
      .filter(([, answer]) => ["Partially Compliant", "Action Required"].includes(answer.result))
      .map(([key, answer]) => {
        const { fullTitle } = resolveStandardLabel(key);
        return {
          areaLabel: fullTitle,
          result: answer.result,
          observation: answer.observation,
          action: answer.action || "Correct standard",
          owner: answer.owner || "Store Manager",
          priority: answer.priority || (answer.result === "Action Required" ? "High" : "Medium"),
          dueDate: answer.dueDate || addDaysToIsoDate(item.date, 7)
        };
      }),
    ...(item.issues || []).map((issue) => ({
      areaLabel: "Visit Issue",
      result: "Action Required",
      observation: issue.comment || "Photo evidence attached",
      action: "Review and resolve issue",
      owner: "Store Manager",
      priority: "Medium",
      dueDate: addDaysToIsoDate(item.date, 7)
    }))
  ];

  y = drawStoreActionPlanPdfTable(
    pdf,
    actionPlanRows,
    y,
    pageHeight,
    margin,
    contentWidth,
    storeName,
    navy,
    red,
    ink,
    muted
  );

  y = drawStandardsPdfGroup(
    pdf,
    `Operational Standards (${Number(item.operational || 0)}%)`,
    operationalEntries,
    y,
    pageHeight,
    margin,
    contentWidth,
    storeName,
    navy,
    ink,
    muted
  );
  y = drawStandardsPdfGroup(
    pdf,
    `Leadership & Culture Standards (${Number(item.leadership || 0)}%)`,
    leadershipEntries,
    y,
    pageHeight,
    margin,
    contentWidth,
    storeName,
    navy,
    ink,
    muted
  );

  const reportItems = [];
  answerEntries
    .filter(([, answer]) => ["Partially Compliant", "Action Required"].includes(answer.result) || answer.observation || getAnswerPhotos(answer).length)
    .forEach(([key, answer]) => {
      const { fullTitle } = resolveStandardLabel(key);
      const photos = getAnswerPhotos(answer);
      reportItems.push({
        title: fullTitle,
        result: answer.result,
        observation: answer.observation,
        action: answer.action,
        owner: answer.owner || "Store Manager",
        priority: answer.priority || "Medium",
        dueDate: answer.dueDate,
        imageUrl: photos[0] || ""
      });
      photos.slice(1).forEach((extraPhoto, pIdx) => {
        reportItems.push({
          title: `${fullTitle} (Photo ${pIdx + 2})`,
          observation: answer.observation ? `Additional photo for: ${answer.observation}` : "Additional evidence photo",
          imageUrl: extraPhoto
        });
      });
    });

  (item.issues || []).forEach((issue) => {
    const photos = getIssuePhotos(issue);
    reportItems.push({
      title: "Visit Issue",
      observation: issue.comment || "Photo added; no comment.",
      imageUrl: photos[0] || ""
    });
    photos.slice(1).forEach((extraPhoto, pIdx) => {
      reportItems.push({
        title: `Visit Issue (Photo ${pIdx + 2})`,
        observation: issue.comment || "Additional issue photo",
        imageUrl: extraPhoto
      });
    });
  });

  y += 2;
  y = ensureReportSpace(pdf, y, 20, pageHeight, margin, storeName);
  drawSectionHeading(pdf, `Photo & Finding Evidence (${reportItems.length})`, margin, y);
  y += 9;
  if (!reportItems.length) {
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9);
    pdf.setTextColor(...muted);
    pdf.text("No issues or follow-up actions were recorded during this visit.", margin, y + 2);
    y += 10;
  }

  const contentBottom = pageHeight - margin - 8;
  const cardPadding = 5;
  const cardLineHeight = 4.6;
  const headingHeight = 10;
  const photoColumnWidth = 58;
  const photoGap = 7;
  for (let index = 0; index < reportItems.length; index += 1) {
    const reportItem = reportItems[index];
    const preparedImage = reportItem.imageUrl ? await imageAsJpeg(reportItem.imageUrl) : null;
    const imageScale = preparedImage ? Math.min(52 / preparedImage.width, 50 / preparedImage.height) : 0;
    const imageWidth = preparedImage ? preparedImage.width * imageScale : 0;
    const imageHeight = preparedImage ? preparedImage.height * imageScale : 0;
    const detailLines = [
      reportItem.result ? `Result: ${reportItem.result}` : "",
      reportItem.observation ? `Observation: ${reportItem.observation}` : "",
      reportItem.action ? `Required action: ${reportItem.action}` : "",
      reportItem.owner ? `Owner: ${reportItem.owner}` : "",
      reportItem.priority ? `Priority: ${reportItem.priority}` : "",
      reportItem.dueDate ? `Due date: ${reportItem.dueDate}` : ""
    ].filter(Boolean);
    const comment = detailLines.join("\n") || "No additional notes recorded.";
    const commentX = preparedImage ? margin + cardPadding + photoColumnWidth + photoGap : margin + cardPadding + 2;
    const commentWidth = preparedImage
      ? contentWidth - photoColumnWidth - photoGap - cardPadding * 2
      : contentWidth - cardPadding * 2 - 4;
    const commentLines = pdf.splitTextToSize(comment, commentWidth);
    let lineOffset = 0;
    let firstSegment = true;
    while (lineOffset < commentLines.length) {
      const minContentHeight = Math.max(imageHeight, preparedImage && firstSegment ? 25 : 5);
      const minCardHeight = headingHeight + cardPadding * 2 + minContentHeight;
      if (contentBottom - y < minCardHeight + 5) y = startReportPage(pdf, storeName, margin);
      const availableHeight = contentBottom - y;
      const includeImage = Boolean(preparedImage && firstSegment);
      const textStartY = y + headingHeight + cardPadding + 4;
      const textRoom = availableHeight - headingHeight - cardPadding * 2 - 5;
      const linesAvailable = Math.max(1, Math.floor(textRoom / cardLineHeight));
      const segmentLines = commentLines.slice(lineOffset, lineOffset + linesAvailable);
      const textHeight = Math.max(5, segmentLines.length * cardLineHeight);
      const imageFrameHeight = includeImage ? Math.max(imageHeight, 25) : 0;
      const cardHeight = headingHeight + cardPadding + Math.max(imageFrameHeight, textHeight) + cardPadding;
      if (cardHeight > availableHeight) {
        y = startReportPage(pdf, storeName, margin);
        continue;
      }
      pdf.setFillColor(255, 255, 255);
      pdf.setDrawColor(210, 220, 228);
      pdf.setLineWidth(0.35);
      pdf.roundedRect(margin, y, contentWidth, cardHeight, 2, 2, "FD");
      pdf.setFillColor(245, 248, 251);
      pdf.roundedRect(margin + 0.2, y + 0.2, contentWidth - 0.4, headingHeight, 1.8, 1.8, "F");
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(9);
      pdf.setTextColor(...navy);
      pdf.text(`Finding #${index + 1} - ${reportItem.title}${firstSegment ? "" : " (continued)"}`, margin + cardPadding, y + 6.5);
      if (includeImage) {
        const imageX = margin + cardPadding;
        const imageY = textStartY;
        pdf.setFillColor(248, 249, 250);
        pdf.setDrawColor(225, 231, 236);
        pdf.roundedRect(imageX, imageY, photoColumnWidth - 4, imageFrameHeight, 1.5, 1.5, "FD");
        pdf.addImage(preparedImage.data, "JPEG", imageX + (photoColumnWidth - 4 - imageWidth) / 2,
          imageY + (imageFrameHeight - imageHeight) / 2, imageWidth, imageHeight);
      }
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(9);
      pdf.setTextColor(...ink);
      pdf.text(segmentLines, commentX, textStartY);
      lineOffset += segmentLines.length;
      y += cardHeight + 7;
      firstSegment = false;
      if (lineOffset < commentLines.length) y = startReportPage(pdf, storeName, margin);
    }
  }

  const totalPages = pdf.internal.getNumberOfPages();
  for (let page = 1; page <= totalPages; page += 1) {
    pdf.setPage(page);
    drawReportFooter(pdf, margin, pageHeight, page, totalPages);
  }

  const filenamePart = (item.storeName || "store").normalize("NFKD")
    .replace(/[^\w -]/g, "").trim().replace(/\s+/g, "-") || "store";
  const filename = `store-visit-report-${filenamePart}-${item.date || "visit"}.pdf`;
  const reportBlob = pdf.output("blob");
  if (!(reportBlob instanceof Blob) || reportBlob.size === 0) {
    throw new Error("The PDF was empty and could not be downloaded. Please try again.");
  }
  const reportUrl = URL.createObjectURL(reportBlob);
  const downloadLink = document.createElement("a");
  downloadLink.href = reportUrl;
  downloadLink.download = filename;
  downloadLink.hidden = true;
  document.body.append(downloadLink);
  downloadLink.click();
  downloadLink.remove();
  window.setTimeout(() => URL.revokeObjectURL(reportUrl), 60000);
}

async function setStatus(id, status) {
  const allActions = [...actions()];
  const action = allActions.find((item) => item.id === id);
  if (!action) throw new Error("That action could not be found.");
  action.status = status;
  await persistActions(allActions);
  badge();
}

function addIssueFromForm(form) {
  const currentDraft = getDraft();
  const comment = $("#issueComment", form).value.trim();
  const files = [...($("#issuePhoto", form).files || [])];
  if (!comment && !files.length) {
    showStatus("Add a comment or choose photos before adding an issue.", true);
    return;
  }
  const saveIssue = async (photos) => {
    currentDraft.issues.push({
      id: createId(),
      comment,
      photos,
      imageUrl: photos[0] || "",
      createdAt: new Date().toISOString()
    });
    form.reset();
    await quietAutoSave();
    renderAudit();
    showStatus("");
  };
  if (!files.length) {
    saveIssue([]);
    return;
  }
  trackPhotoRead(Promise.all(files.map((f) => compressPhoto(f))))
    .then(saveIssue)
    .catch((error) => showStatus(error.message, true));
}

document.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.closest("#menuBtn")) {
    toggleSidebar();
    return;
  }
  if (target.closest("#sidebarBackdrop")) {
    toggleSidebar(false);
    return;
  }
  const pageButton = target.closest("[data-page]");
  const destination = pageButton?.dataset.page || target.closest("[data-go]")?.dataset.go;
  if (destination) {
    go(destination);
    return;
  }
  if (target.closest("[data-export-backup]")) {
    exportBackup();
    return;
  }
  const tabButton = target.closest("[data-audit-tab]");
  if (tabButton) {
    quietAutoSave();
    activeTab = tabButton.dataset.auditTab;
    activeStandardIndex = 0;
    renderAudit();
    return;
  }
  const jumpButton = target.closest("[data-jump-section]");
  if (jumpButton && standards[jumpButton.dataset.jumpSection]) {
    quietAutoSave();
    activeTab = jumpButton.dataset.jumpSection;
    activeStandardIndex = Number(jumpButton.dataset.jumpIndex) || 0;
    renderAudit();
    return;
  }
  const standardButton = target.closest("[data-standard-index]");
  if (standardButton) {
    quietAutoSave();
    activeStandardIndex = Number(standardButton.dataset.standardIndex);
    renderAudit();
    return;
  }
  const resultButton = target.closest("[data-result-key]");
  if (resultButton) {
    const currentDraft = getDraft();
    const key = resultButton.dataset.resultKey;
    const val = resultButton.dataset.resultValue;
    currentDraft.answers[key] = currentDraft.answers[key] || {};
    currentDraft.answers[key].result = val;
    if (["Action Required", "Partially Compliant"].includes(val)) {
      if (!currentDraft.answers[key].owner) currentDraft.answers[key].owner = "Store Manager";
      if (!currentDraft.answers[key].priority) currentDraft.answers[key].priority = val === "Action Required" ? "High" : "Medium";
      if (!currentDraft.answers[key].dueDate) currentDraft.answers[key].dueDate = addDaysToIsoDate(currentDraft.date, 7);
    }
    quietAutoSave();
    renderAudit();
    return;
  }
  if (target.closest("[data-standard-prev]") && activeStandardIndex > 0) {
    quietAutoSave();
    activeStandardIndex -= 1;
    renderAudit();
    return;
  }
  if (target.closest("[data-standard-next]")) {
    quietAutoSave();
    if (activeStandardIndex < standards[activeTab].length - 1) {
      activeStandardIndex += 1;
    } else {
      const sectionIndex = AUDIT_SECTIONS.indexOf(activeTab);
      activeTab = AUDIT_SECTIONS[sectionIndex + 1] || "Summary";
      activeStandardIndex = 0;
    }
    renderAudit();
    return;
  }
  if (target.closest("[data-preview-draft]")) {
    try {
      const currentDraft = collectVisit();
      showReport({
        ...currentDraft,
        operational: operationalScore(currentDraft.answers),
        leadership: leadershipScore(currentDraft.answers)
      }, true);
    } catch (error) {
      showStatus(error.message || "The report preview could not be opened.", true);
    }
    return;
  }
  if (target.closest("[data-back-to-visit]")) {
    go("visit");
    return;
  }
  if (target.closest("[data-toggle-action-form]")) {
    const form = $("#addActionForm");
    form.hidden = !form.hidden;
    if (!form.hidden) $('input[name="issue"]', form).focus();
    return;
  }
  if (target.closest("[data-save-draft]")) {
    saveDraft();
    return;
  }
  if (target.closest("[data-complete-visit]")) {
    completeVisit();
    return;
  }
  const removeButton = target.closest("[data-remove-issue]");
  if (removeButton) {
    const currentDraft = getDraft();
    currentDraft.issues = currentDraft.issues.filter((issue) => issue.id !== removeButton.dataset.removeIssue);
    quietAutoSave();
    renderAudit();
    return;
  }
  const openButton = target.closest("[data-open-report]");
  if (openButton) {
    showReport(findVisit(openButton.dataset.openReport));
    return;
  }
  const downloadButton = target.closest("[data-download-report]");
  if (downloadButton) {
    const currentDraft = getDraft();
    const item = findVisit(downloadButton.dataset.downloadReport)
      || (currentDraft.id === downloadButton.dataset.downloadReport ? currentDraft : null);
    downloadReport(item).then(() => showStatus("Report downloaded."))
      .catch((error) => showStatus(error.message, true));
  }
});

document.addEventListener("input", (event) => {
  const currentDraft = getDraft();
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
  if (target.matches("#storeName")) {
    currentDraft.storeName = target.value;
    const match = getKnownStores().find((s) => s.storeName.toLowerCase() === target.value.trim().toLowerCase());
    if (match) {
      if (match.storeCode && !$("#storeCode").value.trim()) {
        $("#storeCode").value = match.storeCode;
        currentDraft.storeCode = match.storeCode;
      }
      if (match.manager && !$("#manager").value.trim()) {
        $("#manager").value = match.manager;
        currentDraft.manager = match.manager;
      }
    }
    scheduleAutoSave();
  }
  if (target.matches("#storeCode")) {
    currentDraft.storeCode = target.value;
    const match = getKnownStores().find((s) => s.storeCode.toLowerCase() === target.value.trim().toLowerCase());
    if (match) {
      if (match.storeName && !$("#storeName").value.trim()) {
        $("#storeName").value = match.storeName;
        currentDraft.storeName = match.storeName;
      }
      if (match.manager && !$("#manager").value.trim()) {
        $("#manager").value = match.manager;
        currentDraft.manager = match.manager;
      }
    }
    scheduleAutoSave();
  }
  if (target.matches("#manager")) { currentDraft.manager = target.value; scheduleAutoSave(); }
  if (target.matches("#areaManager")) { currentDraft.areaManager = target.value; scheduleAutoSave(); }
  if (target.matches("#visitDate")) { currentDraft.date = target.value; scheduleAutoSave(); }
  if (target.matches("#focus")) { currentDraft.focus = target.value; scheduleAutoSave(); }
  if (target.matches("#audit [data-f]")) {
    const key = `${activeTab}-${activeStandardIndex}`;
    currentDraft.answers[key] = currentDraft.answers[key] || {};
    currentDraft.answers[key][target.dataset.f] = target.value;
    scheduleAutoSave();
  }
});

document.addEventListener("change", (event) => {
  const currentDraft = getDraft();
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
  if (target.matches("#storeSelect")) {
    const nameField = $("#storeNameField");
    const codeField = $("#storeCodeField");
    if (target.value === "new") {
      if (nameField.hidden) {
        $("#storeName").value = "";
        $("#storeCode").value = "";
        $("#manager").value = "";
        currentDraft.manager = "";
      }
      nameField.hidden = false;
      codeField.hidden = false;
      $("#storeName").focus();
    } else if (target.value === "") {
      nameField.hidden = true;
      codeField.hidden = true;
      $("#storeName").value = "";
      $("#storeCode").value = "";
      $("#manager").value = "";
      currentDraft.manager = "";
    } else {
      const storeIndex = Number(target.value);
      const store = getKnownStores()[storeIndex];
      if (!Number.isInteger(storeIndex) || !store) {
        showStatus("The selected saved store could not be found. Refresh the page and try again.", true);
        return;
      }
      nameField.hidden = true;
      codeField.hidden = true;
      $("#storeName").value = store.storeName;
      $("#storeCode").value = store.storeCode;
      $("#manager").value = store.manager;
      currentDraft.manager = store.manager;
    }
    quietAutoSave();
    return;
  }
  if (target.id === "importBackupInput" && target.files?.[0]) {
    importBackup(target.files[0]);
    target.value = "";
    return;
  }
  if (target.matches("#visitType")) {
    currentDraft.visitType = target.value;
    quietAutoSave();
    return;
  }
  if (target.matches("[data-action-status]")) {
    setStatus(target.dataset.actionStatus, target.value).then(() => {
      const panel = target.closest(".actionWorkspace");
      if (panel) panel.outerHTML = renderActionPanel();
      else actionPage();
    }).catch((error) => showStatus(error.message, true));
    return;
  }
  if (target.matches("[data-action-filter]")) {
    actionFilters[target.dataset.actionFilter] = target.value;
    const panel = target.closest(".actionWorkspace");
    if (panel) panel.outerHTML = renderActionPanel();
    return;
  }
  if (target.matches("[data-action-overdue]")) {
    actionFilters.overdue = target.checked;
    const panel = target.closest(".actionWorkspace");
    if (panel) panel.outerHTML = renderActionPanel();
    return;
  }
  if (target.matches("[data-photo-key]") && target.files?.length) {
    const key = target.dataset.photoKey;
    const files = [...target.files];
    trackPhotoRead(Promise.all(files.map((f) => compressPhoto(f)))).then(async (newPhotos) => {
      currentDraft.answers[key] = currentDraft.answers[key] || {};
      const existing = getAnswerPhotos(currentDraft.answers[key]);
      const combined = [...existing, ...newPhotos];
      currentDraft.answers[key].photos = combined;
      currentDraft.answers[key].photo = combined[0] || "";
      const field = target.closest(".field");
      let previewList = $(".photoPreviewList", field);
      if (!previewList) {
        previewList = document.createElement("div");
        previewList.className = "photoPreviewList";
        field.append(previewList);
      }
      previewList.innerHTML = combined
        .map((src) => `<img class="photoPreview" src="${src}" alt="Evidence photo">`)
        .join("");
      await quietAutoSave();
      showStatus(`${newPhotos.length} photo(s) attached.`);
    }).catch((error) => showStatus(error.message, true));
  }
});

document.addEventListener("submit", (event) => {
  const currentDraft = getDraft();
  if (event.target.id === "addActionForm") {
    event.preventDefault();
    (async () => {
      try {
        const form = event.target;
        const values = new FormData(form);
        const newAction = {
          id: createId(),
          visitId: currentDraft.id,
          store: String(values.get("store")).trim(),
          area: String(values.get("area")).trim(),
          issue: String(values.get("issue")).trim(),
          action: String(values.get("action")).trim(),
          owner: String(values.get("owner")).trim() || "Store Manager",
          priority: String(values.get("priority")),
          dueDate: String(values.get("dueDate")),
          status: "Open"
        };
        if (!newAction.store || !newAction.area || !newAction.issue || !newAction.action) {
          throw new Error("Complete the store, area, issue and required action fields.");
        }
        const allActions = [...actions(), newAction];
        await persistActions(allActions);
        badge();
        form.reset();
        const panel = form.closest(".actionWorkspace");
        panel.outerHTML = renderActionPanel();
        showStatus("Action added.");
      } catch (error) {
        showStatus(error.message || "The action could not be saved.", true);
      }
    })();
    return;
  }
  if (event.target.id === "issueForm") {
    event.preventDefault();
    addIssueFromForm(event.target);
    return;
  }
  if (event.target.id === "settingsForm") {
    event.preventDefault();
    (async () => {
      try {
        await persistSettings({
          areaManager: $("#settingManager").value.trim(),
          reportBrand: $("#settingBrand").value.trim() || "PnP Clothing"
        });
        showStatus("Settings saved.");
      } catch (error) {
        showStatus(error.message || "Settings could not be saved.", true);
      }
    })();
  }
});

document.addEventListener("change", (event) => {
  if (event.target.id === "statusFilter") {
    actionStatusFilter = event.target.value;
    actionPage();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") toggleSidebar(false);
});

window.addEventListener("pagehide", () => {
  quietAutoSave();
});
window.addEventListener("beforeunload", () => {
  quietAutoSave();
});

function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || location.protocol === "file:") return;

  let firstController = !navigator.serviceWorker.controller;
  let reloadStarted = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (firstController) {
      firstController = false;
      return;
    }
    if (reloadStarted) return;
    reloadStarted = true;
    quietAutoSave();
    window.location.reload();
  });

  navigator.serviceWorker.register("./service-worker.js", { updateViaCache: "none" })
    .then((registration) => {
      registration.update().catch((error) => {
        console.error("Could not check for dashboard updates.", error);
      });
      window.setInterval(() => {
        registration.update().catch((error) => {
          console.error("Could not check for dashboard updates.", error);
        });
      }, 60 * 60 * 1000);
    })
    .catch((error) => {
      console.error("Could not register the dashboard service worker.", error);
      showStatus("The dashboard opened, but app installation and automatic updates are unavailable.", true);
    });
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", registerServiceWorker, { once: true });
}

initStorage()
  .then(() => {
    badge();
    go("visit");
  })
  .catch((error) => {
    badge();
    go("visit");
    showStatus(error.message || "Saved app data could not be loaded.", true);
  });