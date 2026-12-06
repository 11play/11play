
/* ========================================================================
   11PLAY — ADMIN BANNER MANAGEMENT
   File: admin/js/admin.banners.js
   Replacement version: 4.2

   Integration:
   AdminContent -> AdminBanners -> AdminAPI -> FunctionsClient -> Firestore

   Manages existing `banners` collection only.
   No direct Firestore or Storage access.

   Preserves legacy fields:
   image/bannerImage/imageUrl/img/src
   siteName/site/name/title
   buttonText/ctaText/button/label/text
   link/url/href/targetUrl
   order/sortOrder/position/priority

   Public API:
   init, refresh, loadMore, getState, destroy, openCreateDialog,
   setSearchQuery, setSortMode, setActiveFilter, setFilters.
======================================================================== */

(function initializeAdminBanners(window, document) {
    "use strict";

    const COLLECTION = "banners";
    const PAGE_LIMIT = 50;
    const MAX_PAGE_LIMIT = 100;
    const MAX_SEARCH_LENGTH = 120;
    const MAX_NAME_LENGTH = 120;
    const MAX_BUTTON_LENGTH = 60;
    const MAX_URL_LENGTH = 2048;
    const SEARCH_DELAY_MS = 300;

    const IMAGE_FIELDS = ["image", "bannerImage", "imageUrl", "img", "src"];
    const SITE_FIELDS = ["siteName", "site", "name", "title"];
    const BUTTON_FIELDS = ["buttonText", "ctaText", "button", "label", "text"];
    const LINK_FIELDS = ["link", "url", "href", "targetUrl"];
    const ORDER_FIELDS = ["order", "sortOrder", "position", "priority"];

    const ORDER_BY_FALLBACKS = [
        "siteName",
        "name",
        "title",
        "createdAt",
        "order"
    ];

    const EVENTS = Object.freeze({
        UPDATED: "admin-banners:updated",
        LOADING: "admin-banners:loading",
        ERROR: "admin-banners:error",
        CREATED: "admin-banners:created",
        EDITED: "admin-banners:edited",
        DELETED: "admin-banners:deleted",
        SEARCH: "admin-banners:search",
        FILTER: "admin-banners:filter",
        PAGINATION: "admin-banners:pagination"
    });

    const state = {
        initialized: false,
        loaded: false,
        loading: false,
        saving: false,
        deleting: false,
        items: [],
        total: null,
        hasMore: false,
        nextCursor: "",
        searchQuery: "",
        activeFilter: "all",
        sortMode: "order",
        orderByField: "siteName",
        error: null,
        lastUpdatedAt: null,
        editingId: "",
        pendingDeleteId: ""
    };

    const dom = {
        root: null,
        add: null,
        search: null,
        list: null,
        pagination: null,
        loadMore: null,
        formDialog: null,
        deleteDialog: null,
        form: null,
        save: null,
        delete: null,
        formError: null,
        imagePreview: null,
        imagePreviewEmpty: null
    };

    let onStateChange = null;
    let notify = null;
    let searchTimer = null;
    let requestSequence = 0;
    let eventsBound = false;

    /* ====================================================================
       GENERAL HELPERS
    ==================================================================== */

    function safeString(value, fallback = "") {
        if (value === null || value === undefined) return fallback;
        return String(value).normalize("NFKC").trim() || fallback;
    }

    function normalizeSearchText(value) {
        return safeString(value)
            .normalize("NFKC")
            .toLocaleLowerCase()
            .replace(/\s+/g, " ")
            .trim();
    }

    function escapeHtml(value) {
        return String(value ?? "").replace(/[&<>"']/g, character => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        })[character]);
    }

    function isPlainObject(value) {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
            return false;
        }

        const prototype = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }

    function isElement(value) {
        return Boolean(
            value &&
            typeof window.Element !== "undefined" &&
            value instanceof window.Element
        );
    }

    function cloneItems(items) {
        return Array.isArray(items)
            ? items.map(item => ({ ...item }))
            : [];
    }

    function normalizeError(error) {
        const rawCode = safeString(error?.code);

        return {
            code: rawCode.includes("/")
                ? rawCode.split("/").pop()
                : rawCode || "banner-error",

            message: safeString(error?.message) ||
                "The Banner operation could not be completed."
        };
    }

    function emit(eventName, detail = {}) {
        window.dispatchEvent(
            new window.CustomEvent(eventName, { detail })
        );
    }

    function showNotification(message, options = {}) {
        const text = safeString(message);
        if (!text) return;

        if (typeof notify === "function") {
            notify(text, options);
            return;
        }

        if (typeof window.AdminApp?.showToast === "function") {
            window.AdminApp.showToast(text, options);
            return;
        }

        (options.type === "error" ? console.error : console.info)(
            "[AdminBanners]",
            text
        );
    }

    function assertSuccessfulResponse(response, fallbackMessage) {
        if (
            response &&
            typeof response === "object" &&
            response.success === false
        ) {
            throw new Error(
                safeString(response.message) || fallbackMessage
            );
        }

        return response;
    }

    function requireAdminAccess() {
        if (
            typeof window.AdminApp?.isAuthorized !== "function" ||
            window.AdminApp.isAuthorized() !== true
        ) {
            throw new Error(
                "Verified Admin access is required to manage Banners."
            );
        }

        return true;
    }

    function getAdminAPI() {
        if (!window.AdminAPI) {
            throw new Error(
                "AdminAPI is unavailable. Check admin.api.js loading order."
            );
        }

        return window.AdminAPI;
    }

    function toSafeLimit(value) {
        const number = Math.floor(Number(value) || PAGE_LIMIT);

        return Math.min(
            MAX_PAGE_LIMIT,
            Math.max(1, number)
        );
    }

    /* ====================================================================
       ADMIN API ADAPTERS — NO DIRECT FIRESTORE / STORAGE ACCESS
    ==================================================================== */

    function apiGetBanners(options = {}) {
        const api = getAdminAPI();

        if (typeof api.getAdminBanners === "function") {
            return api.getAdminBanners(options);
        }

        if (typeof api.getAdminContent === "function") {
            return api.getAdminContent(COLLECTION, options);
        }

        throw new Error(
            "Banner Read API is unavailable in admin.api.js."
        );
    }

    function apiCreateBanner(data) {
        const api = getAdminAPI();

        if (typeof api.createAdminBanner === "function") {
            return api.createAdminBanner(data);
        }

        if (typeof api.createAdminContent === "function") {
            return api.createAdminContent(COLLECTION, data);
        }

        throw new Error(
            "Banner Create API is unavailable in admin.api.js."
        );
    }

    function apiUpdateBanner(id, data) {
        const api = getAdminAPI();

        if (typeof api.updateAdminBanner === "function") {
            return api.updateAdminBanner(id, data);
        }

        if (typeof api.updateAdminContent === "function") {
            return api.updateAdminContent(COLLECTION, id, data);
        }

        throw new Error(
            "Banner Update API is unavailable in admin.api.js."
        );
    }

    function apiDeleteBanner(id) {
        const api = getAdminAPI();

        if (typeof api.deleteAdminBanner === "function") {
            return api.deleteAdminBanner(id);
        }

        if (typeof api.deleteAdminContent === "function") {
            return api.deleteAdminContent(COLLECTION, id);
        }

        throw new Error(
            "Banner Delete API is unavailable in admin.api.js."
        );
    }

    function unwrapListResponse(response) {
        if (Array.isArray(response)) {
            return {
                items: response,
                total: response.length,
                hasMore: false,
                nextCursor: ""
            };
        }

        const outer = isPlainObject(response) ? response : {};

        if (outer.success === false) {
            throw new Error(
                safeString(outer.message) || "Could not load Banners."
            );
        }

        const source = isPlainObject(outer.data)
            ? outer.data
            : outer;

        const rawItems =
            Array.isArray(outer.items) ? outer.items :
            Array.isArray(outer.data) ? outer.data :
            Array.isArray(source.items) ? source.items :
            Array.isArray(source.banners) ? source.banners :
            Array.isArray(source.documents) ? source.documents :
            Array.isArray(source.results) ? source.results :
            Array.isArray(source.data) ? source.data :
            [];

        const totalValue =
            outer.total ?? outer.totalCount ?? outer.totalNumber ??
            source.total ?? source.totalCount ?? source.totalNumber;

        const nextCursor = safeString(
            outer.nextCursor ||
            outer.nextPageCursor ||
            outer.nextPageToken ||
            source.nextCursor ||
            source.nextPageCursor ||
            source.nextPageToken
        );

        return {
            items: rawItems,

            total:
                totalValue !== null &&
                totalValue !== undefined &&
                Number.isFinite(Number(totalValue))
                    ? Number(totalValue)
                    : null,

            hasMore: Boolean(nextCursor) &&
                outer.hasMore !== false &&
                source.hasMore !== false,

            nextCursor
        };
    }

    /* ====================================================================
       DATE AND IMAGE HELPERS
    ==================================================================== */

    function resolveDate(value) {
        if (!value) return null;

        let date = null;

        if (value instanceof Date) {
            date = value;

        } else if (typeof value?.toDate === "function") {
            try {
                date = value.toDate();
            } catch (_) {
                return null;
            }

        } else if (typeof value?.toMillis === "function") {
            try {
                date = new Date(value.toMillis());
            } catch (_) {
                return null;
            }

        } else if (typeof value?.seconds === "number") {
            date = new Date(value.seconds * 1000);

        } else {
            date = new Date(value);
        }

        return date && !Number.isNaN(date.getTime())
            ? date
            : null;
    }

    function formatDate(value) {
        const date = resolveDate(value);

        if (!date) return "Date unavailable";

        return new Intl.DateTimeFormat("en-GB", {
            day: "2-digit",
            month: "short",
            year: "numeric"
        }).format(date);
    }

    function getImageBaseUrl() {
        const configuredBase = safeString(
            document.documentElement?.dataset?.mainSiteUrl
        );

        try {
            if (configuredBase) {
                const configured = new URL(
                    configuredBase,
                    document.baseURI
                );

                if (["http:", "https:"].includes(configured.protocol)) {
                    return configured.href.endsWith("/")
                        ? configured.href
                        : `${configured.href}/`;
                }
            }

            return new URL("../", document.baseURI).href;

        } catch (_) {
            return document.baseURI;
        }
    }

    function normalizeImage(value) {
        const source = safeString(value);

        if (
            !source ||
            source.length > MAX_URL_LENGTH ||
            source.includes("\\") ||
            /[\u0000-\u001F\u007F]/.test(source) ||
            /^(javascript|data|vbscript|blob|file):/i.test(source) ||
            /^\/\//.test(source) ||
            /(?:^|\/)\.\.(?:\/|$)/.test(source)
        ) {
            return "";
        }

        const hasExplicitScheme =
            /^[a-z][a-z0-9+.-]*:/i.test(source);

        if (hasExplicitScheme && !/^https?:\/\//i.test(source)) {
            return "";
        }

        try {
            const url = new URL(
                source,
                getImageBaseUrl()
            );

            if (
                !["http:", "https:"].includes(url.protocol) ||
                !url.hostname ||
                url.username ||
                url.password
            ) {
                return "";
            }

            return url.href;

        } catch (_) {
            return "";
        }
    }

    function validateImage(value) {
        const source = safeString(value);
        const previewUrl = normalizeImage(source);

        if (!previewUrl) {
            return {
                valid: false,
                message:
                    "Enter a valid HTTP/HTTPS Banner image URL or a safe relative image path."
            };
        }

        let storedValue = source;

        if (/^https?:\/\//i.test(source)) {
            try {
                storedValue = new URL(source).href;
            } catch (_) {
                return {
                    valid: false,
                    message: "Enter a valid HTTP/HTTPS Banner image URL."
                };
            }
        }

        return {
            valid: true,
            value: storedValue,
            previewUrl
        };
    }

    function validateDestination(value) {
        const source = safeString(value);

        if (!source) {
            return {
                valid: false,
                message: "Destination Link is required."
            };
        }

        if (
            source.length > MAX_URL_LENGTH ||
            source.includes("\\") ||
            /[\u0000-\u001F\u007F]/.test(source)
        ) {
            return {
                valid: false,
                message: "Destination Link is invalid or too long."
            };
        }

        try {
            const url = new URL(source);

            if (
                !["http:", "https:"].includes(url.protocol) ||
                !url.hostname ||
                url.username ||
                url.password
            ) {
                throw new Error("Unsupported destination URL.");
            }

            return {
                valid: true,
                value: url.href
            };

        } catch (_) {
            return {
                valid: false,
                message:
                    "Enter a complete destination URL beginning with https:// or http://."
            };
        }
    }

    /* ====================================================================
       LEGACY FIELD COMPATIBILITY
    ==================================================================== */

    function hasMeaningfulValue(value) {
        return (
            value !== null &&
            value !== undefined &&
            !(
                typeof value === "string" &&
                value.trim() === ""
            )
        );
    }

    function findExistingField(record, aliases, fallback) {
        if (!isPlainObject(record)) return fallback;

        const populated = aliases.find(key =>
            Object.prototype.hasOwnProperty.call(record, key) &&
            hasMeaningfulValue(record[key])
        );

        if (populated) return populated;

        return aliases.find(key =>
            Object.prototype.hasOwnProperty.call(record, key)
        ) || fallback;
    }

    function readExistingField(record, aliases, fallback = "") {
        if (!isPlainObject(record)) return fallback;

        for (const key of aliases) {
            if (
                Object.prototype.hasOwnProperty.call(record, key) &&
                hasMeaningfulValue(record[key])
            ) {
                return record[key];
            }
        }

        return fallback;
    }

    function normalizeBannerRecord(record) {
        const source = isPlainObject(record)
            ? { ...record }
            : {};

        const rawOrder = readExistingField(
            source,
            ORDER_FIELDS,
            null
        );

        const numericOrder = Number(rawOrder);

        const activeValue =
            typeof source.active === "boolean"
                ? source.active
                : typeof source.isActive === "boolean"
                    ? source.isActive
                    : typeof source.enabled === "boolean"
                        ? source.enabled
                        : null;

        return {
            ...source,

            id: safeString(
                source.id ||
                source.docId ||
                source.documentId
            ),

            _image: safeString(
                readExistingField(source, IMAGE_FIELDS)
            ),

            _siteName: safeString(
                readExistingField(source, SITE_FIELDS)
            ),

            _buttonText: safeString(
                readExistingField(source, BUTTON_FIELDS)
            ),

            _link: safeString(
                readExistingField(source, LINK_FIELDS)
            ),

            _order:
                rawOrder !== null &&
                rawOrder !== undefined &&
                rawOrder !== "" &&
                Number.isFinite(numericOrder)
                    ? numericOrder
                    : null,

            _active: activeValue
        };
    }

    function buildBannerPayload(values, existingRecord = null) {
        const source = isPlainObject(existingRecord)
            ? existingRecord
            : {};

        const imageField = findExistingField(
            source,
            IMAGE_FIELDS,
            "image"
        );

        const siteField = findExistingField(
            source,
            SITE_FIELDS,
            "siteName"
        );

        const buttonField = findExistingField(
            source,
            BUTTON_FIELDS,
            "buttonText"
        );

        const linkField = findExistingField(
            source,
            LINK_FIELDS,
            "link"
        );

        const orderField = findExistingField(
            source,
            ORDER_FIELDS,
            "order"
        );

        return {
            [imageField]: values.image,
            [siteField]: values.siteName,
            [buttonField]: values.buttonText,
            [linkField]: values.link,
            [orderField]: values.order
        };
    }

    /* ====================================================================
       SEARCH, FILTERING AND SORTING
    ==================================================================== */

    function getSearchTokens() {
        return normalizeSearchText(state.searchQuery)
            .split(/[\s,;|]+/)
            .filter(Boolean);
    }

    function collectSearchValues(value, output, depth = 0) {
        if (
            depth > 8 ||
            value === null ||
            value === undefined
        ) {
            return;
        }

        if (
            ["string", "number", "boolean"].includes(typeof value)
        ) {
            output.push(String(value));
            return;
        }

        if (Array.isArray(value)) {
            value.forEach(item =>
                collectSearchValues(item, output, depth + 1)
            );
            return;
        }

        if (typeof value === "object") {
            Object.values(value).forEach(item =>
                collectSearchValues(item, output, depth + 1)
            );
        }
    }

    function getSearchableText(item) {
        const values = [];

        collectSearchValues(item, values);

        return normalizeSearchText(values.join(" "));
    }

    function bannerMatchesSearch(
        item,
        tokens = getSearchTokens()
    ) {
        if (!tokens.length) return true;

        const searchable = getSearchableText(item);

        return tokens.every(token =>
            searchable.includes(token)
        );
    }

    function compareByOrder(a, b) {
        const orderA = a._order ?? Number.MAX_SAFE_INTEGER;
        const orderB = b._order ?? Number.MAX_SAFE_INTEGER;

        if (orderA !== orderB) {
            return orderA - orderB;
        }

        const nameDifference = a._siteName.localeCompare(
            b._siteName,
            undefined,
            { sensitivity: "base" }
        );

        return nameDifference || a.id.localeCompare(b.id);
    }

    function getVisibleItems() {
        const tokens = getSearchTokens();

        let items = state.items.filter(item => {
            if (!bannerMatchesSearch(item, tokens)) return false;

            if (
                state.activeFilter === "active" &&
                item._active !== true
            ) {
                return false;
            }

            if (
                state.activeFilter === "inactive" &&
                item._active !== false
            ) {
                return false;
            }

            return true;
        });

        items = [...items].sort(
            state.sortMode === "name"
                ? (a, b) => {
                    const difference = a._siteName.localeCompare(
                        b._siteName,
                        undefined,
                        { sensitivity: "base" }
                    );

                    return difference || a.id.localeCompare(b.id);
                }
                : compareByOrder
        );

        return items;
    }

    function getNextOrder() {
        const highest = state.items.reduce(
            (maximum, item) => {
                const value = Number(item._order);

                return Number.isFinite(value) && value >= 0
                    ? Math.max(maximum, value)
                    : maximum;
            },
            0
        );

        return highest + 1;
    }

    /* ====================================================================
       PUBLIC STATE
    ==================================================================== */

    function getState() {
        return {
            collection: COLLECTION,

            initialized: state.initialized,
            loaded: state.loaded,
            loading: state.loading,
            saving: state.saving,
            deleting: state.deleting,

            items: cloneItems(state.items),
            count: state.items.length,

            total: state.total,
            totalNumber: state.total,

            hasMore: state.hasMore,
            nextCursor: state.nextCursor,

            search: state.searchQuery,
            activeFilter: state.activeFilter,
            sortMode: state.sortMode,

            error: state.error
                ? { ...state.error }
                : null,

            updatedAt: state.lastUpdatedAt,
            lastUpdatedAt: state.lastUpdatedAt
        };
    }

    function publishState() {
        const snapshot = getState();

        if (typeof onStateChange === "function") {
            try {
                onStateChange(snapshot);
            } catch (error) {
                console.error(
                    "[AdminBanners] State callback failed.",
                    error
                );
            }
        }

        emit(EVENTS.UPDATED, snapshot);
    }

    /* ====================================================================
       WORKSPACE MARKUP
    ==================================================================== */

    function buildMarkup() {
        return `
            <section class="admin-content-panel" data-banners-workspace>

                <input
                    type="search"
                    data-banner-search
                    aria-hidden="true"
                    tabindex="-1"
                    autocomplete="off"
                    maxlength="120"
                    hidden
                >

                <div
                    class="admin-content-toolbar-actions"
                    style="display:flex;width:100%;margin:0 0 16px;"
                >

                    <button
                        type="button"
                        class="admin-content-btn admin-content-btn--primary"
                        data-banner-add
                        style="width:100%;justify-content:center;white-space:nowrap;"
                    >
                        <span aria-hidden="true">＋</span>
                        নতুন Banner যুক্ত করুন
                    </button>

                </div>

                <div data-banner-list aria-live="polite">

                    <div class="admin-content-state">
                        <span
                            class="admin-content-spinner"
                            aria-hidden="true"
                        ></span>

                        <h3>Loading Banners</h3>

                        <p>
                            Please wait while the existing Banner collection is loaded.
                        </p>
                    </div>

                </div>

                <div
                    class="admin-content-pagination"
                    data-banner-pagination
                    hidden
                >

                    <div class="admin-content-pagination__actions">

                        <button
                            type="button"
                            class="admin-content-btn admin-content-btn--secondary"
                            data-banner-load-more
                        >
                            আরও Banner দেখুন
                        </button>

                    </div>

                </div>

                <dialog
                    class="admin-content-dialog"
                    data-banner-form-dialog
                    aria-labelledby="admin-banner-dialog-title"
                >

                    <form
                        class="admin-content-form"
                        data-banner-form
                        novalidate
                    >

                        <header class="admin-content-dialog-header">

                            <div>

                                <h3
                                    id="admin-banner-dialog-title"
                                    data-banner-dialog-title
                                >
                                    Add New Banner
                                </h3>

                                <p>
                                    Configure the Banner information shown on the frontend.
                                </p>

                            </div>

                            <button
                                type="button"
                                class="admin-content-dialog-close"
                                data-banner-close-form
                                aria-label="Close form"
                            >×</button>

                        </header>

                        <div class="admin-content-dialog-body">

                            <div
                                class="admin-content-alert admin-content-alert--error"
                                data-banner-form-error
                                role="alert"
                                hidden
                            ></div>

                            <div class="admin-content-form-grid">

                                <div class="admin-content-field admin-content-field--full">

                                    <label for="admin-banner-image">
                                        Banner Image
                                        <span class="admin-content-field__required">*</span>
                                    </label>

                                    <input
                                        type="text"
                                        id="admin-banner-image"
                                        name="image"
                                        class="admin-content-input"
                                        placeholder="assets/banners/example.webp"
                                        maxlength="2048"
                                        required
                                    >

                                    <p class="admin-content-field__help">
                                        Enter an HTTP/HTTPS image URL or a safe project image path. Direct file upload is not enabled.
                                    </p>

                                    <div class="admin-content-image-preview">

                                        <span data-banner-image-preview-empty>
                                            Banner image preview will appear here.
                                        </span>

                                        <img
                                            data-banner-image-preview
                                            alt="Banner preview"
                                            loading="lazy"
                                            referrerpolicy="no-referrer"
                                            hidden
                                        >

                                    </div>

                                </div>

                                <div class="admin-content-field admin-content-field--full">

                                    <label for="admin-banner-site-name">
                                        Site Name
                                        <span class="admin-content-field__required">*</span>
                                    </label>

                                    <input
                                        type="text"
                                        id="admin-banner-site-name"
                                        name="siteName"
                                        class="admin-content-input"
                                        placeholder="Enter Site Name"
                                        maxlength="120"
                                        required
                                    >

                                </div>

                                <div class="admin-content-field">

                                    <label for="admin-banner-button-text">
                                        Button Text
                                        <span class="admin-content-field__required">*</span>
                                    </label>

                                    <input
                                        type="text"
                                        id="admin-banner-button-text"
                                        name="buttonText"
                                        class="admin-content-input"
                                        placeholder="e.g. Play Now"
                                        maxlength="60"
                                        required
                                    >

                                </div>

                                <div class="admin-content-field">

                                    <label for="admin-banner-order">
                                        Display Order
                                        <span class="admin-content-field__required">*</span>
                                    </label>

                                    <input
                                        type="number"
                                        id="admin-banner-order"
                                        name="order"
                                        class="admin-content-input"
                                        min="0"
                                        step="1"
                                        value="1"
                                        required
                                    >

                                    <p class="admin-content-field__help">
                                        Lower numbers appear first.
                                    </p>

                                </div>

                                <div class="admin-content-field admin-content-field--full">

                                    <label for="admin-banner-link">
                                        Destination Link
                                        <span class="admin-content-field__required">*</span>
                                    </label>

                                    <input
                                        type="url"
                                        id="admin-banner-link"
                                        name="link"
                                        class="admin-content-input"
                                        placeholder="https://example.com"
                                        maxlength="2048"
                                        required
                                    >

                                    <p class="admin-content-field__help">
                                        The URL opened by the Banner button on the frontend.
                                    </p>

                                </div>

                            </div>

                        </div>

                        <footer class="admin-content-form-footer">

                            <p class="admin-content-form-footer__note">
                                Existing Banner records retain their original field names when edited. Unrelated fields are preserved. System timestamps and audit fields are managed by the Admin service.
                            </p>

                            <div class="admin-content-form-actions">

                                <button
                                    type="button"
                                    class="admin-content-btn admin-content-btn--secondary"
                                    data-banner-cancel-form
                                >
                                    Cancel
                                </button>

                                <button
                                    type="submit"
                                    class="admin-content-btn admin-content-btn--primary"
                                    data-banner-save
                                >
                                    Save Banner
                                </button>

                            </div>

                        </footer>

                    </form>

                </dialog>

                <dialog
                    class="admin-content-confirm-dialog"
                    data-banner-delete-dialog
                    aria-labelledby="admin-banner-delete-title"
                >

                    <div
                        class="admin-content-confirm-dialog__icon"
                        aria-hidden="true"
                    >!</div>

                    <h3 id="admin-banner-delete-title">
                        Delete this Banner?
                    </h3>

                    <p data-banner-delete-message>
                        This Banner will be permanently removed.
                    </p>

                    <div class="admin-content-confirm-dialog__actions">

                        <button
                            type="button"
                            class="admin-content-btn admin-content-btn--secondary"
                            data-banner-cancel-delete
                        >
                            Cancel
                        </button>

                        <button
                            type="button"
                            class="admin-content-btn admin-content-btn--danger"
                            data-banner-confirm-delete
                        >
                            Delete Banner
                        </button>

                    </div>

                </dialog>

            </section>
        `;
    }

    function cacheElements() {
        dom.add = dom.root.querySelector("[data-banner-add]");
        dom.search = dom.root.querySelector("[data-banner-search]");
        dom.list = dom.root.querySelector("[data-banner-list]");

        dom.pagination = dom.root.querySelector(
            "[data-banner-pagination]"
        );

        dom.loadMore = dom.root.querySelector(
            "[data-banner-load-more]"
        );

        dom.formDialog = dom.root.querySelector(
            "[data-banner-form-dialog]"
        );

        dom.deleteDialog = dom.root.querySelector(
            "[data-banner-delete-dialog]"
        );

        dom.form = dom.root.querySelector(
            "[data-banner-form]"
        );

        dom.save = dom.root.querySelector(
            "[data-banner-save]"
        );

        dom.delete = dom.root.querySelector(
            "[data-banner-confirm-delete]"
        );

        dom.formError = dom.root.querySelector(
            "[data-banner-form-error]"
        );

        dom.imagePreview = dom.root.querySelector(
            "[data-banner-image-preview]"
        );

        dom.imagePreviewEmpty = dom.root.querySelector(
            "[data-banner-image-preview-empty]"
        );
    }

    /* ====================================================================
       IMAGE PREVIEW
    ==================================================================== */

    function updateImagePreview() {
        if (
            !dom.imagePreview ||
            !dom.imagePreviewEmpty
        ) {
            return;
        }

        const input = dom.form?.elements?.namedItem("image");
        const source = normalizeImage(input?.value);

        if (!source) {
            dom.imagePreview.removeAttribute("src");
            dom.imagePreview.hidden = true;
            dom.imagePreviewEmpty.hidden = false;

            dom.imagePreviewEmpty.textContent =
                "Banner image preview will appear here.";

            return;
        }

        dom.imagePreview.onload = () => {
            dom.imagePreview.hidden = false;
            dom.imagePreviewEmpty.hidden = true;
        };

        dom.imagePreview.onerror = () => {
            dom.imagePreview.hidden = true;
            dom.imagePreviewEmpty.hidden = false;

            dom.imagePreviewEmpty.textContent =
                "Image could not be loaded. Check the URL or image path.";
        };

        dom.imagePreview.src = source;
    }

    /* ====================================================================
       RENDERING
    ==================================================================== */

    function renderState(
        title,
        message,
        type = "empty"
    ) {
        const icon = type === "error" ? "!" : "◈";

        const stateClass = type === "error"
            ? "admin-content-state admin-content-state--error"
            : "admin-content-state";

        return `
            <div class="${stateClass}">

                ${type === "loading"
                    ? '<span class="admin-content-spinner" aria-hidden="true"></span>'
                    : `<span class="admin-content-state__icon" aria-hidden="true">${icon}</span>`
                }

                <h3>${escapeHtml(title)}</h3>

                <p>${escapeHtml(message)}</p>

                ${type === "error" ? `
                    <div class="admin-content-state__actions">

                        <button
                            type="button"
                            class="admin-content-btn admin-content-btn--secondary"
                            data-banner-retry
                        >
                            Try Again
                        </button>

                    </div>
                ` : ""}

            </div>
        `;
    }

    function renderBannerCard(item) {
        const id = escapeHtml(item.id);

        const siteName = escapeHtml(
            item._siteName || "Untitled Banner"
        );

        const buttonText = escapeHtml(
            item._buttonText || "No button text"
        );

        const image = normalizeImage(item._image);

        const rawLink = safeString(item._link);
        const linkResult = validateDestination(rawLink);

        const order = item._order === null
            ? "Not set"
            : escapeHtml(item._order);

        const busy = state.saving || state.deleting;

        const statusBadge = typeof item._active === "boolean" ? `

            <span class="admin-content-badge ${
                item._active
                    ? "admin-content-badge--published"
                    : "admin-content-badge--archived"
            }" data-status="${item._active ? "active" : "inactive"}">

                ${item._active ? "Active" : "Inactive"}

            </span>

        ` : "";

        const linkMarkup = linkResult.valid ? `

            <a
                class="admin-content-table__url"
                href="${escapeHtml(linkResult.value)}"
                target="_blank"
                rel="noopener noreferrer"
                title="${escapeHtml(rawLink)}"
            >
                ${escapeHtml(rawLink)}
            </a>

        ` : "<small>No valid destination link</small>";

        const searchable = escapeHtml(
            getSearchableText(item)
        );

        return `

            <article
                class="admin-content-card"
                data-content-item
                data-banner-item
                data-banner-card
                data-banner-id="${id}"
                ${typeof item._active === "boolean"
                    ? `data-status="${item._active ? "active" : "inactive"}"`
                    : ""}
            >

                <div class="admin-content-card__media">

                    ${image ? `

                        <img
                            src="${escapeHtml(image)}"
                            alt="${siteName} promotional banner"
                            loading="lazy"
                            referrerpolicy="no-referrer"
                            data-banner-card-image
                        >

                    ` : `

                        <div class="admin-content-state">

                            <span
                                class="admin-content-state__icon"
                                aria-hidden="true"
                            >▧</span>

                            <p>No Banner image</p>

                        </div>

                    `}

                </div>

                <div class="admin-content-card__body">

                    <div class="admin-content-table__primary">

                        <div class="admin-content-table__text">

                            <strong title="${siteName}">
                                ${siteName}
                            </strong>

                            ${linkMarkup}

                        </div>

                    </div>

                    <div style="display:flex;align-items:center;flex-wrap:wrap;gap:7px;">

                        <span class="admin-content-badge admin-content-badge--published">
                            Order ${order}
                        </span>

                        <span class="admin-content-badge admin-content-badge--archived">
                            ${buttonText}
                        </span>

                        ${statusBadge}

                    </div>

                    <div class="admin-content-card__footer">

                        <span
                            class="admin-content-date"
                            style="font-size:.68rem;color:var(--admin-text-muted,#64748b);"
                        >
                            Added: ${escapeHtml(formatDate(item.createdAt))}
                        </span>

                        <div class="admin-content-table__actions">

                            <button
                                type="button"
                                class="admin-content-btn admin-content-btn--secondary admin-content-btn--small"
                                data-banner-edit="${id}"
                                aria-label="Edit ${siteName}"
                                ${busy ? "disabled" : ""}
                            >
                                ✎ Edit
                            </button>

                            <button
                                type="button"
                                class="admin-content-btn admin-content-btn--danger admin-content-btn--small"
                                data-banner-delete="${id}"
                                aria-label="Delete ${siteName}"
                                ${busy ? "disabled" : ""}
                            >
                                Delete
                            </button>

                        </div>

                    </div>

                    <span
                        aria-hidden="true"
                        style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;"
                    >
                        ${searchable}
                    </span>

                </div>

            </article>

        `;
    }

    function bindCardImageFallbacks() {
        if (!dom.list) return;

        dom.list
            .querySelectorAll("img[data-banner-card-image]")
            .forEach(image => {

                image.addEventListener("error", () => {

                    const media = image.closest(
                        ".admin-content-card__media"
                    );

                    if (!media) return;

                    media.innerHTML = `

                        <div class="admin-content-state">

                            <span
                                class="admin-content-state__icon"
                                aria-hidden="true"
                            >▧</span>

                            <p>Image unavailable</p>

                        </div>

                    `;

                }, { once: true });

            });
    }

    function renderList() {
        if (!dom.list || !dom.root) return;

        const visibleItems = getVisibleItems();

        if (!state.loaded && state.loading) {

            dom.list.innerHTML = renderState(
                "Loading Banners",
                "Please wait while the existing Banner collection is loaded.",
                "loading"
            );

        } else if (
            state.error &&
            !state.items.length
        ) {

            dom.list.innerHTML = renderState(
                "Could not load Banners",
                state.error.message,
                "error"
            );

        } else if (!visibleItems.length) {

            const hasFilters = Boolean(
                state.searchQuery ||
                state.activeFilter !== "all"
            );

            dom.list.innerHTML = renderState(
                hasFilters
                    ? "No matching Banners"
                    : "No Banners found",

                hasFilters
                    ? "No matching Banners. Try another search term or status filter."
                    : "There are no Banner records yet. Add your first Banner."
            );

        } else {

            dom.list.innerHTML = `

                <div class="admin-content-card-grid">

                    ${visibleItems
                        .map(renderBannerCard)
                        .join("")}

                </div>

            `;

            bindCardImageFallbacks();
        }

        if (dom.pagination) {
            dom.pagination.hidden = !state.hasMore;
        }

        if (dom.loadMore) {
            dom.loadMore.disabled =
                state.loading ||
                state.saving ||
                state.deleting ||
                !state.hasMore;

            dom.loadMore.textContent = state.loading
                ? "লোড হচ্ছে…"
                : "আরও Banner দেখুন";
        }
    }

    function render() {
        renderList();
        publishState();
    }

    /* ====================================================================
       DIALOG AND FORM HELPERS
    ==================================================================== */

    function openDialog(dialog) {
        if (!dialog) return false;

        try {
            if (typeof dialog.showModal === "function") {
                if (!dialog.open) dialog.showModal();
            } else {
                dialog.setAttribute("open", "");
            }

            return true;

        } catch (error) {
            console.error(
                "[AdminBanners] Could not open dialog.",
                error
            );

            return false;
        }
    }

    function closeDialog(dialog) {
        if (!dialog) return false;

        try {
            if (
                typeof dialog.close === "function" &&
                dialog.open
            ) {
                dialog.close();
            } else {
                dialog.removeAttribute("open");
            }

            return true;

        } catch (error) {
            console.error(
                "[AdminBanners] Could not close dialog.",
                error
            );

            return false;
        }
    }

    function setFormError(message = "") {
        if (!dom.formError) return;

        dom.formError.textContent = safeString(message);
        dom.formError.hidden = !message;
    }

    function setFieldValue(name, value) {
        const field = dom.form?.elements?.namedItem(name);

        if (!field) return;

        field.value =
            value === null || value === undefined
                ? ""
                : String(value);
    }

    function getFieldValue(name) {
        return safeString(
            dom.form?.elements?.namedItem(name)?.value
        );
    }

    function setSaving(value) {
        state.saving = value === true;

        if (dom.save) {
            dom.save.disabled = state.saving;

            dom.save.textContent = state.saving
                ? "Saving…"
                : state.editingId
                    ? "Save Changes"
                    : "Save Banner";
        }

        render();
    }

    function setDeleting(value) {
        state.deleting = value === true;

        if (dom.delete) {
            dom.delete.disabled = state.deleting;

            dom.delete.textContent = state.deleting
                ? "Deleting…"
                : "Delete Banner";
        }

        render();
    }

    /* ====================================================================
       CREATE / EDIT DIALOGS
    ==================================================================== */

    function openCreateDialog() {
        if (
            !dom.form ||
            !dom.formDialog ||
            state.saving ||
            state.deleting
        ) {
            return false;
        }

        requireAdminAccess();

        state.editingId = "";

        dom.form.reset();

        setFieldValue(
            "order",
            getNextOrder()
        );

        const title = dom.root.querySelector(
            "[data-banner-dialog-title]"
        );

        if (title) {
            title.textContent = "Add New Banner";
        }

        if (dom.save) {
            dom.save.disabled = false;
            dom.save.textContent = "Save Banner";
        }

        setFormError("");
        updateImagePreview();

        if (!openDialog(dom.formDialog)) return false;

        window.setTimeout(() => {
            dom.form
                ?.elements
                ?.namedItem("image")
                ?.focus();
        }, 50);

        publishState();

        return true;
    }

    function openEditDialog(id) {
        if (
            state.saving ||
            state.deleting
        ) {
            return false;
        }

        requireAdminAccess();

        const item = state.items.find(
            record => record.id === id
        );

        if (!item || !dom.form || !dom.formDialog) {
            showNotification(
                "The selected Banner could not be found. Refresh the list and try again.",
                { type: "error" }
            );

            return false;
        }

        state.editingId = id;

        dom.form.reset();

        setFieldValue("image", item._image);
        setFieldValue("siteName", item._siteName);
        setFieldValue("buttonText", item._buttonText);
        setFieldValue("link", item._link);

        setFieldValue(
            "order",
            item._order === null
                ? 0
                : item._order
        );

        const title = dom.root.querySelector(
            "[data-banner-dialog-title]"
        );

        if (title) {
            title.textContent =
                `Edit Banner · ${item._siteName || "Untitled"}`;
        }

        if (dom.save) {
            dom.save.disabled = false;
            dom.save.textContent = "Save Changes";
        }

        setFormError("");
        updateImagePreview();

        if (!openDialog(dom.formDialog)) return false;

        window.setTimeout(() => {
            dom.form
                ?.elements
                ?.namedItem("siteName")
                ?.focus();
        }, 50);

        publishState();

        return true;
    }

    function closeForm() {
        if (state.saving) return false;

        closeDialog(dom.formDialog);

        dom.form?.reset();

        state.editingId = "";

        setFormError("");
        updateImagePreview();

        publishState();

        return true;
    }

    /* ====================================================================
       DELETE DIALOG
    ==================================================================== */

    function openDeleteDialog(id) {
        if (
            state.saving ||
            state.deleting
        ) {
            return false;
        }

        requireAdminAccess();

        const item = state.items.find(
            record => record.id === id
        );

        if (!item || !dom.deleteDialog) {
            showNotification(
                "The selected Banner could not be found. Refresh the list and try again.",
                { type: "error" }
            );

            return false;
        }

        state.pendingDeleteId = id;

        const message = dom.root.querySelector(
            "[data-banner-delete-message]"
        );

        if (message) {
            message.textContent =
                `“${item._siteName || "Untitled Banner"}” will be permanently removed from the existing banners collection. This action cannot be undone.`;
        }

        return openDialog(dom.deleteDialog);
    }

    function closeDeleteDialog() {
        if (state.deleting) return false;

        closeDialog(dom.deleteDialog);

        state.pendingDeleteId = "";

        return true;
    }

    /* ====================================================================
       FORM VALIDATION
    ==================================================================== */

    function collectFormData() {
        const imageResult = validateImage(
            getFieldValue("image")
        );

        if (!imageResult.valid) {
            throw new Error(imageResult.message);
        }

        const siteName = getFieldValue("siteName");

        if (!siteName) {
            throw new Error("Site Name is required.");
        }

        if (siteName.length > MAX_NAME_LENGTH) {
            throw new Error(
                "Site Name must not exceed 120 characters."
            );
        }

        const buttonText = getFieldValue("buttonText");

        if (!buttonText) {
            throw new Error("Button Text is required.");
        }

        if (buttonText.length > MAX_BUTTON_LENGTH) {
            throw new Error(
                "Button Text must not exceed 60 characters."
            );
        }

        const linkResult = validateDestination(
            getFieldValue("link")
        );

        if (!linkResult.valid) {
            throw new Error(linkResult.message);
        }

        const order = Number(
            getFieldValue("order")
        );

        if (
            !Number.isInteger(order) ||
            order < 0
        ) {
            throw new Error(
                "Display Order must be a whole number equal to or greater than 0."
            );
        }

        return {
            image: imageResult.value,
            siteName,
            buttonText,
            link: linkResult.value,
            order
        };
    }

    /* ====================================================================
       CREATE / UPDATE BANNER
    ==================================================================== */

    async function handleFormSubmit(event) {
        if (
            !isElement(event.target) ||
            !event.target.matches("[data-banner-form]")
        ) {
            return;
        }

        event.preventDefault();

        if (
            state.saving ||
            state.deleting
        ) {
            return;
        }

        setFormError("");

        let values;

        try {
            values = collectFormData();
        } catch (error) {
            setFormError(error.message);
            return;
        }

        const editingId = state.editingId;

        const existingRecord = editingId
            ? state.items.find(
                item => item.id === editingId
            )
            : null;

        const payload = buildBannerPayload(
            values,
            existingRecord
        );

        setSaving(true);

        try {
            requireAdminAccess();

            let response;

            if (editingId) {
                response = await apiUpdateBanner(
                    editingId,
                    payload
                );

                assertSuccessfulResponse(
                    response,
                    "The Banner could not be updated."
                );

            } else {
                response = await apiCreateBanner(payload);

                assertSuccessfulResponse(
                    response,
                    "The Banner could not be created."
                );
            }

            closeDialog(dom.formDialog);

            dom.form?.reset();

            state.editingId = "";

            setFormError("");
            updateImagePreview();

            if (editingId) {
                emit(EVENTS.EDITED, {
                    collection: COLLECTION,
                    id: editingId
                });

                showNotification(
                    "Banner updated successfully.",
                    { type: "success" }
                );

            } else {
                emit(EVENTS.CREATED, {
                    collection: COLLECTION,
                    id: safeString(
                        response?.id ||
                        response?.item?.id ||
                        response?.banner?.id ||
                        response?.data?.id
                    )
                });

                showNotification(
                    "New Banner added successfully.",
                    { type: "success" }
                );
            }

            try {
                await refresh({
                    force: true
                });

            } catch (refreshError) {
                console.error(
                    "[AdminBanners] Mutation succeeded, but refresh failed.",
                    refreshError
                );

                showNotification(
                    "Banner was saved, but the list could not refresh. Please refresh the collection.",
                    { type: "error" }
                );
            }

        } catch (error) {
            const normalized = normalizeError(error);

            setFormError(normalized.message);

            showNotification(
                normalized.message,
                { type: "error" }
            );

        } finally {
            setSaving(false);
        }
    }

    /* ====================================================================
       DELETE BANNER
    ==================================================================== */

    async function confirmDelete() {
        const id = state.pendingDeleteId;

        if (
            !id ||
            state.deleting ||
            state.saving
        ) {
            return false;
        }

        setDeleting(true);

        try {
            requireAdminAccess();

            const response = await apiDeleteBanner(id);

            assertSuccessfulResponse(
                response,
                "The Banner could not be deleted."
            );

            closeDialog(dom.deleteDialog);

            state.pendingDeleteId = "";

            emit(EVENTS.DELETED, {
                collection: COLLECTION,
                id
            });

            showNotification(
                "Banner deleted successfully.",
                { type: "success" }
            );

            try {
                await refresh({
                    force: true
                });

            } catch (refreshError) {
                console.error(
                    "[AdminBanners] Delete succeeded, but refresh failed.",
                    refreshError
                );

                showNotification(
                    "Banner was deleted, but the list could not refresh. Please refresh the collection.",
                    { type: "error" }
                );
            }

            return true;

        } catch (error) {
            const normalized = normalizeError(error);

            const message = dom.root?.querySelector(
                "[data-banner-delete-message]"
            );

            if (message) {
                message.textContent = normalized.message;
            }

            showNotification(
                normalized.message,
                { type: "error" }
            );

            return false;

        } finally {
            setDeleting(false);
        }
    }

    /* ====================================================================
       READ / REFRESH / PAGINATION
    ==================================================================== */

    async function requestBannerPage(apiOptions, allowFallback) {
        const fields = allowFallback
            ? ORDER_BY_FALLBACKS
            : [state.orderByField || "siteName"];

        let lastResult = null;
        let lastError = null;

        for (const orderBy of fields) {
            try {
                const response = await apiGetBanners({
                    ...apiOptions,
                    orderBy,
                    direction: "asc"
                });

                const result = unwrapListResponse(response);

                lastResult = result;

                /*
                 * Firestore orderBy excludes documents that do not
                 * contain the selected field. Try a legacy ordering
                 * field if the first unfiltered query returns no items.
                 */
                if (
                    result.items.length > 0 ||
                    result.total === 0
                ) {
                    state.orderByField = orderBy;
                    return result;
                }

            } catch (error) {
                lastError = error;

                if (!allowFallback) {
                    throw error;
                }
            }
        }

        if (lastResult) {
            state.orderByField = fields[fields.length - 1];
            return lastResult;
        }

        throw lastError || new Error("Could not load Banners.");
    }

    async function refresh(options = {}) {
        if (!state.initialized) {
            throw new Error(
                "AdminBanners has not been initialized."
            );
        }

        requireAdminAccess();

        const append = options.append === true;
        const force = options.force === true;

        if (
            state.loading &&
            !force
        ) {
            return getState();
        }

        if (
            append &&
            (
                !state.hasMore ||
                !state.nextCursor
            )
        ) {
            return getState();
        }

        if (force && searchTimer) {
            window.clearTimeout(searchTimer);
            searchTimer = null;
        }

        const currentRequest = ++requestSequence;

        if (
            force &&
            !append &&
            options.reset === true
        ) {
            state.items = [];
            state.total = null;
            state.hasMore = false;
            state.nextCursor = "";
            state.loaded = false;
        }

        state.loading = true;
        state.error = null;

        emit(EVENTS.LOADING, {
            loading: true,
            collection: COLLECTION
        });

        render();

        try {
            const apiOptions = {
                limit: toSafeLimit(
                    options.limit || PAGE_LIMIT
                )
            };

            if (state.searchQuery) {
                apiOptions.search = state.searchQuery;
            }

            if (state.activeFilter === "active") {
                apiOptions.active = true;
            } else if (state.activeFilter === "inactive") {
                apiOptions.active = false;
            }

            if (append && state.nextCursor) {
                apiOptions.cursor = state.nextCursor;
                apiOptions.orderBy = state.orderByField;
            }

            const canTryLegacyFields =
                !append &&
                !state.searchQuery &&
                state.activeFilter === "all" &&
                !apiOptions.cursor;

            const result = await requestBannerPage(
                apiOptions,
                canTryLegacyFields
            );

            if (currentRequest !== requestSequence) {
                return getState();
            }

            const receivedItems = result.items
                .map(normalizeBannerRecord)
                .filter(item => Boolean(item.id));

            if (append) {
                const indexById = new Map(
                    state.items.map(
                        (item, index) => [item.id, index]
                    )
                );

                receivedItems.forEach(item => {
                    const existingIndex = indexById.get(item.id);

                    if (existingIndex === undefined) {
                        indexById.set(
                            item.id,
                            state.items.length
                        );

                        state.items.push(item);

                    } else {
                        state.items[existingIndex] = item;
                    }
                });

            } else {
                state.items = receivedItems;
            }

            state.total = result.total;

            state.hasMore = Boolean(
                result.hasMore &&
                result.nextCursor
            );

            state.nextCursor = state.hasMore
                ? result.nextCursor
                : "";

            state.loaded = true;
            state.loading = false;
            state.error = null;

            state.lastUpdatedAt = new Date().toISOString();

            render();

            emit(EVENTS.LOADING, {
                loading: false,
                collection: COLLECTION
            });

            emit(EVENTS.PAGINATION, {
                hasMore: state.hasMore,
                nextCursor: state.nextCursor
            });

            return getState();

        } catch (error) {
            if (currentRequest !== requestSequence) {
                return getState();
            }

            state.loading = false;
            state.error = normalizeError(error);

            render();

            emit(EVENTS.LOADING, {
                loading: false,
                collection: COLLECTION
            });

            emit(EVENTS.ERROR, {
                collection: COLLECTION,
                error: state.error
            });

            throw error;
        }
    }

    async function loadMore() {
        if (
            state.loading ||
            state.saving ||
            state.deleting ||
            !state.hasMore ||
            !state.nextCursor
        ) {
            return getState();
        }

        return refresh({
            append: true
        });
    }

    /* ====================================================================
       SHARED ADMINCONTENT FILTER INTEGRATION
    ==================================================================== */

    function normalizeStatusFilter(value) {
        const status = safeString(value).toLowerCase();

        return [
            "all",
            "active",
            "inactive"
        ].includes(status)
            ? status
            : "all";
    }

    function resetForFilterChange() {
        requestSequence += 1;

        if (searchTimer) {
            window.clearTimeout(searchTimer);
            searchTimer = null;
        }

        state.items = [];
        state.total = null;
        state.hasMore = false;
        state.nextCursor = "";
        state.orderByField = "siteName";

        state.loaded = false;
        state.error = null;
        state.loading = true;

        render();
    }

    function setFilters(filters = {}, options = {}) {
        const nextSearch = Object.prototype.hasOwnProperty.call(
            filters,
            "search"
        )
            ? safeString(filters.search).slice(0, MAX_SEARCH_LENGTH)
            : state.searchQuery;

        const nextStatus = Object.prototype.hasOwnProperty.call(
            filters,
            "status"
        )
            ? normalizeStatusFilter(filters.status)
            : state.activeFilter;

        const searchChanged =
            nextSearch !== state.searchQuery;

        const statusChanged =
            nextStatus !== state.activeFilter;

        if (!searchChanged && !statusChanged) {
            return getState();
        }

        state.searchQuery = nextSearch;
        state.activeFilter = nextStatus;

        if (
            dom.search &&
            dom.search.value !== nextSearch
        ) {
            dom.search.value = nextSearch;
        }

        emit(EVENTS.SEARCH, {
            query: state.searchQuery
        });

        emit(EVENTS.FILTER, {
            status: state.activeFilter
        });

        resetForFilterChange();

        const shouldDebounce =
            options.debounce === true &&
            searchChanged &&
            !statusChanged;

        if (shouldDebounce) {
            searchTimer = window.setTimeout(() => {
                searchTimer = null;

                refresh({
                    force: true,
                    reset: true
                }).catch(error => {
                    console.error(
                        "[AdminBanners] Search failed.",
                        error
                    );
                });

            }, SEARCH_DELAY_MS);

        } else if (state.initialized) {
            refresh({
                force: true,
                reset: true
            }).catch(error => {
                console.error(
                    "[AdminBanners] Filter refresh failed.",
                    error
                );
            });
        }

        return getState();
    }

    function setSearchQuery(value, options = {}) {
        return setFilters(
            {
                search: safeString(value).slice(
                    0,
                    MAX_SEARCH_LENGTH
                )
            },
            {
                debounce: options.immediate !== true
            }
        );
    }

    function setActiveFilter(value) {
        return setFilters({
            status: value
        });
    }

    function setSortMode(value) {
        state.sortMode = value === "name"
            ? "name"
            : "order";

        render();

        return getState();
    }

    /* ====================================================================
       EVENT HANDLERS
    ==================================================================== */

    function handleClick(event) {
        const target = isElement(event.target)
            ? event.target
            : null;

        if (
            !target ||
            !dom.root?.contains(target)
        ) {
            return;
        }

        if (target.closest("[data-banner-add]")) {
            event.preventDefault();
            openCreateDialog();
            return;
        }

        const editButton = target.closest(
            "[data-banner-edit]"
        );

        if (editButton) {
            event.preventDefault();

            openEditDialog(
                safeString(editButton.dataset.bannerEdit)
            );

            return;
        }

        const deleteButton = target.closest(
            "[data-banner-delete]"
        );

        if (deleteButton) {
            event.preventDefault();

            openDeleteDialog(
                safeString(deleteButton.dataset.bannerDelete)
            );

            return;
        }

        if (
            target.closest(
                "[data-banner-close-form], [data-banner-cancel-form]"
            )
        ) {
            event.preventDefault();
            closeForm();
            return;
        }

        if (target.closest("[data-banner-cancel-delete]")) {
            event.preventDefault();
            closeDeleteDialog();
            return;
        }

        if (target.closest("[data-banner-confirm-delete]")) {
            event.preventDefault();
            void confirmDelete();
            return;
        }

        if (target.closest("[data-banner-load-more]")) {
            event.preventDefault();

            loadMore().catch(error => {
                console.error(
                    "[AdminBanners] Pagination failed.",
                    error
                );
            });

            return;
        }

        if (target.closest("[data-banner-retry]")) {
            event.preventDefault();

            refresh({
                force: true
            }).catch(error => {
                console.error(
                    "[AdminBanners] Retry failed.",
                    error
                );
            });
        }
    }

    function handleInput(event) {
        const target = event.target;

        if (!isElement(target)) return;

        if (target.matches("[data-banner-search]")) {
            setSearchQuery(target.value);
            return;
        }

        if (target.matches('[name="image"]')) {
            updateImagePreview();
        }
    }

    function handleSubmit(event) {
        if (
            isElement(event.target) &&
            event.target.matches("[data-banner-form]")
        ) {
            void handleFormSubmit(event);
        }
    }

    function handleDialogClick(event) {
        if (event.target === dom.formDialog) {
            closeForm();
        }

        if (event.target === dom.deleteDialog) {
            closeDeleteDialog();
        }
    }

    function handleDialogCancel(event) {
        if (event.target === dom.formDialog) {
            if (state.saving) {
                event.preventDefault();
                return;
            }

            event.preventDefault();
            closeForm();
            return;
        }

        if (event.target === dom.deleteDialog) {
            if (state.deleting) {
                event.preventDefault();
                return;
            }

            event.preventDefault();
            closeDeleteDialog();
        }
    }

    /* ====================================================================
       EVENT BINDING
    ==================================================================== */

    function bindEvents() {
        if (
            eventsBound ||
            !dom.root
        ) {
            return;
        }

        dom.root.addEventListener(
            "click",
            handleClick
        );

        dom.root.addEventListener(
            "input",
            handleInput
        );

        dom.root.addEventListener(
            "submit",
            handleSubmit
        );

        dom.formDialog?.addEventListener(
            "click",
            handleDialogClick
        );

        dom.deleteDialog?.addEventListener(
            "click",
            handleDialogClick
        );

        dom.formDialog?.addEventListener(
            "cancel",
            handleDialogCancel
        );

        dom.deleteDialog?.addEventListener(
            "cancel",
            handleDialogCancel
        );

        eventsBound = true;
    }

    function unbindEvents() {
        if (
            !eventsBound ||
            !dom.root
        ) {
            return;
        }

        dom.root.removeEventListener(
            "click",
            handleClick
        );

        dom.root.removeEventListener(
            "input",
            handleInput
        );

        dom.root.removeEventListener(
            "submit",
            handleSubmit
        );

        dom.formDialog?.removeEventListener(
            "click",
            handleDialogClick
        );

        dom.deleteDialog?.removeEventListener(
            "click",
            handleDialogClick
        );

        dom.formDialog?.removeEventListener(
            "cancel",
            handleDialogCancel
        );

        dom.deleteDialog?.removeEventListener(
            "cancel",
            handleDialogCancel
        );

        eventsBound = false;
    }

    /* ====================================================================
       INITIALIZATION AND CLEANUP
    ==================================================================== */

    async function init(options = {}) {
        if (state.initialized) {
            return getState();
        }

        const container = options.container;

        if (!isElement(container)) {
            throw new TypeError(
                "AdminBanners.init() requires a valid container Element."
            );
        }

        if (
            options.collection &&
            safeString(options.collection).toLowerCase() !== COLLECTION
        ) {
            throw new Error(
                `AdminBanners can only manage the ${COLLECTION} collection.`
            );
        }

        requireAdminAccess();
        getAdminAPI();

        dom.root = container;

        onStateChange =
            typeof options.onStateChange === "function"
                ? options.onStateChange
                : null;

        notify =
            typeof options.notify === "function"
                ? options.notify
                : null;

        dom.root.innerHTML = buildMarkup();

        cacheElements();
        bindEvents();

        state.initialized = true;
        state.loaded = false;
        state.loading = false;
        state.saving = false;
        state.deleting = false;

        state.items = [];
        state.total = null;

        state.hasMore = false;
        state.nextCursor = "";

        state.searchQuery = "";
        state.activeFilter = "all";
        state.sortMode = "order";
        state.orderByField = "siteName";

        state.error = null;
        state.lastUpdatedAt = null;

        state.editingId = "";
        state.pendingDeleteId = "";

        if (dom.search) {
            dom.search.value = "";
        }

        render();

        // AdminContent owns the initial collection read.
        // This prevents duplicate first-page requests.

        if (options.autoLoad === true) {
            try {
                await refresh({
                    force: true
                });

            } catch (error) {
                console.error(
                    "[AdminBanners] Initial load failed.",
                    error
                );
            }
        }

        return getState();
    }

    function destroy() {
        requestSequence += 1;

        if (searchTimer) {
            window.clearTimeout(searchTimer);
            searchTimer = null;
        }

        unbindEvents();

        closeDialog(dom.formDialog);
        closeDialog(dom.deleteDialog);

        if (dom.root) {
            dom.root.innerHTML = "";
        }

        Object.keys(dom).forEach(key => {
            dom[key] = null;
        });

        onStateChange = null;
        notify = null;

        state.initialized = false;
        state.loaded = false;
        state.loading = false;
        state.saving = false;
        state.deleting = false;

        state.items = [];
        state.total = null;

        state.hasMore = false;
        state.nextCursor = "";

        state.searchQuery = "";
        state.activeFilter = "all";
        state.sortMode = "order";
        state.orderByField = "siteName";

        state.error = null;
        state.lastUpdatedAt = null;

        state.editingId = "";
        state.pendingDeleteId = "";

        return true;
    }

    /* ====================================================================
       PUBLIC MODULE API — consumed by admin.content.js
    ==================================================================== */

    window.AdminBanners = Object.freeze({

        init,

        refresh,

        loadMore,

        getState,

        destroy,

        openCreateDialog,

        setSearchQuery,

        setSortMode,

        setActiveFilter,

        setFilters,

        EVENTS

    });

    console.info(
        "[AdminBanners] Module loaded successfully."
    );

})(window, document);
