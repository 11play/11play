
"use strict";

/* ========================================================================
   11PLAY — FRONTEND COLLECTION MANAGEMENT
   File: admin/js/admin.content.js
   Version: 4.1.1

   Manages existing Sites, Banners and News CRUD modules.
   Firestore operations remain inside AdminAPI / child modules.
   This file does not create, rename, migrate or write Firestore collections.

   Required script order:
   admin.api.js -> admin.auth.js -> admin.users.js ->
   admin.content.js -> admin.sites.js -> admin.banners.js ->
   admin.news.js -> admin.app.js

   AdminApp boots after DOMContentLoaded, so all route modules are
   available before its authentication and route initialization.
   ========================================================================= */

(function initializeAdminContent(window, document) {
    "use strict";

    const DEFAULT_COLLECTION = "sites";
    const SEARCH_DELAY_MS = 280;

    const EVENTS = Object.freeze({
        READY: "admin-content:ready",
        COLLECTION_CHANGED: "admin-content:collection-changed",
        STATE_CHANGED: "admin-content:state-changed",
        FILTER_CHANGED: "admin-content:filter-changed",
        ADD_REQUESTED: "admin-content:add-requested",
        ERROR: "admin-content:error"
    });

    const COLLECTIONS = Object.freeze({
        sites: {
            key: "sites",
            label: "Sites",
            singular: "Site",
            moduleName: "AdminSites",
            icon: "◈",
            searchSelector: "[data-site-search]",
            categoryFilter: true,
            sortFilter: false,
            statusFilter: false,
            searchPlaceholder: "বাংলা বা English-এ Site খুঁজুন...",
            addLabel: "নতুন সাইট যুক্ত করুন"
        },

        banners: {
            key: "banners",
            label: "Banners",
            singular: "Banner",
            moduleName: "AdminBanners",
            icon: "▧",
            searchSelector: "[data-banner-search]",
            categoryFilter: false,
            sortFilter: true,
            statusFilter: true,
            searchPlaceholder: "বাংলা বা English-এ Banner খুঁজুন...",
            addLabel: "নতুন Banner যুক্ত করুন"
        },

        news: {
            key: "news",
            label: "News",
            singular: "News",
            moduleName: "AdminNews",
            icon: "▤",
            searchSelector: "[data-news-search]",
            categoryFilter: false,
            sortFilter: false,
            statusFilter: true,
            searchPlaceholder: "বাংলা বা English-এ News খুঁজুন...",
            addLabel: "Add News"
        }
    });

    const SITE_CATEGORIES = Object.freeze([
        { value: "foryou", label: "For You" },
        { value: "bangla", label: "Bangla" },
        { value: "sports", label: "Sports" },
        { value: "crypto", label: "Crypto" }
    ]);

    const STATUS_OPTIONS = Object.freeze([
        { value: "all", label: "All Statuses" },
        { value: "active", label: "Active" },
        { value: "inactive", label: "Inactive" }
    ]);

    const BANNER_SORT_OPTIONS = Object.freeze([
        { value: "order", label: "Frontend Order" },
        { value: "name", label: "Site Name" }
    ]);

    function makeCollectionState() {
        return {
            initialized: false,
            loaded: false,
            loading: false,
            totalNumber: null,
            hasMore: false,
            error: null,
            updatedAt: null
        };
    }

    const state = {
        initialized: false,
        activeCollection: DEFAULT_COLLECTION,
        loading: false,
        error: null,

        collections: {
            sites: makeCollectionState(),
            banners: makeCollectionState(),
            news: makeCollectionState()
        },

        filters: {
            search: "",
            category: "all",
            status: "all",
            sort: "order"
        }
    };

    const initializedModules = new Set();
    const modulePromises = new Map();
    const moduleInstances = new Map();

    let pageElement = null;
    let workspaceElement = null;
    let feedbackElement = null;

    let smartSearchInput = null;
    let categoryFilter = null;
    let statusFilter = null;
    let sortFilter = null;

    let addButton = null;
    let addButtonLabel = null;

    let moduleHosts = {};
    let tabElements = {};

    let bound = false;

    let selectionSequence = 0;
    let smartSearchSequence = 0;
    let smartSearchTimer = null;
    let lifecycleSequence = 0;


    /* =====================================================================
       HELPERS
    ===================================================================== */

    function safeString(value, fallback = "") {
        if (value === null || value === undefined) return fallback;

        return String(value)
            .normalize("NFKC")
            .trim() || fallback;
    }

    function safeCount(value) {
        const number = Number(value);

        return Number.isFinite(number) && number >= 0
            ? Math.floor(number)
            : 0;
    }

    function formatCount(value) {
        return new Intl.NumberFormat("en-BD")
            .format(safeCount(value));
    }

    function clone(value) {
        if (value === null || value === undefined) return value;

        if (typeof window.structuredClone === "function") {
            try {
                return window.structuredClone(value);
            } catch (_) {
                // Fall through to the JSON clone.
            }
        }

        try {
            return JSON.parse(JSON.stringify(value));
        } catch (_) {
            return value;
        }
    }

    function emit(name, detail = {}) {
        window.dispatchEvent(
            new window.CustomEvent(name, {
                detail: clone(detail)
            })
        );
    }

    function isElement(value) {
        return (
            typeof window.Element !== "undefined" &&
            value instanceof window.Element
        );
    }

    function getAdminApp() {
        return window.AdminApp || null;
    }

    function isAuthorized() {
        const app = getAdminApp();

        try {
            return Boolean(
                app &&
                typeof app.isAuthorized === "function" &&
                app.isAuthorized() === true
            );
        } catch (error) {
            console.error(
                "[AdminContent] Authorization check failed.",
                error
            );

            return false;
        }
    }

    function showToast(message, options = {}) {
        const text = safeString(message);

        if (!text) return;

        const app = getAdminApp();

        if (
            app &&
            typeof app.showToast === "function"
        ) {
            app.showToast(text, options);
            return;
        }

        (options.type === "error" ? console.error : console.info)
            .call(console, "[AdminContent]", text);
    }

    function normalizeError(error) {
        const rawCode = safeString(error && error.code);

        return {
            code: rawCode.includes("/")
                ? rawCode.split("/").pop()
                : rawCode || "admin-content-error",

            message: safeString(error && error.message) ||
                "The operation could not be completed."
        };
    }

    function setFeedback(message, type = "info") {
        if (!feedbackElement) return;

        feedbackElement.textContent = safeString(message);
        feedbackElement.dataset.state = type;
        feedbackElement.hidden = !message;
    }

    function handleAsyncResult(result, context) {
        if (result && typeof result.then === "function") {
            result.catch(error => {
                console.error(
                    `[AdminContent] ${context} failed.`,
                    error
                );
            });
        }

        return result;
    }


    /* =====================================================================
       PAGE AND WORKSPACE
    ===================================================================== */

    function preparePage() {
        const dashboard = document.querySelector(
            "[data-admin-dashboard]"
        );

        const contentArea =
            dashboard?.querySelector(".admin-content") ||
            document.querySelector(".admin-content");

        if (!contentArea) {
            console.error(
                "[AdminContent] Admin content container was not found."
            );

            return false;
        }

        pageElement = document.querySelector(
            '[data-admin-page="content"]'
        );

        if (!pageElement) {
            pageElement = document.createElement("section");

            pageElement.dataset.adminPage = "content";

            pageElement.className =
                "admin-page admin-content-page";

            pageElement.id = "admin-content-page";
            pageElement.hidden = true;

            pageElement.setAttribute(
                "aria-hidden",
                "true"
            );
        }

        if (!contentArea.contains(pageElement)) {
            contentArea.appendChild(pageElement);
        }

        pageElement.classList.add(
            "admin-page",
            "admin-content-page"
        );

        if (!pageElement.id) {
            pageElement.id = "admin-content-page";
        }

        return true;
    }


    function buildWorkspace() {
        if (!pageElement) return false;

        if (
            pageElement.querySelector(
                "[data-admin-content-root]"
            )
        ) {
            cacheElements();
            return true;
        }

        pageElement.innerHTML = `
            <div class="admin-page-back">

                <a href="#dashboard"
                   data-admin-route="dashboard">

                    <span aria-hidden="true">←</span>
                    Back to Admin Dashboard

                </a>

            </div>

            <div class="admin-content-manager"
                 data-admin-content-root>

                <section class="admin-content-collection-section">

                    <header class="admin-content-collection-heading">
                        <h2>Frontend Collection</h2>
                    </header>

                    <div class="admin-content-collection-tabs"
                         role="tablist"
                         aria-label="Frontend Collections">

                        <button
                            type="button"
                            class="admin-content-collection-tab is-active"
                            id="admin-content-tab-sites"
                            role="tab"
                            aria-selected="true"
                            aria-controls="admin-content-panel-sites"
                            data-admin-content-tab="sites">

                            <span aria-hidden="true">◈</span>
                            <span>Sites</span>

                        </button>

                        <button
                            type="button"
                            class="admin-content-collection-tab"
                            id="admin-content-tab-banners"
                            role="tab"
                            aria-selected="false"
                            aria-controls="admin-content-panel-banners"
                            data-admin-content-tab="banners"
                            tabindex="-1">

                            <span aria-hidden="true">▧</span>
                            <span>Banners</span>

                        </button>

                        <button
                            type="button"
                            class="admin-content-collection-tab"
                            id="admin-content-tab-news"
                            role="tab"
                            aria-selected="false"
                            aria-controls="admin-content-panel-news"
                            data-admin-content-tab="news"
                            tabindex="-1">

                            <span aria-hidden="true">▤</span>
                            <span>News</span>

                        </button>

                    </div>

                    <div class="admin-content-search-row"
                         data-admin-content-search-row>

                        <div class="admin-content-control admin-content-search-control">

                            <label for="admin-content-smart-search-input">
                                Smart Search
                            </label>

                            <div class="admin-content-input-wrap">

                                <span
                                    class="admin-content-input-wrap__icon"
                                    aria-hidden="true">⌕</span>

                                <input
                                    type="search"
                                    id="admin-content-smart-search-input"
                                    class="admin-content-input"
                                    data-admin-content-smart-search
                                    placeholder="বাংলা বা English-এ Site খুঁজুন..."
                                    autocomplete="off"
                                    maxlength="160">

                            </div>

                        </div>

                    </div>

                    <div class="admin-content-filters-row"
                         data-admin-content-filters>

                        <div
                            class="admin-content-control admin-content-category-filter"
                            data-admin-content-category-wrap>

                            <label for="admin-content-category-filter">
                                Category
                            </label>

                            <select
                                id="admin-content-category-filter"
                                class="admin-content-input"
                                data-admin-content-category-filter>

                                <option value="all">All Categories</option>

                                ${SITE_CATEGORIES.map(option =>
                                    `<option value="${option.value}">${option.label}</option>`
                                ).join("")}

                            </select>

                        </div>

                        <div
                            class="admin-content-control admin-content-sort-filter"
                            data-admin-content-sort-wrap
                            hidden>

                            <label for="admin-content-sort-filter">
                                Sort Banners
                            </label>

                            <select
                                id="admin-content-sort-filter"
                                class="admin-content-input"
                                data-admin-content-sort-filter>

                                ${BANNER_SORT_OPTIONS.map(option =>
                                    `<option value="${option.value}">${option.label}</option>`
                                ).join("")}

                            </select>

                        </div>

                        <div
                            class="admin-content-control admin-content-status-filter"
                            data-admin-content-status-wrap
                            hidden>

                            <label for="admin-content-status-filter">
                                Status
                            </label>

                            <select
                                id="admin-content-status-filter"
                                class="admin-content-input"
                                data-admin-content-status-filter>

                                ${STATUS_OPTIONS.map(option =>
                                    `<option value="${option.value}">${option.label}</option>`
                                ).join("")}

                            </select>

                        </div>

                    </div>

                    <div class="admin-content-add-row">

                        <button
                            type="button"
                            class="admin-content-btn admin-content-btn--primary admin-content-add-button"
                            data-admin-content-add
                            aria-label="নতুন সাইট যুক্ত করুন">

                            <span aria-hidden="true">＋</span>

                            <span data-admin-content-add-label>
                                নতুন সাইট যুক্ত করুন
                            </span>

                        </button>

                    </div>

                    <div
                        class="admin-content-module-hosts"
                        data-admin-content-module-hosts>

                        <section
                            class="admin-content-module-host"
                            id="admin-content-panel-sites"
                            role="tabpanel"
                            aria-labelledby="admin-content-tab-sites"
                            data-admin-content-module="sites">
                        </section>

                        <section
                            class="admin-content-module-host"
                            id="admin-content-panel-banners"
                            role="tabpanel"
                            aria-labelledby="admin-content-tab-banners"
                            data-admin-content-module="banners"
                            hidden>
                        </section>

                        <section
                            class="admin-content-module-host"
                            id="admin-content-panel-news"
                            role="tabpanel"
                            aria-labelledby="admin-content-tab-news"
                            data-admin-content-module="news"
                            hidden>
                        </section>

                    </div>

                </section>

                <p
                    class="admin-content-updated-at"
                    data-admin-content-feedback
                    aria-live="polite"
                    aria-atomic="true"
                    hidden>
                </p>

            </div>
        `;

        cacheElements();

        return true;
    }


    function cacheElements() {
        workspaceElement = pageElement?.querySelector(
            "[data-admin-content-root]"
        ) || null;

        if (!workspaceElement) return;

        feedbackElement = workspaceElement.querySelector(
            "[data-admin-content-feedback]"
        );

        smartSearchInput = workspaceElement.querySelector(
            "[data-admin-content-smart-search]"
        );

        categoryFilter = workspaceElement.querySelector(
            "[data-admin-content-category-filter]"
        );

        statusFilter = workspaceElement.querySelector(
            "[data-admin-content-status-filter]"
        );

        sortFilter = workspaceElement.querySelector(
            "[data-admin-content-sort-filter]"
        );

        addButton = workspaceElement.querySelector(
            "[data-admin-content-add]"
        );

        addButtonLabel = workspaceElement.querySelector(
            "[data-admin-content-add-label]"
        );

        moduleHosts = {};
        tabElements = {};

        Object.keys(COLLECTIONS).forEach(key => {

            moduleHosts[key] = workspaceElement.querySelector(
                `[data-admin-content-module="${key}"]`
            );

            tabElements[key] = workspaceElement.querySelector(
                `[data-admin-content-tab="${key}"]`
            );

        });
    }


    /* =====================================================================
       CHILD MODULES — NO FIRESTORE OPERATIONS IN THIS FILE
    ===================================================================== */

    function getCollectionModule(collection) {
        const definition = COLLECTIONS[collection];

        if (!definition) {
            throw new Error(
                `Unsupported collection: ${collection}`
            );
        }

        const module = window[definition.moduleName];

        if (!module) {
            throw new Error(
                `${definition.moduleName} is not loaded. Check admin/index.html script order.`
            );
        }

        ["init", "refresh", "getState"].forEach(method => {

            if (typeof module[method] !== "function") {
                throw new Error(
                    `${definition.moduleName}.${method}() is required.`
                );
            }

        });

        return module;
    }


    function getModuleSnapshot(collection) {
        const module = moduleInstances.get(collection);

        if (!module) return null;

        try {
            return module.getState() || null;
        } catch (error) {
            console.warn(
                `[AdminContent] Could not read ${collection} state.`,
                error
            );

            return null;
        }
    }


    /*
     * FIXED:
     * Never hide input.parentElement as a fallback.
     *
     * The Banner module places [data-banner-search] directly inside
     * [data-banners-workspace]. Hiding its parent hides the entire Banner
     * workspace, including the list and create dialog.
     *
     * Hide only a dedicated .admin-content-control wrapper, if present.
     * Otherwise hide only the search input itself.
     */

    function hideInternalSearchControl(collection) {
        const host = moduleHosts[collection];
        const selector = COLLECTIONS[collection]?.searchSelector;

        if (!host || !selector) return;

        const input = host.querySelector(selector);

        if (!input) return;

        const wrapper = input.closest(".admin-content-control");

        if (wrapper && host.contains(wrapper)) {
            wrapper.hidden = true;
        } else {
            input.hidden = true;
        }

        input.setAttribute("aria-hidden", "true");

        if ("tabIndex" in input) {
            input.tabIndex = -1;
        }
    }


    function hideInternalAddControls(collection) {
        const host = moduleHosts[collection];

        if (!host) return;

        const selectors = [
            "[data-admin-add]",
            "[data-admin-create]",
            "[data-site-add]",
            "[data-banner-add]",
            "[data-news-add]",
            "[data-admin-site-add]",
            "[data-admin-banner-add]",
            "[data-admin-news-add]",
            "[data-admin-open-add]",
            "[data-admin-open-create]"
        ];

        host.querySelectorAll(selectors.join(",")).forEach(element => {

            if (
                element.closest(
                    "form, dialog, [role='dialog'], .admin-modal, .admin-dialog"
                )
            ) {
                return;
            }

            element.hidden = true;

            element.setAttribute(
                "aria-hidden",
                "true"
            );

            if ("tabIndex" in element) {
                element.tabIndex = -1;
            }

        });
    }


    function findExistingAddControl(collection) {
        const host = moduleHosts[collection];

        if (!host) return null;

        const preferred = {
            sites: [
                "[data-site-add]",
                "[data-admin-site-add]"
            ],

            banners: [
                "[data-banner-add]",
                "[data-admin-banner-add]"
            ],

            news: [
                "[data-news-add]",
                "[data-admin-news-add]"
            ]
        };

        const selectors = [

            ...(preferred[collection] || []),

            "[data-site-add]",
            "[data-banner-add]",
            "[data-news-add]",

            "[data-admin-site-add]",
            "[data-admin-banner-add]",
            "[data-admin-news-add]",

            "[data-admin-add]",
            "[data-admin-create]",

            "[data-action='add']",
            "[data-action='create']",

            "[data-admin-open-add]",
            "[data-admin-open-create]"

        ];

        for (const selector of selectors) {

            const candidates = host.querySelectorAll(selector);

            for (const element of candidates) {

                if (
                    !element.disabled &&
                    !element.closest(
                        "form, dialog, [role='dialog'], .admin-modal, .admin-dialog"
                    )
                ) {
                    return element;
                }

            }
        }

        const addPattern = /\b(add|create|new)\b/i;

        for (const element of host.querySelectorAll(
            "button, a, [role='button']"
        )) {

            if (
                !element.disabled &&
                addPattern.test(safeString(element.textContent))
            ) {
                return element;
            }

        }

        return null;
    }


    async function initializeCollectionModule(collection) {

        if (initializedModules.has(collection)) {
            return moduleInstances.get(collection);
        }

        if (modulePromises.has(collection)) {
            return modulePromises.get(collection);
        }

        const lifecycleId = lifecycleSequence;

        const promise = (async () => {

            const module = getCollectionModule(collection);
            const host = moduleHosts[collection];
            const definition = COLLECTIONS[collection];

            if (!host) {
                throw new Error(
                    `The ${collection} content panel is unavailable.`
                );
            }

            if (!isAuthorized()) {
                throw new Error(
                    "Verified Admin access is required."
                );
            }

            await module.init({

                container: host,

                collection,

                label: definition.label,

                singular: definition.singular,

                description: "",

                autoLoad: false,

                onStateChange: snapshot => {

                    renderCollectionSummary(
                        collection,
                        snapshot
                    );

                    updateCategoryOptions(
                        collection,
                        snapshot
                    );

                    hideInternalSearchControl(collection);
                    hideInternalAddControls(collection);

                },

                notify: (message, options = {}) => {
                    showToast(message, options);
                }

            });

            if (lifecycleId !== lifecycleSequence) {

                if (typeof module.destroy === "function") {
                    module.destroy();
                }

                throw new Error(
                    "Collection initialization was cancelled."
                );
            }

            if (!isAuthorized()) {

                if (typeof module.destroy === "function") {
                    module.destroy();
                }

                throw new Error(
                    "Admin authorization is no longer active."
                );
            }

            moduleInstances.set(collection, module);
            initializedModules.add(collection);

            state.collections[collection].initialized = true;

            hideInternalSearchControl(collection);
            hideInternalAddControls(collection);

            const snapshot = module.getState();

            renderCollectionSummary(
                collection,
                snapshot
            );

            updateCategoryOptions(
                collection,
                snapshot
            );

            applyCurrentFilters(
                collection,
                { skipStatus: true }
            );

            return module;

        })();

        modulePromises.set(collection, promise);

        try {
            return await promise;
        } finally {
            if (modulePromises.get(collection) === promise) {
                modulePromises.delete(collection);
            }
        }
    }


    /* =====================================================================
       STATE AND COLLECTION COUNTS
    ===================================================================== */

    function extractTotalNumber(source) {
        if (!source || typeof source !== "object") {
            return null;
        }

        const candidates = [

            source.totalNumber,
            source.totalCount,
            source.totalRecords,
            source.totalDocuments,
            source.totalItems,
            source.total,

            source.pagination?.totalNumber,
            source.pagination?.totalCount,
            source.pagination?.total,

            source.meta?.totalNumber,
            source.meta?.totalCount,
            source.meta?.total,

            source.stats?.totalNumber,
            source.stats?.totalCount,
            source.stats?.total,

            source.summary?.totalNumber,
            source.summary?.totalCount,
            source.summary?.total

        ];

        for (const candidate of candidates) {

            if (
                candidate !== undefined &&
                candidate !== null &&
                Number.isFinite(Number(candidate)) &&
                Number(candidate) >= 0
            ) {
                return safeCount(candidate);
            }

        }

        if (
            Array.isArray(source.items) &&
            source.hasMore === false
        ) {
            return source.items.length;
        }

        return null;
    }


    function renderCollectionSummary(collection, snapshot = null) {
        const collectionState = state.collections[collection];

        if (!collectionState) return;

        const source =
            snapshot ||
            getModuleSnapshot(collection) ||
            {};

        const totalNumber = extractTotalNumber(source);

        if (totalNumber !== null) {
            collectionState.totalNumber = totalNumber;
        }

        if (source.loaded === true) {
            collectionState.loaded = true;
        }

        if (
            Object.prototype.hasOwnProperty.call(
                source,
                "loading"
            )
        ) {
            collectionState.loading = source.loading === true;
        }

        if (
            Object.prototype.hasOwnProperty.call(
                source,
                "error"
            )
        ) {
            collectionState.error = source.error || null;
        }

        if (
            Object.prototype.hasOwnProperty.call(
                source,
                "hasMore"
            )
        ) {
            collectionState.hasMore = source.hasMore === true;
        }

        if (source.updatedAt || source.lastUpdatedAt) {
            collectionState.updatedAt =
                source.updatedAt || source.lastUpdatedAt;
        }

        emit(EVENTS.STATE_CHANGED, getState());
    }


    function renderAllSummaries() {
        Object.keys(COLLECTIONS).forEach(key => {
            renderCollectionSummary(key);
        });
    }


    function getState() {
        return clone({

            initialized: state.initialized,

            activeCollection: state.activeCollection,

            loading: state.loading,

            error: state.error,

            filters: state.filters,

            collections: state.collections

        });
    }


    /* =====================================================================
       TABS AND FILTER CONTROLS
    ===================================================================== */

    function renderActiveCollection(collection) {
        if (!workspaceElement || !COLLECTIONS[collection]) return;

        Object.keys(COLLECTIONS).forEach(key => {

            const active = key === collection;

            const tab = tabElements[key];
            const host = moduleHosts[key];

            if (tab) {

                tab.classList.toggle("is-active", active);

                tab.setAttribute(
                    "aria-selected",
                    active ? "true" : "false"
                );

                tab.tabIndex = active ? 0 : -1;
            }

            if (host) {

                host.hidden = !active;

                host.setAttribute(
                    "aria-hidden",
                    active ? "false" : "true"
                );
            }

        });

        const definition = COLLECTIONS[collection];

        const categoryWrap = categoryFilter?.closest(
            "[data-admin-content-category-wrap]"
        );

        const sortWrap = sortFilter?.closest(
            "[data-admin-content-sort-wrap]"
        );

        const statusWrap = statusFilter?.closest(
            "[data-admin-content-status-wrap]"
        );

        if (categoryWrap) {
            categoryWrap.hidden =
                definition.categoryFilter !== true;
        }

        if (sortWrap) {
            sortWrap.hidden =
                definition.sortFilter !== true;
        }

        if (statusWrap) {
            statusWrap.hidden =
                definition.statusFilter !== true;
        }

        if (!definition.categoryFilter) {

            state.filters.category = "all";

            if (categoryFilter) {
                categoryFilter.value = "all";
            }
        }

        if (!definition.sortFilter) {

            state.filters.sort = "order";

            if (sortFilter) {
                sortFilter.value = "order";
            }
        }

        if (!definition.statusFilter) {

            state.filters.status = "all";

            if (statusFilter) {
                statusFilter.value = "all";
            }
        }

        if (smartSearchInput) {
            smartSearchInput.placeholder =
                definition.searchPlaceholder;
        }

        if (addButtonLabel) {
            addButtonLabel.textContent =
                definition.addLabel;
        }

        if (addButton) {
            addButton.setAttribute(
                "aria-label",
                definition.addLabel
            );
        }

        if (categoryFilter) {
            categoryFilter.value = state.filters.category;
        }

        if (sortFilter) {
            sortFilter.value = state.filters.sort;
        }

        if (statusFilter) {
            statusFilter.value = state.filters.status;
        }
    }


    function updateCategoryOptions(collection, snapshot = null) {
        if (
            collection !== "sites" ||
            !categoryFilter
        ) {
            return;
        }

        // Sites use boolean category fields:
        // foryou, bangla, sports and crypto.

        const currentValue =
            state.filters.category ||
            categoryFilter.value ||
            "all";

        categoryFilter.innerHTML =
            '<option value="all">All Categories</option>';

        SITE_CATEGORIES.forEach(category => {

            const option = document.createElement("option");

            option.value = category.value;
            option.textContent = category.label;

            categoryFilter.appendChild(option);

        });

        const allowed = [
            "all",
            ...SITE_CATEGORIES.map(item => item.value)
        ];

        categoryFilter.value = allowed.includes(currentValue)
            ? currentValue
            : "all";

        state.filters.category = categoryFilter.value;
    }


    /* =====================================================================
       MODULE FILTER INTEGRATION
    ===================================================================== */

    function applyCurrentFilters(collection, options = {}) {

        if (!COLLECTIONS[collection]) return;

        const module = moduleInstances.get(collection);

        if (!module) return;

        const definition = COLLECTIONS[collection];

        const filters = {

            collection,

            search: state.filters.search,

            category: definition.categoryFilter
                ? state.filters.category
                : "all",

            status: definition.statusFilter
                ? state.filters.status
                : "all",

            sort: definition.sortFilter
                ? state.filters.sort
                : "order"

        };

        // SITES CATEGORY FILTER

        if (
            collection === "sites" &&
            typeof module.setCategoryFilter === "function"
        ) {
            try {
                module.setCategoryFilter(filters.category);
            } catch (error) {
                console.warn(
                    "[AdminContent] Sites category filter failed.",
                    error
                );
            }
        }

        // BANNERS SORT AND STATUS FILTERS

        if (collection === "banners") {

            if (typeof module.setSortMode === "function") {
                try {
                    module.setSortMode(filters.sort);
                } catch (error) {
                    console.warn(
                        "[AdminContent] Banners sort filter failed.",
                        error
                    );
                }
            }

            if (
                options.skipStatus !== true &&
                typeof module.setActiveFilter === "function"
            ) {
                try {
                    const snapshot = module.getState?.() || {};

                    if (snapshot.activeFilter !== filters.status) {

                        handleAsyncResult(
                            module.setActiveFilter(filters.status),
                            "Banners status filter"
                        );

                    }

                } catch (error) {
                    console.warn(
                        "[AdminContent] Banners status filter failed.",
                        error
                    );
                }
            }
        }

        // NEWS FILTERS

        if (
            collection === "news" &&
            typeof module.setFilters === "function"
        ) {
            try {
                module.setFilters({
                    search: filters.search,
                    category: "all",
                    status: filters.status
                });
            } catch (error) {
                console.warn(
                    "[AdminContent] News filters failed.",
                    error
                );
            }
        }

        const host = moduleHosts[collection];

        if (host) {

            host.dispatchEvent(
                new window.CustomEvent(
                    "admin-content:filters-changed",
                    {
                        bubbles: true,
                        detail: filters
                    }
                )
            );
        }

        emit(EVENTS.FILTER_CHANGED, filters);
    }


    function updateFilterState() {

        const parsed = parseSmartSearch(
            smartSearchInput?.value || ""
        );

        state.filters.search = parsed.query;

        state.filters.category =
            categoryFilter?.value || "all";

        state.filters.status =
            statusFilter?.value || "all";

        state.filters.sort =
            sortFilter?.value || "order";

        const definition = COLLECTIONS[state.activeCollection];

        if (!definition.categoryFilter) {
            state.filters.category = "all";
        }

        if (!definition.statusFilter) {
            state.filters.status = "all";
        }

        if (!definition.sortFilter) {
            state.filters.sort = "order";
        }

        applyCurrentFilters(state.activeCollection);
    }


    /* =====================================================================
       COLLECTION SELECTION AND REFRESH
    ===================================================================== */

    async function selectCollection(collection, options = {}) {

        const key = safeString(collection).toLowerCase();

        if (!COLLECTIONS[key]) {
            throw new Error(
                `Unknown content collection: ${key}`
            );
        }

        const requestId = ++selectionSequence;

        state.activeCollection = key;
        state.error = null;
        state.loading = true;

        renderActiveCollection(key);
        setFeedback("");

        try {

            const module =
                await initializeCollectionModule(key);

            if (requestId !== selectionSequence) {
                return getState();
            }

            const collectionState =
                state.collections[key];

            collectionState.loading = true;

            const needsFirstLoad =
                collectionState.loaded !== true;

            if (
                options.force === true ||
                needsFirstLoad
            ) {

                // Banners applies status on the server.
                // Apply a non-default status through its public method
                // so the first load is not duplicated.

                if (
                    key === "banners" &&
                    needsFirstLoad &&
                    state.filters.status !== "all" &&
                    typeof module.setActiveFilter === "function"
                ) {

                    await module.setActiveFilter(
                        state.filters.status
                    );

                } else {

                    await module.refresh({
                        force: true
                    });

                }

            }

            if (requestId !== selectionSequence) {
                return getState();
            }

            hideInternalSearchControl(key);
            hideInternalAddControls(key);

            collectionState.loaded = true;
            collectionState.loading = false;
            collectionState.error = null;

            state.loading = false;

            const snapshot = module.getState();

            renderCollectionSummary(key, snapshot);

            updateCategoryOptions(key, snapshot);

            applyCurrentFilters(key);

            emit(EVENTS.COLLECTION_CHANGED, {
                collection: key,
                state: getState()
            });

        } catch (error) {

            if (requestId === selectionSequence) {

                const normalized = normalizeError(error);

                state.error = normalized;
                state.loading = false;

                state.collections[key].loading = false;
                state.collections[key].error = normalized;

                setFeedback(
                    normalized.message,
                    "error"
                );

                emit(EVENTS.ERROR, {
                    collection: key,
                    error: normalized
                });

                showToast(normalized.message, {
                    type: "error"
                });
            }

            throw error;

        } finally {

            if (requestId === selectionSequence) {
                state.loading = false;
            }

        }

        return getState();
    }


    async function refresh(options = {}) {

        if (!state.initialized) {
            return init();
        }

        const collection = state.activeCollection;
        const selectionId = selectionSequence;

        const collectionState =
            state.collections[collection];

        const module =
            await initializeCollectionModule(collection);

        if (selectionId !== selectionSequence) {
            return getState();
        }

        collectionState.loading = true;
        collectionState.error = null;

        state.error = null;
        state.loading = true;

        try {

            const result = await module.refresh({
                force: options.force !== false
            });

            hideInternalSearchControl(collection);
            hideInternalAddControls(collection);

            collectionState.loaded = true;
            collectionState.loading = false;
            collectionState.error = null;

            if (selectionId === selectionSequence) {
                state.loading = false;
                state.error = null;
            }

            const snapshot = module.getState();

            renderCollectionSummary(
                collection,
                snapshot
            );

            updateCategoryOptions(
                collection,
                snapshot
            );

            applyCurrentFilters(collection);

            setFeedback(
                `${COLLECTIONS[collection].label} refreshed.`,
                "success"
            );

            return result;

        } catch (error) {

            const normalized = normalizeError(error);

            collectionState.loading = false;
            collectionState.error = normalized;

            if (selectionId === selectionSequence) {
                state.loading = false;
                state.error = normalized;
            }

            renderCollectionSummary(
                collection,
                module.getState()
            );

            setFeedback(
                normalized.message,
                "error"
            );

            emit(EVENTS.ERROR, {
                collection,
                error: normalized
            });

            throw error;

        } finally {

            if (selectionId === selectionSequence) {
                state.loading = false;
            }

        }
    }


    /* =====================================================================
       ADD FORM
    ===================================================================== */

    async function openAddPopup(collection) {

        const key = safeString(collection).toLowerCase();

        if (!COLLECTIONS[key]) {
            return false;
        }

        if (!isAuthorized()) {
            const error = new Error(
                "Verified Admin access is required."
            );

            showToast(error.message, {
                type: "error"
            });

            return false;
        }

        try {

            /*
             * Initialize the child module before trying to load its list.
             * The create form is part of the child module's markup and does
             * not require a successful Firestore list request.
             */

            let module = await initializeCollectionModule(key);

            if (!isAuthorized()) {
                throw new Error(
                    "Verified Admin access is required."
                );
            }

            /*
             * Try to activate/load the selected collection.
             *
             * IMPORTANT:
             * A failed list request must not prevent an Admin from opening
             * the create form. This is especially important when Firestore
             * contains older documents, a missing index, or a temporary
             * read-permission/network problem.
             */

            try {

                await selectCollection(key);

            } catch (loadError) {

                console.warn(
                    `[AdminContent] ${key} list could not be loaded before opening its create form. The create form will still be opened.`,
                    loadError
                );

                const normalizedLoadError =
                    normalizeError(loadError);

                setFeedback(
                    `${COLLECTIONS[key].label} list could not be loaded: ${normalizedLoadError.message}. You can still try adding a new item.`,
                    "warning"
                );

            }

            if (!isAuthorized()) {
                throw new Error(
                    "Admin authorization is no longer active."
                );
            }

            /*
             * Re-read the registered module after collection selection.
             * This prevents using a stale reference if the module lifecycle
             * was reset while the collection was being selected.
             */

            module = moduleInstances.get(key) || module;

            if (!module) {
                throw new Error(
                    `${COLLECTIONS[key].moduleName} is unavailable.`
                );
            }

            const openMethods = [
                "openCreateDialog",
                "openCreateForm",
                "openCreateModal",
                "openAddModal",
                "showCreateModal",
                "showAddModal",
                "openAddDialog",
                "openCreatePopup",
                "openAddPopup",
                "showCreateForm",
                "openNewDialog",
                "openNewForm",
                "showNewModal"
            ];

            /*
             * Prefer the documented public create method.
             * A method returning false means it did not open the form;
             * do not report success in that case.
             */

            for (const method of openMethods) {

                if (typeof module[method] !== "function") {
                    continue;
                }

                try {

                    const result = await module[method]();

                    if (result === false) {
                        console.warn(
                            `[AdminContent] ${COLLECTIONS[key].moduleName}.${method}() returned false. Trying the next available create method.`
                        );

                        continue;
                    }

                    emit(EVENTS.ADD_REQUESTED, {
                        collection: key,
                        method
                    });

                    return true;

                } catch (methodError) {

                    console.warn(
                        `[AdminContent] ${COLLECTIONS[key].moduleName}.${method}() failed; trying the next available create method.`,
                        methodError
                    );

                }
            }

            /*
             * Compatibility fallback for older child modules that expose
             * an Add/Create button instead of a public dialog method.
             */

            const addControl = findExistingAddControl(key);

            if (addControl) {

                addControl.click();

                emit(EVENTS.ADD_REQUESTED, {
                    collection: key,
                    fallback: "existing-add-control"
                });

                return true;
            }

            /*
             * Do not silently claim that the popup opened if no public
             * method or fallback control was available.
             */

            const error = new Error(
                `The ${COLLECTIONS[key].singular} create form could not be opened. Check the ${COLLECTIONS[key].moduleName} create-dialog implementation.`
            );

            setFeedback(error.message, "error");

            showToast(error.message, {
                type: "error"
            });

            emit(EVENTS.ERROR, {
                collection: key,
                error: normalizeError(error)
            });

            return false;

        } catch (error) {

            const normalized = normalizeError(error);

            setFeedback(
                normalized.message,
                "error"
            );

            showToast(normalized.message, {
                type: "error"
            });

            console.error(
                `[AdminContent] Could not open ${key} creation form.`,
                error
            );

            return false;
        }
    }


    /* =====================================================================
       SMART SEARCH
    ===================================================================== */

    function parseSmartSearch(value) {

        const raw = safeString(value);
        const lower = raw.toLocaleLowerCase();

        const prefixes = [

            {
                collection: "sites",
                words: [
                    "site",
                    "sites",
                    "website",
                    "websites",
                    "সাইট",
                    "সাইটে",
                    "সাইটসমূহ"
                ]
            },

            {
                collection: "banners",
                words: [
                    "banner",
                    "banners",
                    "ব্যানার"
                ]
            },

            {
                collection: "news",
                words: [
                    "news",
                    "নিউজ",
                    "খবর"
                ]
            }

        ];

        for (const group of prefixes) {

            for (const word of group.words) {

                const prefix = word.toLocaleLowerCase();

                if (lower === prefix) {
                    return {
                        collection: group.collection,
                        query: "",
                        explicit: true
                    };
                }

                if (
                    lower.startsWith(`${prefix}:`) ||
                    lower.startsWith(`${prefix}：`)
                ) {
                    return {
                        collection: group.collection,
                        query: raw.slice(word.length + 1).trim(),
                        explicit: true
                    };
                }

                if (lower.startsWith(`${prefix} `)) {
                    return {
                        collection: group.collection,
                        query: raw.slice(word.length).trim(),
                        explicit: true
                    };
                }

            }
        }

        return {
            collection: state.activeCollection,
            query: raw,
            explicit: false
        };
    }


    function findCollectionSearchInput(collection) {

        const host = moduleHosts[collection];

        if (!host) return null;

        return (
            host.querySelector(
                COLLECTIONS[collection].searchSelector
            ) ||

            host.querySelector(
                'input[type="search"]'
            ) ||

            host.querySelector(
                'input[placeholder*="Search" i]'
            ) ||

            null
        );
    }


    function applyCollectionSearch(collection, query) {

        const value = safeString(query);
        const module = moduleInstances.get(collection);

        if (
            module &&
            typeof module.setSearchQuery === "function"
        ) {
            try {

                // The parent already debounced input.
                // Execute the child search immediately.

                handleAsyncResult(
                    module.setSearchQuery(value, {
                        immediate: true
                    }),
                    `${collection} search`
                );

                return true;

            } catch (error) {

                console.warn(
                    `[AdminContent] ${collection} search API failed; using its search input instead.`,
                    error
                );

            }
        }

        const input = findCollectionSearchInput(collection);

        if (!input) return false;

        if (input.value !== value) {
            input.value = value;
        }

        input.dispatchEvent(
            new window.Event("input", {
                bubbles: true
            })
        );

        return true;
    }


    function cancelPendingSmartSearch() {

        if (smartSearchTimer) {
            window.clearTimeout(smartSearchTimer);
            smartSearchTimer = null;
        }

        smartSearchSequence += 1;
    }


    function scheduleSmartSearch() {

        if (smartSearchTimer) {
            window.clearTimeout(smartSearchTimer);
        }

        const requestId = ++smartSearchSequence;

        smartSearchTimer = window.setTimeout(() => {

            smartSearchTimer = null;

            void applySmartSearch(requestId);

        }, SEARCH_DELAY_MS);
    }


    async function applySmartSearch(requestId) {

        const parsed = parseSmartSearch(
            smartSearchInput?.value || ""
        );

        try {

            if (
                state.activeCollection !== parsed.collection ||
                !initializedModules.has(parsed.collection)
            ) {
                await selectCollection(parsed.collection);
            }

            if (requestId !== smartSearchSequence) {
                return;
            }

            state.filters.search = parsed.query;

            if (smartSearchInput && parsed.explicit) {
                smartSearchInput.value = parsed.query;
            }

            applyCollectionSearch(
                parsed.collection,
                parsed.query
            );

            applyCurrentFilters(parsed.collection);

            emit(EVENTS.FILTER_CHANGED, {
                collection: parsed.collection,
                search: parsed.query
            });

        } catch (error) {

            if (requestId === smartSearchSequence) {

                const normalized = normalizeError(error);

                setFeedback(
                    normalized.message,
                    "error"
                );
            }
        }
    }


    async function selectCollectionManually(collection) {

        const key = safeString(collection).toLowerCase();

        if (!COLLECTIONS[key]) return;

        cancelPendingSmartSearch();

        const parsed = parseSmartSearch(
            smartSearchInput?.value || ""
        );

        const query = parsed.explicit
            ? parsed.query
            : safeString(smartSearchInput?.value);

        if (smartSearchInput) {
            smartSearchInput.value = query;
        }

        state.filters.search = query;

        try {

            await selectCollection(key);

            if (state.activeCollection !== key) {
                return;
            }

            applyCollectionSearch(key, query);
            applyCurrentFilters(key);

        } catch (error) {

            const normalized = normalizeError(error);

            setFeedback(
                normalized.message,
                "error"
            );

            console.error(
                `[AdminContent] ${key} selection failed.`,
                error
            );
        }
    }


    /* =====================================================================
       EVENT HANDLERS AND BINDING
    ===================================================================== */

    function handleWorkspaceInput(event) {

        if (
            isElement(event.target) &&
            event.target.matches(
                "[data-admin-content-smart-search]"
            )
        ) {
            scheduleSmartSearch();
        }
    }


    function handleWorkspaceChange(event) {

        if (!isElement(event.target)) return;

        if (
            event.target.matches(
                "[data-admin-content-category-filter], " +
                "[data-admin-content-status-filter], " +
                "[data-admin-content-sort-filter]"
            )
        ) {
            updateFilterState();
        }
    }


    function handleWorkspaceClick(event) {

        if (!isElement(event.target)) return;

        const addControl = event.target.closest(
            "[data-admin-content-add]"
        );

        if (
            addControl &&
            workspaceElement.contains(addControl)
        ) {
            event.preventDefault();

            void openAddPopup(state.activeCollection);

            return;
        }

        const tab = event.target.closest(
            "[data-admin-content-tab]"
        );

        if (
            tab &&
            workspaceElement.contains(tab)
        ) {
            event.preventDefault();

            void selectCollectionManually(
                tab.dataset.adminContentTab
            );
        }
    }


    function handleWorkspaceKeydown(event) {

        if (!isElement(event.target)) return;

        const tab = event.target.closest(
            "[data-admin-content-tab]"
        );

        if (
            !tab ||
            !workspaceElement.contains(tab)
        ) {
            return;
        }

        if (
            !["ArrowLeft", "ArrowRight", "Home", "End"]
                .includes(event.key)
        ) {
            return;
        }

        event.preventDefault();

        const tabs = Array.from(
            workspaceElement.querySelectorAll(
                "[data-admin-content-tab]"
            )
        );

        const index = tabs.indexOf(tab);

        let nextIndex = index;

        if (event.key === "ArrowRight") {
            nextIndex = (index + 1) % tabs.length;
        }

        if (event.key === "ArrowLeft") {
            nextIndex = (index - 1 + tabs.length) % tabs.length;
        }

        if (event.key === "Home") {
            nextIndex = 0;
        }

        if (event.key === "End") {
            nextIndex = tabs.length - 1;
        }

        const nextTab = tabs[nextIndex];

        if (!nextTab) return;

        nextTab.focus();

        void selectCollectionManually(
            nextTab.dataset.adminContentTab
        );
    }


    function bindEvents() {

        if (bound || !workspaceElement) return;

        workspaceElement.addEventListener(
            "click",
            handleWorkspaceClick
        );

        workspaceElement.addEventListener(
            "input",
            handleWorkspaceInput
        );

        workspaceElement.addEventListener(
            "change",
            handleWorkspaceChange
        );

        workspaceElement.addEventListener(
            "keydown",
            handleWorkspaceKeydown
        );

        bound = true;
    }


    function unbindEvents() {

        if (!bound || !workspaceElement) return;

        workspaceElement.removeEventListener(
            "click",
            handleWorkspaceClick
        );

        workspaceElement.removeEventListener(
            "input",
            handleWorkspaceInput
        );

        workspaceElement.removeEventListener(
            "change",
            handleWorkspaceChange
        );

        workspaceElement.removeEventListener(
            "keydown",
            handleWorkspaceKeydown
        );

        bound = false;
    }


    /* =====================================================================
       INITIALIZATION AND CLEANUP
    ===================================================================== */

    async function init() {

        if (state.initialized) {
            return getState();
        }

        if (!preparePage()) {
            throw new Error(
                "Admin content page could not be mounted."
            );
        }

        if (!buildWorkspace()) {
            throw new Error(
                "Admin content workspace could not be created."
            );
        }

        if (!window.AdminAPI) {
            throw new Error(
                "AdminAPI is not loaded. Check admin/index.html script order."
            );
        }

        if (!isAuthorized()) {
            throw new Error(
                "Verified Admin access is required."
            );
        }

        if (window.AdminApp?.ROUTES?.CONTENT !== "content") {
            throw new Error(
                "AdminApp must register the content route."
            );
        }

        bindEvents();

        state.initialized = true;
        state.error = null;

        renderAllSummaries();

        renderActiveCollection(
            state.activeCollection
        );

        try {

            await selectCollection(
                state.activeCollection,
                {
                    force: true
                }
            );

        } catch (error) {

            console.error(
                "[AdminContent] Initial collection load failed.",
                error
            );
        }

        emit(EVENTS.READY, getState());

        return getState();
    }


    function destroy() {

        lifecycleSequence += 1;
        selectionSequence += 1;

        cancelPendingSmartSearch();

        unbindEvents();

        Object.keys(COLLECTIONS).forEach(collection => {

            const module =
                moduleInstances.get(collection);

            if (
                module &&
                typeof module.destroy === "function"
            ) {
                try {

                    module.destroy();

                } catch (error) {

                    console.error(
                        `[AdminContent] Failed to destroy ${COLLECTIONS[collection].moduleName}.`,
                        error
                    );
                }
            }

            state.collections[collection] =
                makeCollectionState();

        });

        initializedModules.clear();
        modulePromises.clear();
        moduleInstances.clear();

        state.initialized = false;
        state.loading = false;
        state.error = null;

        state.activeCollection = DEFAULT_COLLECTION;

        state.filters = {
            search: "",
            category: "all",
            status: "all",
            sort: "order"
        };

        if (smartSearchInput) {
            smartSearchInput.value = "";
        }

        if (categoryFilter) {
            categoryFilter.value = "all";
        }

        if (statusFilter) {
            statusFilter.value = "all";
        }

        if (sortFilter) {
            sortFilter.value = "order";
        }

        renderActiveCollection(DEFAULT_COLLECTION);

        renderAllSummaries();

        setFeedback("");

        return true;
    }


    /* =====================================================================
       EXPORT
    ===================================================================== */

    if (document.readyState === "loading") {

        document.addEventListener(
            "DOMContentLoaded",
            preparePage,
            { once: true }
        );

    } else {

        preparePage();

    }

    window.AdminContent = Object.freeze({

        init,

        refresh,

        destroy,

        getState,

        selectCollection,

        openAddPopup,

        showToast,

        COLLECTIONS,

        EVENTS

    });

})(window, document);
