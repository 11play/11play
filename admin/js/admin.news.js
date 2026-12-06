
"use strict";

/* ========================================================================
   11PLAY — ADMIN NEWS MANAGEMENT
   File: admin/js/admin.news.js
   Replacement version: 4.1

   Integration:
   AdminContent -> AdminNews -> AdminAPI -> FunctionsClient -> Firestore

   Collection: news

   Features:
   - Create, Read, Update and Delete News
   - Bengali + English search
   - Active / Inactive filtering
   - Cursor-based pagination
   - Image preview
   - Safe image and destination URL validation
   - Legacy field-name compatibility
   - Preserve unrelated Firestore fields during updates
   - Admin authorization checks
   - No direct Firestore or Storage access
======================================================================== */

(function initializeAdminNews(window, document) {
    "use strict";

    const COLLECTION = "news";
    const DEFAULT_LIMIT = 50;
    const MAX_LIMIT = 100;
    const MAX_SEARCH_LENGTH = 120;
    const MAX_TITLE_LENGTH = 180;
    const MAX_DESCRIPTION_LENGTH = 5000;
    const MAX_LINK_LABEL_LENGTH = 60;
    const MAX_URL_LENGTH = 2048;
    const SEARCH_DELAY_MS = 300;

    const TITLE_FIELDS = Object.freeze([
        "title", "headline", "name"
    ]);

    const DESCRIPTION_FIELDS = Object.freeze([
        "description", "content", "summary", "body", "excerpt"
    ]);

    const IMAGE_FIELDS = Object.freeze([
        "image", "imageUrl", "thumbnail", "thumbnailUrl", "photo"
    ]);

    const LINK_FIELDS = Object.freeze([
        "link", "url", "href", "articleUrl"
    ]);

    const DATE_FIELDS = Object.freeze([
        "publishedAt", "publishDate", "publicationDate", "date"
    ]);

    const LINK_LABEL_FIELDS = Object.freeze([
        "linkLabel", "buttonText", "ctaText"
    ]);

    const ORDER_BY_FALLBACKS = Object.freeze([
        "createdAt", "updatedAt", "title", "name"
    ]);

    const EVENTS = Object.freeze({
        UPDATED: "admin-news:updated",
        LOADING: "admin-news:loading",
        ERROR: "admin-news:error",
        CREATED: "admin-news:created",
        EDITED: "admin-news:edited",
        DELETED: "admin-news:deleted",
        SEARCH: "admin-news:search",
        PAGINATION: "admin-news:pagination"
    });

    const state = {
        initialized: false,
        loaded: false,
        loading: false,
        saving: false,
        deleting: false,
        items: [],
        totalNumber: null,
        hasMore: false,
        nextCursor: "",
        searchQuery: "",
        externalFilters: {
            search: "",
            category: "all",
            status: "all"
        },
        orderByField: "createdAt",
        error: null,
        lastUpdatedAt: null,
        editingId: "",
        pendingDeleteId: ""
    };

    const dom = {
        root: null,
        search: null,
        list: null,
        count: null,
        updatedAt: null,
        pagination: null,
        paginationInfo: null,
        loadMore: null,
        formDialog: null,
        deleteDialog: null,
        form: null,
        formTitle: null,
        formError: null,
        save: null,
        imagePreview: null,
        imagePreviewEmpty: null,
        deleteMessage: null,
        deleteConfirm: null
    };

    let onStateChange = null;
    let notify = null;
    let searchTimer = null;
    let requestSequence = 0;
    let eventsBound = false;

    /* ====================================================================
       GENERAL HELPERS
    ==================================================================== */

    function toSafeString(value, fallback = "") {
        if (value === null || value === undefined) return fallback;
        return String(value).normalize("NFKC").trim() || fallback;
    }

    function normalizeSearchText(value) {
        return toSafeString(value)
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

    function formatNumber(value) {
        const number = Number(value);
        return Number.isFinite(number)
            ? new Intl.NumberFormat("en-US").format(number)
            : "0";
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

    function hasMeaningfulValue(value) {
        return value !== null &&
            value !== undefined &&
            !(typeof value === "string" && value.trim() === "");
    }

    function emit(eventName, detail = {}) {
        window.dispatchEvent(
            new window.CustomEvent(eventName, { detail })
        );
    }

    function normalizeError(error) {
        const rawCode = toSafeString(error?.code);
        return {
            code: rawCode.includes("/")
                ? rawCode.split("/").pop()
                : rawCode || "news-error",
            message: toSafeString(error?.message) ||
                "The News operation could not be completed."
        };
    }

    function assertSuccessfulResponse(response, fallbackMessage) {
        if (
            response &&
            typeof response === "object" &&
            response.success === false
        ) {
            throw new Error(
                toSafeString(response.message) || fallbackMessage
            );
        }
        return response;
    }

    function showNotification(message, options = {}) {
        const text = toSafeString(message);
        if (!text) return;

        if (typeof notify === "function") {
            notify(text, options);
            return;
        }

        if (typeof window.AdminApp?.showToast === "function") {
            window.AdminApp.showToast(text, options);
            return;
        }

        (options.type === "error" ? console.error : console.info)
            .call(console, "[AdminNews]", text);
    }

    function requireAdminAccess() {
        if (
            typeof window.AdminApp?.isAuthorized !== "function" ||
            window.AdminApp.isAuthorized() !== true
        ) {
            throw new Error(
                "Verified Admin access is required to manage News."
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
        const number = Math.floor(Number(value) || DEFAULT_LIMIT);
        return Math.min(MAX_LIMIT, Math.max(1, number));
    }

    /* ====================================================================
       ADMIN API ADAPTERS — NO DIRECT FIRESTORE / STORAGE ACCESS
    ==================================================================== */

    function apiGetNews(options = {}) {
        const api = getAdminAPI();

        if (typeof api.getAdminNews === "function") {
            return api.getAdminNews(options);
        }

        if (typeof api.getAdminContent === "function") {
            return api.getAdminContent(COLLECTION, options);
        }

        throw new Error(
            "News Read API is unavailable in admin.api.js."
        );
    }

    function apiCreateNews(data) {
        const api = getAdminAPI();

        if (typeof api.createAdminNews === "function") {
            return api.createAdminNews(data);
        }

        if (typeof api.createAdminContent === "function") {
            return api.createAdminContent(COLLECTION, data);
        }

        throw new Error(
            "News Create API is unavailable in admin.api.js."
        );
    }

    function apiUpdateNews(id, data) {
        const api = getAdminAPI();

        if (typeof api.updateAdminNews === "function") {
            return api.updateAdminNews(id, data);
        }

        if (typeof api.updateAdminContent === "function") {
            return api.updateAdminContent(COLLECTION, id, data);
        }

        throw new Error(
            "News Update API is unavailable in admin.api.js."
        );
    }

    function apiDeleteNews(id) {
        const api = getAdminAPI();

        if (typeof api.deleteAdminNews === "function") {
            return api.deleteAdminNews(id);
        }

        if (typeof api.deleteAdminContent === "function") {
            return api.deleteAdminContent(COLLECTION, id);
        }

        throw new Error(
            "News Delete API is unavailable in admin.api.js."
        );
    }

    /* ====================================================================
       API RESPONSE NORMALIZATION
    ==================================================================== */

    function extractTotal(...sources) {
        for (const source of sources) {
            if (!isPlainObject(source)) continue;

            const candidates = [
                source.total,
                source.totalCount,
                source.totalNumber,
                source.totalRecords,
                source.totalDocuments,
                source.totalItems,
                source.pagination?.total,
                source.pagination?.totalCount,
                source.meta?.total,
                source.meta?.totalCount
            ];

            for (const value of candidates) {
                if (
                    value !== null &&
                    value !== undefined &&
                    value !== "" &&
                    Number.isFinite(Number(value)) &&
                    Number(value) >= 0
                ) {
                    return Math.floor(Number(value));
                }
            }
        }
        return null;
    }

    function unwrapListResponse(response) {
        if (Array.isArray(response)) {
            return {
                items: response,
                totalNumber: response.length,
                hasMore: false,
                nextCursor: ""
            };
        }

        const outer = isPlainObject(response) ? response : {};

        if (outer.success === false) {
            throw new Error(
                toSafeString(outer.message) || "Could not load News."
            );
        }

        const nested = isPlainObject(outer.data)
            ? outer.data
            : outer;

        if (nested.success === false) {
            throw new Error(
                toSafeString(nested.message) || "Could not load News."
            );
        }

        const items =
            Array.isArray(outer.data) ? outer.data :
            Array.isArray(outer.items) ? outer.items :
            Array.isArray(nested.items) ? nested.items :
            Array.isArray(nested.news) ? nested.news :
            Array.isArray(nested.documents) ? nested.documents :
            Array.isArray(nested.results) ? nested.results :
            Array.isArray(nested.data) ? nested.data :
            [];

        const nextCursor = toSafeString(
            outer.nextCursor ||
            outer.nextPageCursor ||
            outer.nextPageToken ||
            nested.nextCursor ||
            nested.nextPageCursor ||
            nested.nextPageToken ||
            nested.pagination?.nextCursor ||
            nested.pagination?.nextPageToken
        );

        const totalNumber = extractTotal(
            nested,
            outer,
            nested.pagination,
            outer.pagination
        );

        const hasMore = Boolean(nextCursor) &&
            outer.hasMore !== false &&
            nested.hasMore !== false &&
            nested.pagination?.hasMore !== false;

        return {
            items,
            totalNumber,
            hasMore,
            nextCursor
        };
    }

    /* ====================================================================
       DATE HELPERS
    ==================================================================== */

    function resolveDate(value) {
        if (!value) return null;

        if (value instanceof Date) {
            return Number.isNaN(value.getTime()) ? null : value;
        }

        if (typeof value?.toDate === "function") {
            try {
                const date = value.toDate();
                return date instanceof Date && !Number.isNaN(date.getTime())
                    ? date
                    : null;
            } catch (_) {
                return null;
            }
        }

        if (typeof value?.toMillis === "function") {
            try {
                const date = new Date(value.toMillis());
                return Number.isNaN(date.getTime()) ? null : date;
            } catch (_) {
                return null;
            }
        }

        if (Number.isFinite(value?.seconds)) {
            const date = new Date(value.seconds * 1000);
            return Number.isNaN(date.getTime()) ? null : date;
        }

        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? null : date;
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

    function dateForInput(value) {
        if (
            typeof value === "string" &&
            /^\d{4}-\d{2}-\d{2}$/.test(value.trim())
        ) {
            const [year, month, day] = value.trim().split("-").map(Number);
            const check = new Date(Date.UTC(year, month - 1, day));

            if (
                check.getUTCFullYear() === year &&
                check.getUTCMonth() === month - 1 &&
                check.getUTCDate() === day
            ) {
                return value.trim();
            }
        }

        const date = resolveDate(value);
        if (!date) return "";

        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        return `${year}-${month}-${day}`;
    }

    function todayForInput() {
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, "0");
        const day = String(now.getDate()).padStart(2, "0");
        return `${year}-${month}-${day}`;
    }

    function dateFromInput(value) {
        const source = toSafeString(value);

        if (!/^\d{4}-\d{2}-\d{2}$/.test(source)) {
            throw new Error("Select a valid Publish Date.");
        }

        const [year, month, day] = source.split("-").map(Number);

        if (year < 1000 || year > 9999) {
            throw new Error("The selected Publish Date is invalid.");
        }

        const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));

        if (
            date.getUTCFullYear() !== year ||
            date.getUTCMonth() !== month - 1 ||
            date.getUTCDate() !== day
        ) {
            throw new Error("The selected Publish Date is invalid.");
        }

        return date.toISOString();
    }

    /* ====================================================================
       SAFE URL / IMAGE HELPERS
    ==================================================================== */

    function getProjectBaseUrl() {
        const configured = toSafeString(
            document.documentElement?.dataset?.mainSiteUrl
        );

        try {
            const base = configured
                ? new URL(configured, document.baseURI)
                : new URL("../", document.baseURI);

            if (!["http:", "https:"].includes(base.protocol)) {
                return document.baseURI;
            }

            return base.href.endsWith("/") ? base.href : `${base.href}/`;
        } catch (_) {
            return document.baseURI;
        }
    }

    function resolveSafeUrl(value) {
        const source = toSafeString(value);

        if (
            !source ||
            source.length > MAX_URL_LENGTH ||
            source.includes("\\") ||
            /[\u0000-\u001F\u007F]/.test(source) ||
            /^\/\//.test(source) ||
            /^(javascript|data|vbscript|blob|file):/i.test(source) ||
            /(?:^|\/)\.\.(?:\/|$)/.test(source)
        ) {
            return "";
        }

        const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(source);
        if (hasScheme && !/^https?:\/\//i.test(source)) return "";

        try {
            const url = new URL(source, getProjectBaseUrl());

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
        const source = toSafeString(value);
        const previewUrl = resolveSafeUrl(source);

        if (!previewUrl) {
            return {
                valid: false,
                message:
                    "Enter a valid HTTP/HTTPS image URL or a safe project-relative image path."
            };
        }

        return {
            valid: true,
            value: /^https?:\/\//i.test(source) ? previewUrl : source,
            previewUrl
        };
    }

    function validateLink(value) {
        const source = toSafeString(value);
        const href = resolveSafeUrl(source);

        if (!href) {
            return {
                valid: false,
                message:
                    "Enter a valid HTTP/HTTPS News Link or a safe project-relative path."
            };
        }

        return {
            valid: true,
            value: /^https?:\/\//i.test(source) ? href : source,
            href
        };
    }

    /* ====================================================================
       LEGACY FIELD COMPATIBILITY
    ==================================================================== */

    function readExistingField(record, aliases, fallback = "") {
        if (!isPlainObject(record)) return fallback;

        for (const field of aliases) {
            if (
                Object.prototype.hasOwnProperty.call(record, field) &&
                hasMeaningfulValue(record[field])
            ) {
                return record[field];
            }
        }
        return fallback;
    }

    function findExistingField(record, aliases, fallback) {
        if (!isPlainObject(record)) return fallback;

        const populated = aliases.find(field =>
            Object.prototype.hasOwnProperty.call(record, field) &&
            hasMeaningfulValue(record[field])
        );

        if (populated) return populated;

        return aliases.find(field =>
            Object.prototype.hasOwnProperty.call(record, field)
        ) || fallback;
    }

    function getRecordStatus(record) {
        // The existing public News module treats only active:false as hidden.
        // Keep legacy records without this field visible.
        return record?.active === false ? false : true;
    }

    function normalizeNewsRecord(record) {
        const source = isPlainObject(record)
            ? { ...record }
            : {};

        const nested = isPlainObject(source.data)
            ? { ...source.data, ...source }
            : source;

        return {
            ...nested,
            id: toSafeString(
                nested.id || nested.newsId || nested.docId || nested.documentId
            ),
            _title: toSafeString(readExistingField(nested, TITLE_FIELDS)),
            _description: toSafeString(readExistingField(nested, DESCRIPTION_FIELDS)),
            _image: toSafeString(readExistingField(nested, IMAGE_FIELDS)),
            _link: toSafeString(readExistingField(nested, LINK_FIELDS)),
            _linkLabel: toSafeString(readExistingField(nested, LINK_LABEL_FIELDS)),
            _publishedAt: readExistingField(
                nested,
                DATE_FIELDS,
                nested.createdAt || null
            ),
            _active: getRecordStatus(nested)
        };
    }

    function buildNewsPayload(values, existingRecord = null) {
        const source = isPlainObject(existingRecord)
            ? existingRecord
            : {};

        const titleField = findExistingField(source, TITLE_FIELDS, "title");
        const descriptionField = findExistingField(source, DESCRIPTION_FIELDS, "description");
        const imageField = findExistingField(source, IMAGE_FIELDS, "image");
        const linkField = findExistingField(source, LINK_FIELDS, "link");
        const dateField = findExistingField(source, DATE_FIELDS, "publishedAt");
        const labelField = findExistingField(source, LINK_LABEL_FIELDS, "linkLabel");

        // active is the canonical field read by the public News module.
        // AdminAPI / FunctionsClient owns createdAt, updatedAt and audit fields.
        return {
            [titleField]: values.title,
            [descriptionField]: values.description,
            [imageField]: values.image,
            [linkField]: values.link,
            [dateField]: values.publishedAt,
            [labelField]: values.linkLabel,
            active: values.active
        };
    }

    /* ====================================================================
       SEARCH AND STATUS FILTERS
    ==================================================================== */

    function collectSearchValues(value, output = [], depth = 0) {
        if (
            depth > 8 ||
            value === null ||
            value === undefined
        ) {
            return output;
        }

        if (["string", "number", "boolean"].includes(typeof value)) {
            output.push(String(value));
            return output;
        }

        if (Array.isArray(value)) {
            value.forEach(item => collectSearchValues(item, output, depth + 1));
            return output;
        }

        if (isPlainObject(value)) {
            Object.entries(value).forEach(([key, nested]) => {
                if (key.startsWith("_")) return;
                collectSearchValues(nested, output, depth + 1);
            });
        }

        return output;
    }

    function matchesSearch(item, query = state.searchQuery) {
        const normalizedQuery = normalizeSearchText(query);
        if (!normalizedQuery) return true;

        const searchable = [
            item.id,
            item._title,
            item._description,
            item._image,
            item._link,
            item._linkLabel,
            formatDate(item._publishedAt),
            ...collectSearchValues(item)
        ].join(" ");

        const text = normalizeSearchText(searchable);
        const terms = normalizedQuery.split(/[\s,;|]+/).filter(Boolean);

        return terms.every(term => text.includes(term));
    }

    function matchesExternalFilters(item) {
        const status = state.externalFilters.status;

        if (status === "active" && item._active !== true) return false;
        if (status === "inactive" && item._active !== false) return false;

        return true;
    }

    function getVisibleItems() {
        return state.items.filter(item =>
            matchesSearch(item) && matchesExternalFilters(item)
        );
    }

    function normalizeStatus(value) {
        const status = toSafeString(value).toLowerCase();
        return ["all", "active", "inactive"].includes(status)
            ? status
            : "all";
    }

    /* ====================================================================
       PUBLIC STATE AND ADMINCONTENT CALLBACK
    ==================================================================== */

    function getState() {
        return {
            collection: COLLECTION,
            initialized: state.initialized,
            loaded: state.loaded,
            loading: state.loading,
            saving: state.saving,
            deleting: state.deleting,
            items: state.items.map(item => ({ ...item })),
            count: state.items.length,
            totalNumber: state.totalNumber,
            totalCount: state.totalNumber,
            total: state.totalNumber,
            hasMore: state.hasMore,
            nextCursor: state.nextCursor,
            search: state.searchQuery,
            searchQuery: state.searchQuery,
            filters: { ...state.externalFilters },
            error: state.error ? { ...state.error } : null,
            updatedAt: state.lastUpdatedAt,
            lastUpdatedAt: state.lastUpdatedAt,
            editingId: state.editingId
        };
    }

    function publishState() {
        const snapshot = getState();

        if (typeof onStateChange === "function") {
            try {
                onStateChange(snapshot);
            } catch (error) {
                console.error("[AdminNews] State callback failed.", error);
            }
        }

        emit(EVENTS.UPDATED, snapshot);
    }

    /* ====================================================================
       WORKSPACE MARKUP
    ==================================================================== */

    function buildMarkup() {
        return `
            <section class="admin-content-panel" data-news-workspace>
                <div class="admin-content-control" hidden>
                    <input
                        type="search"
                        data-news-search
                        aria-hidden="true"
                        tabindex="-1"
                        autocomplete="off"
                        maxlength="120"
                        hidden
                    >
                </div>

                <div class="admin-content-toolbar-actions" style="display:flex;width:100%;margin:0 0 16px;">
                    <button
                        type="button"
                        class="admin-content-btn admin-content-btn--primary"
                        data-news-add
                        style="width:100%;justify-content:center;"
                    >
                        <span aria-hidden="true">＋</span>
                        Add News
                    </button>
                </div>

                <div class="admin-content-list-meta" style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 14px;flex-wrap:wrap;">
                    <span data-news-result-count class="admin-content-date">0 News</span>
                    <span data-news-updated-at class="admin-content-date">Not refreshed yet</span>
                </div>

                <div data-news-list aria-live="polite">
                    <div class="admin-content-state">
                        <span class="admin-content-spinner" aria-hidden="true"></span>
                        <h3>Loading News</h3>
                        <p>Please wait while the News collection is loaded.</p>
                    </div>
                </div>

                <div class="admin-content-pagination" data-news-pagination hidden>
                    <span class="admin-content-pagination__info" data-news-pagination-info></span>
                    <div class="admin-content-pagination__actions">
                        <button
                            type="button"
                            class="admin-content-btn admin-content-btn--secondary"
                            data-news-load-more
                        >Load More News</button>
                    </div>
                </div>

                <dialog
                    class="admin-content-dialog"
                    data-news-form-dialog
                    aria-labelledby="admin-news-dialog-title"
                >
                    <form class="admin-content-form" data-news-form novalidate>
                        <header class="admin-content-dialog-header">
                            <div>
                                <h3 id="admin-news-dialog-title" data-news-form-title>Add New News</h3>
                                <p>Create or update a News article for the public frontend.</p>
                            </div>
                            <button
                                type="button"
                                class="admin-content-dialog-close"
                                data-news-close-form
                                aria-label="Close News form"
                            >×</button>
                        </header>

                        <div class="admin-content-dialog-body">
                            <div
                                class="admin-content-alert admin-content-alert--error"
                                data-news-form-error
                                role="alert"
                                hidden
                            ></div>

                            <div class="admin-content-form-grid">
                                <div class="admin-content-field admin-content-field--full">
                                    <label class="admin-content-field__label" for="admin-news-title">
                                        News Title <span class="admin-content-field__required">*</span>
                                    </label>
                                    <input
                                        id="admin-news-title"
                                        type="text"
                                        name="title"
                                        class="admin-content-input"
                                        maxlength="180"
                                        placeholder="Enter News Title"
                                        required
                                    >
                                </div>

                                <div class="admin-content-field">
                                    <label class="admin-content-field__label" for="admin-news-published-at">
                                        Publish Date <span class="admin-content-field__required">*</span>
                                    </label>
                                    <input
                                        id="admin-news-published-at"
                                        type="date"
                                        name="publishedAt"
                                        class="admin-content-input"
                                        required
                                    >
                                </div>

                                <div class="admin-content-field">
                                    <label class="admin-content-field__label" for="admin-news-active">News Status</label>
                                    <select id="admin-news-active" name="active" class="admin-content-input">
                                        <option value="true">Active — visible on website</option>
                                        <option value="false">Inactive — hidden on website</option>
                                    </select>
                                    <small class="admin-content-field__help">
                                        Inactive News is hidden by the public News module.
                                    </small>
                                </div>

                                <div class="admin-content-field admin-content-field--full">
                                    <label class="admin-content-field__label" for="admin-news-image">
                                        News Image URL <span class="admin-content-field__required">*</span>
                                    </label>
                                    <input
                                        id="admin-news-image"
                                        type="text"
                                        name="image"
                                        class="admin-content-input"
                                        maxlength="2048"
                                        placeholder="https://example.com/news-image.webp"
                                        required
                                    >
                                    <small class="admin-content-field__help">
                                        Enter an HTTP/HTTPS image URL or a safe project-relative image path. Direct upload is not enabled.
                                    </small>
                                </div>

                                <div class="admin-content-field admin-content-field--full">
                                    <div class="admin-content-image-preview">
                                        <span data-news-image-preview-empty>News image preview will appear here.</span>
                                        <img
                                            data-news-image-preview
                                            alt="News image preview"
                                            loading="lazy"
                                            referrerpolicy="no-referrer"
                                            hidden
                                        >
                                    </div>
                                </div>

                                <div class="admin-content-field admin-content-field--full">
                                    <label class="admin-content-field__label" for="admin-news-description">
                                        News Description <span class="admin-content-field__required">*</span>
                                    </label>
                                    <textarea
                                        id="admin-news-description"
                                        name="description"
                                        class="admin-content-textarea"
                                        rows="5"
                                        maxlength="5000"
                                        placeholder="Write the News description..."
                                        required
                                    ></textarea>
                                    <small class="admin-content-field__help">Maximum 5,000 characters.</small>
                                </div>

                                <div class="admin-content-field">
                                    <label class="admin-content-field__label" for="admin-news-link-label">Button Text</label>
                                    <input
                                        id="admin-news-link-label"
                                        type="text"
                                        name="linkLabel"
                                        class="admin-content-input"
                                        maxlength="60"
                                        placeholder="Read More"
                                    >
                                    <small class="admin-content-field__help">
                                        Optional. The public card uses its default label if left blank.
                                    </small>
                                </div>

                                <div class="admin-content-field admin-content-field--full">
                                    <label class="admin-content-field__label" for="admin-news-link">
                                        News Link <span class="admin-content-field__required">*</span>
                                    </label>
                                    <input
                                        id="admin-news-link"
                                        type="text"
                                        name="link"
                                        class="admin-content-input"
                                        maxlength="2048"
                                        placeholder="https://example.com/news-article"
                                        required
                                    >
                                    <small class="admin-content-field__help">
                                        The article destination opened from the public News card.
                                    </small>
                                </div>
                            </div>
                        </div>

                        <footer class="admin-content-form-footer">
                            <p class="admin-content-form-footer__note">
                                Existing News field names and unrelated fields are preserved. Audit timestamps and creator/updater metadata are managed by AdminAPI.
                            </p>
                            <div class="admin-content-form-actions">
                                <button
                                    type="button"
                                    class="admin-content-btn admin-content-btn--secondary"
                                    data-news-cancel-form
                                >Cancel</button>
                                <button
                                    type="submit"
                                    class="admin-content-btn admin-content-btn--primary"
                                    data-news-save
                                >Save News</button>
                            </div>
                        </footer>
                    </form>
                </dialog>

                <dialog
                    class="admin-content-confirm-dialog"
                    data-news-delete-dialog
                    aria-labelledby="admin-news-delete-title"
                >
                    <div class="admin-content-confirm-dialog__icon" aria-hidden="true">!</div>
                    <h3 id="admin-news-delete-title">Delete this News?</h3>
                    <p data-news-delete-message>This News item will be permanently removed.</p>
                    <div class="admin-content-confirm-dialog__actions">
                        <button
                            type="button"
                            class="admin-content-btn admin-content-btn--secondary"
                            data-news-cancel-delete
                        >Cancel</button>
                        <button
                            type="button"
                            class="admin-content-btn admin-content-btn--danger"
                            data-news-confirm-delete
                        >Delete News</button>
                    </div>
                </dialog>
            </section>
        `;
    }

    function cacheElements() {
        dom.search = dom.root.querySelector("[data-news-search]");
        dom.list = dom.root.querySelector("[data-news-list]");
        dom.count = dom.root.querySelector("[data-news-result-count]");
        dom.updatedAt = dom.root.querySelector("[data-news-updated-at]");
        dom.pagination = dom.root.querySelector("[data-news-pagination]");
        dom.paginationInfo = dom.root.querySelector("[data-news-pagination-info]");
        dom.loadMore = dom.root.querySelector("[data-news-load-more]");
        dom.formDialog = dom.root.querySelector("[data-news-form-dialog]");
        dom.deleteDialog = dom.root.querySelector("[data-news-delete-dialog]");
        dom.form = dom.root.querySelector("[data-news-form]");
        dom.formTitle = dom.root.querySelector("[data-news-form-title]");
        dom.formError = dom.root.querySelector("[data-news-form-error]");
        dom.save = dom.root.querySelector("[data-news-save]");
        dom.imagePreview = dom.root.querySelector("[data-news-image-preview]");
        dom.imagePreviewEmpty = dom.root.querySelector("[data-news-image-preview-empty]");
        dom.deleteMessage = dom.root.querySelector("[data-news-delete-message]");
        dom.deleteConfirm = dom.root.querySelector("[data-news-confirm-delete]");
    }

    /* ====================================================================
       RENDERING
    ==================================================================== */

    function renderState(title, message, type = "empty") {
        const isError = type === "error";

        return `
            <div class="admin-content-state${isError ? " admin-content-state--error" : ""}">
                ${type === "loading"
                    ? '<span class="admin-content-spinner" aria-hidden="true"></span>'
                    : '<span class="admin-content-state__icon" aria-hidden="true">▤</span>'
                }
                <h3>${escapeHtml(title)}</h3>
                <p>${escapeHtml(message)}</p>
                ${isError ? `
                    <div class="admin-content-state__actions">
                        <button
                            type="button"
                            class="admin-content-btn admin-content-btn--secondary"
                            data-news-retry
                        >Try Again</button>
                    </div>
                ` : ""}
            </div>
        `;
    }

    function renderNewsCard(item) {
        const id = escapeHtml(item.id);
        const title = escapeHtml(item._title || "Untitled News");
        const rawDescription = item._description || "";
        const description = rawDescription.length > 320
            ? `${escapeHtml(rawDescription.slice(0, 320))}…`
            : escapeHtml(rawDescription);
        const image = resolveSafeUrl(item._image);
        const link = resolveSafeUrl(item._link);
        const statusLabel = item._active ? "Active" : "Inactive";
        const busy = state.saving || state.deleting;

        return `
            <article
                class="admin-content-card"
                data-content-item
                data-news-item
                data-news-card
                data-news-id="${id}"
                data-status="${item._active ? "active" : "inactive"}"
            >
                <div class="admin-content-card__media">
                    ${image ? `
                        <img
                            src="${escapeHtml(image)}"
                            alt="${title}"
                            loading="lazy"
                            referrerpolicy="no-referrer"
                            data-news-card-image
                        >
                    ` : `
                        <div class="admin-content-state">
                            <span class="admin-content-state__icon">▧</span>
                            <p>No News image</p>
                        </div>
                    `}
                </div>

                <div class="admin-content-card__body">
                    <div class="admin-content-table__primary">
                        <div class="admin-content-table__text">
                            <strong title="${title}">${title}</strong>
                            <span class="admin-content-date">
                                Published: ${escapeHtml(formatDate(item._publishedAt))}
                            </span>
                        </div>
                    </div>

                    <p class="admin-content-card__description" style="white-space:pre-wrap;overflow-wrap:anywhere;">
                        ${description}
                    </p>

                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <span class="admin-content-badge ${item._active ? "admin-content-badge--published" : "admin-content-badge--archived"}">
                            ${statusLabel}
                        </span>
                        ${link ? `
                            <a
                                class="admin-content-table__url"
                                href="${escapeHtml(link)}"
                                target="_blank"
                                rel="noopener noreferrer"
                            >Open News Link</a>
                        ` : "<small>No valid News link</small>"}
                    </div>

                    <div class="admin-content-card__footer">
                        <span class="admin-content-date">
                            Created: ${escapeHtml(formatDate(item.createdAt))}
                        </span>
                        <div class="admin-content-table__actions">
                            <button
                                type="button"
                                class="admin-content-btn admin-content-btn--secondary admin-content-btn--small"
                                data-news-edit="${id}"
                                aria-label="Edit ${title}"
                                ${busy ? "disabled" : ""}
                            >✎ Edit</button>
                            <button
                                type="button"
                                class="admin-content-btn admin-content-btn--danger admin-content-btn--small"
                                data-news-delete="${id}"
                                aria-label="Delete ${title}"
                                ${busy ? "disabled" : ""}
                            >Delete</button>
                        </div>
                    </div>
                </div>
            </article>
        `;
    }

    function bindCardImageFallbacks() {
        if (!dom.list) return;

        dom.list.querySelectorAll("img[data-news-card-image]").forEach(image => {
            image.addEventListener("error", () => {
                const media = image.closest(".admin-content-card__media");
                if (!media) return;

                media.innerHTML = `
                    <div class="admin-content-state">
                        <span class="admin-content-state__icon">▧</span>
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
                "Loading News",
                "Please wait while the News collection is loaded.",
                "loading"
            );
        } else if (state.error && !state.items.length) {
            dom.list.innerHTML = renderState(
                "Could not load News",
                state.error.message,
                "error"
            );
        } else if (!visibleItems.length) {
            const filtered = Boolean(
                state.searchQuery ||
                state.externalFilters.search ||
                state.externalFilters.status !== "all"
            );

            dom.list.innerHTML = renderState(
                filtered ? "No matching News" : "No News found",
                filtered
                    ? "No matching News. Try another Bengali or English search term or status filter."
                    : "There are no News records yet. Add your first News item."
            );
        } else {
            dom.list.innerHTML = `
                <div class="admin-content-card-grid">
                    ${visibleItems.map(renderNewsCard).join("")}
                </div>
            `;
            bindCardImageFallbacks();
        }

        if (dom.count) {
            const visible = visibleItems.length;
            const total = state.totalNumber;
            dom.count.textContent = total === null
                ? `${visible} loaded News item${visible === 1 ? "" : "s"}`
                : `${visible} shown · ${formatNumber(total)} total News`;
        }

        if (dom.updatedAt) {
            dom.updatedAt.textContent = state.lastUpdatedAt
                ? `Updated ${formatDate(state.lastUpdatedAt)}`
                : "Not refreshed yet";
        }

        if (dom.pagination) {
            dom.pagination.hidden = !state.hasMore;
        }

        if (dom.paginationInfo) {
            dom.paginationInfo.textContent =
                `${state.items.length} loaded${state.totalNumber !== null
                    ? ` of ${formatNumber(state.totalNumber)}`
                    : ""
                }`;
        }

        if (dom.loadMore) {
            dom.loadMore.disabled =
                state.loading || state.saving || state.deleting || !state.hasMore;
            dom.loadMore.textContent = state.loading
                ? "Loading…"
                : "Load More News";
        }
    }

    function render() {
        renderList();
        publishState();
    }

    /* ====================================================================
       DIALOG / FORM HELPERS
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
            console.error("[AdminNews] Could not open dialog.", error);
            return false;
        }
    }

    function closeDialog(dialog) {
        if (!dialog) return false;

        try {
            if (typeof dialog.close === "function" && dialog.open) {
                dialog.close();
            } else {
                dialog.removeAttribute("open");
            }
            return true;
        } catch (error) {
            console.error("[AdminNews] Could not close dialog.", error);
            return false;
        }
    }

    function setFormError(message = "") {
        if (!dom.formError) return;
        dom.formError.textContent = toSafeString(message);
        dom.formError.hidden = !message;
    }

    function setFieldValue(name, value) {
        const field = dom.form?.elements?.namedItem(name);
        if (!field) return;
        field.value = value === null || value === undefined ? "" : String(value);
    }

    function getFieldValue(name) {
        return toSafeString(dom.form?.elements?.namedItem(name)?.value);
    }

    function updateImagePreview() {
        if (!dom.imagePreview || !dom.imagePreviewEmpty) return;

        const image = resolveSafeUrl(getFieldValue("image"));

        if (!image) {
            dom.imagePreview.removeAttribute("src");
            dom.imagePreview.hidden = true;
            dom.imagePreviewEmpty.hidden = false;
            dom.imagePreviewEmpty.textContent = "News image preview will appear here.";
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

        dom.imagePreview.src = image;
    }

    function setSaving(value) {
        state.saving = value === true;

        if (dom.save) {
            dom.save.disabled = state.saving;
            dom.save.textContent = state.saving
                ? "Saving…"
                : state.editingId
                    ? "Save Changes"
                    : "Save News";
        }

        render();
    }

    function setDeleting(value) {
        state.deleting = value === true;

        if (dom.deleteConfirm) {
            dom.deleteConfirm.disabled = state.deleting;
            dom.deleteConfirm.textContent = state.deleting
                ? "Deleting…"
                : "Delete News";
        }

        render();
    }

    /* ====================================================================
       CREATE / EDIT FORM
    ==================================================================== */

    function openCreateForm() {
        if (!dom.form || state.saving || state.deleting) return false;

        requireAdminAccess();

        state.editingId = "";
        dom.form.reset();

        setFieldValue("publishedAt", todayForInput());
        setFieldValue("active", "true");
        setFieldValue("linkLabel", "");

        if (dom.formTitle) dom.formTitle.textContent = "Add New News";

        if (dom.save) {
            dom.save.disabled = false;
            dom.save.textContent = "Save News";
        }

        setFormError("");
        updateImagePreview();

        if (!openDialog(dom.formDialog)) return false;

        window.setTimeout(() => {
            dom.form?.elements?.namedItem("title")?.focus();
        }, 40);

        publishState();
        return true;
    }

    function openEditForm(id) {
        if (state.saving || state.deleting) return false;

        requireAdminAccess();

        const item = state.items.find(record => record.id === id);

        if (!item || !dom.form) {
            showNotification(
                "The selected News item could not be found. Refresh the list and try again.",
                { type: "error" }
            );
            return false;
        }

        state.editingId = id;
        dom.form.reset();

        setFieldValue("title", item._title);
        setFieldValue("description", item._description);
        setFieldValue("image", item._image);
        setFieldValue("link", item._link);
        setFieldValue("linkLabel", item._linkLabel);
        setFieldValue("publishedAt", dateForInput(item._publishedAt));
        setFieldValue("active", item._active ? "true" : "false");

        if (dom.formTitle) {
            dom.formTitle.textContent = `Edit News · ${item._title || "Untitled"}`;
        }

        if (dom.save) {
            dom.save.disabled = false;
            dom.save.textContent = "Save Changes";
        }

        setFormError("");
        updateImagePreview();

        if (!openDialog(dom.formDialog)) return false;

        window.setTimeout(() => {
            dom.form?.elements?.namedItem("title")?.focus();
        }, 40);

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
        if (state.saving || state.deleting) return false;

        requireAdminAccess();

        const item = state.items.find(record => record.id === id);

        if (!item) {
            showNotification(
                "The selected News item could not be found. Refresh the list and try again.",
                { type: "error" }
            );
            return false;
        }

        state.pendingDeleteId = id;

        if (dom.deleteMessage) {
            dom.deleteMessage.textContent =
                `“${item._title || "Untitled News"}” will be permanently removed from the existing news collection. This action cannot be undone.`;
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
        const title = getFieldValue("title");
        if (!title) throw new Error("News Title is required.");
        if (title.length > MAX_TITLE_LENGTH) {
            throw new Error(`News Title must not exceed ${MAX_TITLE_LENGTH} characters.`);
        }

        const description = getFieldValue("description");
        if (!description) throw new Error("News Description is required.");
        if (description.length > MAX_DESCRIPTION_LENGTH) {
            throw new Error(`News Description must not exceed ${MAX_DESCRIPTION_LENGTH} characters.`);
        }

        const imageResult = validateImage(getFieldValue("image"));
        if (!imageResult.valid) throw new Error(imageResult.message);

        const linkResult = validateLink(getFieldValue("link"));
        if (!linkResult.valid) throw new Error(linkResult.message);

        const publishedAt = dateFromInput(getFieldValue("publishedAt"));
        const linkLabel = getFieldValue("linkLabel");

        if (linkLabel.length > MAX_LINK_LABEL_LENGTH) {
            throw new Error(`Button Text must not exceed ${MAX_LINK_LABEL_LENGTH} characters.`);
        }

        const activeValue = getFieldValue("active");
        if (!["true", "false"].includes(activeValue)) {
            throw new Error("Select a valid News status.");
        }

        return {
            title,
            description,
            image: imageResult.value,
            link: linkResult.value,
            publishedAt,
            linkLabel,
            active: activeValue === "true"
        };
    }

    /* ====================================================================
       CREATE / UPDATE NEWS
    ==================================================================== */

    async function handleFormSubmit(event) {
        if (
            !isElement(event.target) ||
            !event.target.matches("[data-news-form]")
        ) {
            return;
        }

        event.preventDefault();
        if (state.saving || state.deleting) return;

        setFormError("");

        let values;
        try {
            values = collectFormData();
        } catch (error) {
            setFormError(error.message);
            return;
        }

        const editingId = state.editingId;
        const existing = editingId
            ? state.items.find(item => item.id === editingId)
            : null;

        const payload = buildNewsPayload(values, existing);
        setSaving(true);

        try {
            requireAdminAccess();

            let response;

            if (editingId) {
                response = await apiUpdateNews(editingId, payload);
                assertSuccessfulResponse(
                    response,
                    "The News item could not be updated."
                );
            } else {
                response = await apiCreateNews(payload);
                assertSuccessfulResponse(
                    response,
                    "The News item could not be created."
                );
            }

            closeDialog(dom.formDialog);
            dom.form?.reset();
            state.editingId = "";
            setFormError("");
            updateImagePreview();

            if (editingId) {
                emit(EVENTS.EDITED, { collection: COLLECTION, id: editingId });
                showNotification("News updated successfully.", { type: "success" });
            } else {
                emit(EVENTS.CREATED, {
                    collection: COLLECTION,
                    id: toSafeString(response?.id || response?.item?.id || response?.data?.id)
                });
                showNotification("News added successfully.", { type: "success" });
            }

            try {
                await refresh({ force: true });
            } catch (refreshError) {
                console.error("[AdminNews] Save succeeded but refresh failed.", refreshError);
                showNotification(
                    "News was saved, but the list could not refresh. Use the Admin Content Refresh control.",
                    { type: "error" }
                );
            }
        } catch (error) {
            const normalized = normalizeError(error);
            setFormError(normalized.message);
            showNotification(normalized.message, { type: "error" });
        } finally {
            setSaving(false);
        }
    }

    /* ====================================================================
       DELETE NEWS
    ==================================================================== */

    async function confirmDelete() {
        const id = state.pendingDeleteId;

        if (!id || state.deleting || state.saving) return false;

        setDeleting(true);

        try {
            requireAdminAccess();

            const response = await apiDeleteNews(id);
            assertSuccessfulResponse(response, "The News item could not be deleted.");

            closeDialog(dom.deleteDialog);
            state.pendingDeleteId = "";

            emit(EVENTS.DELETED, { collection: COLLECTION, id });
            showNotification("News deleted successfully.", { type: "success" });

            try {
                await refresh({ force: true });
            } catch (refreshError) {
                console.error("[AdminNews] Delete succeeded but refresh failed.", refreshError);
                showNotification(
                    "News was deleted, but the list could not refresh. Use the Admin Content Refresh control.",
                    { type: "error" }
                );
            }

            return true;
        } catch (error) {
            const normalized = normalizeError(error);
            if (dom.deleteMessage) dom.deleteMessage.textContent = normalized.message;
            showNotification(normalized.message, { type: "error" });
            return false;
        } finally {
            setDeleting(false);
        }
    }

    /* ====================================================================
       READ / CURSOR PAGINATION
    ==================================================================== */

    async function requestNewsPage(options, allowOrderFallback) {
        const fields = allowOrderFallback
            ? ORDER_BY_FALLBACKS
            : [state.orderByField || "createdAt"];

        let lastResult = null;
        let lastError = null;

        for (const orderBy of fields) {
            try {
                const response = await apiGetNews({
                    ...options,
                    orderBy
                });

                const result = unwrapListResponse(response);
                lastResult = result;

                // Legacy documents may not contain createdAt. Try another
                // supported ordering field rather than showing an empty list.
                if (
                    result.items.length > 0 ||
                    result.totalNumber === 0 ||
                    !allowOrderFallback
                ) {
                    state.orderByField = orderBy;
                    return result;
                }
            } catch (error) {
                lastError = error;
                if (!allowOrderFallback) throw error;
            }
        }

        if (lastResult) {
            state.orderByField = fields[fields.length - 1];
            return lastResult;
        }

        throw lastError || new Error("Could not load News.");
    }

    async function refresh(options = {}) {
        if (!state.initialized) {
            throw new Error("AdminNews has not been initialized.");
        }

        requireAdminAccess();

        const append = options.append === true;
        const force = options.force === true;

        if (state.loading && !force) return getState();
        if (append && (!state.hasMore || !state.nextCursor)) return getState();

        if (force && searchTimer) {
            window.clearTimeout(searchTimer);
            searchTimer = null;
        }

        const currentRequest = ++requestSequence;

        if (append) {
            // Keep the current page and its cursor while requesting the next page.
        } else if (options.reset === true) {
            state.items = [];
            state.totalNumber = null;
            state.nextCursor = "";
            state.hasMore = false;
            state.loaded = false;
        }

        state.loading = true;
        state.error = null;

        emit(EVENTS.LOADING, {
            collection: COLLECTION,
            loading: true
        });

        render();

        try {
            const apiOptions = {
                limit: toSafeLimit(options.limit || DEFAULT_LIMIT),
                direction: "desc"
            };

            if (state.searchQuery) apiOptions.search = state.searchQuery;
            if (append) apiOptions.cursor = state.nextCursor;

            const allowOrderFallback =
                !append && !apiOptions.cursor;

            const result = await requestNewsPage(
                apiOptions,
                allowOrderFallback
            );

            if (currentRequest !== requestSequence) return getState();

            const received = result.items
                .map(normalizeNewsRecord)
                .filter(item => Boolean(item.id))
                .filter(item => matchesSearch(item, state.searchQuery));

            if (append) {
                const indexById = new Map(
                    state.items.map((item, index) => [item.id, index])
                );

                received.forEach(item => {
                    const index = indexById.get(item.id);
                    if (index === undefined) {
                        indexById.set(item.id, state.items.length);
                        state.items.push(item);
                    } else {
                        state.items[index] = item;
                    }
                });
            } else {
                state.items = received;
            }

            state.totalNumber = result.totalNumber !== null
                ? result.totalNumber
                : !result.hasMore
                    ? state.items.length
                    : null;

            state.hasMore = Boolean(result.hasMore && result.nextCursor);
            state.nextCursor = state.hasMore ? result.nextCursor : "";
            state.loaded = true;
            state.loading = false;
            state.error = null;
            state.lastUpdatedAt = new Date().toISOString();

            emit(EVENTS.LOADING, { collection: COLLECTION, loading: false });
            emit(EVENTS.PAGINATION, {
                collection: COLLECTION,
                hasMore: state.hasMore,
                nextCursor: state.nextCursor
            });

            render();
            return getState();
        } catch (error) {
            if (currentRequest !== requestSequence) return getState();

            state.loading = false;
            state.error = normalizeError(error);

            emit(EVENTS.LOADING, { collection: COLLECTION, loading: false });
            emit(EVENTS.ERROR, {
                collection: COLLECTION,
                error: state.error
            });

            render();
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

        return refresh({ append: true });
    }

    /* ====================================================================
       SMART SEARCH AND ADMINCONTENT FILTER INTEGRATION
    ==================================================================== */

    function setSearchQuery(value, options = {}) {
        const nextQuery = toSafeString(value).slice(0, MAX_SEARCH_LENGTH);

        if (
            nextQuery === state.searchQuery &&
            !(options.immediate === true && searchTimer)
        ) {
            return getState();
        }

        state.searchQuery = nextQuery;
        state.externalFilters.search = nextQuery;

        if (dom.search && dom.search.value !== nextQuery) {
            dom.search.value = nextQuery;
        }

        requestSequence += 1;

        if (searchTimer) {
            window.clearTimeout(searchTimer);
            searchTimer = null;
        }

        state.items = [];
        state.totalNumber = null;
        state.nextCursor = "";
        state.hasMore = false;
        state.loaded = false;
        state.error = null;
        state.loading = true;

        emit(EVENTS.SEARCH, {
            collection: COLLECTION,
            query: nextQuery
        });

        render();

        const execute = () => {
            searchTimer = null;
            refresh({ force: true, reset: true }).catch(error => {
                console.error("[AdminNews] Search failed.", error);
            });
        };

        if (options.immediate === true) {
            execute();
        } else {
            searchTimer = window.setTimeout(execute, SEARCH_DELAY_MS);
        }

        return getState();
    }

    function setFilters(filters = {}) {
        if (!isPlainObject(filters)) return getState();

        const nextSearch = Object.prototype.hasOwnProperty.call(filters, "search")
            ? toSafeString(filters.search).slice(0, MAX_SEARCH_LENGTH)
            : state.externalFilters.search;

        const nextStatus = Object.prototype.hasOwnProperty.call(filters, "status")
            ? normalizeStatus(filters.status)
            : state.externalFilters.status;

        const searchChanged = nextSearch !== state.searchQuery;
        const statusChanged = nextStatus !== state.externalFilters.status;

        state.externalFilters = {
            search: nextSearch,
            category: "all",
            status: nextStatus
        };

        if (dom.search && dom.search.value !== nextSearch) {
            dom.search.value = nextSearch;
        }

        if (searchChanged) {
            if (state.initialized && state.loaded) {
                return setSearchQuery(nextSearch, { immediate: true });
            }

            // Remember the parent search before the first collection read.
            // AdminContent will call refresh after module initialization.
            state.searchQuery = nextSearch;
            requestSequence += 1;

            if (searchTimer) {
                window.clearTimeout(searchTimer);
                searchTimer = null;
            }

            state.items = [];
            state.totalNumber = null;
            state.nextCursor = "";
            state.hasMore = false;
            state.loaded = false;
            state.error = null;
        }

        if (searchChanged || statusChanged) {
            // Do not publish here: AdminContent calls setFilters from its
            // own state-update path, so publishing would create callback loops.
            renderList();
        }

        return getState();
    }

    /* ====================================================================
       EVENT HANDLERS
    ==================================================================== */

    function handleClick(event) {
        const target = isElement(event.target) ? event.target : null;
        if (!target || !dom.root?.contains(target)) return;

        if (target.closest("[data-news-add]")) {
            event.preventDefault();
            openCreateForm();
            return;
        }

        const edit = target.closest("[data-news-edit]");
        if (edit) {
            event.preventDefault();
            openEditForm(toSafeString(edit.dataset.newsEdit));
            return;
        }

        const remove = target.closest("[data-news-delete]");
        if (remove) {
            event.preventDefault();
            openDeleteDialog(toSafeString(remove.dataset.newsDelete));
            return;
        }

        if (target.closest("[data-news-close-form], [data-news-cancel-form]")) {
            event.preventDefault();
            closeForm();
            return;
        }

        if (target.closest("[data-news-cancel-delete]")) {
            event.preventDefault();
            closeDeleteDialog();
            return;
        }

        if (target.closest("[data-news-confirm-delete]")) {
            event.preventDefault();
            void confirmDelete();
            return;
        }

        if (target.closest("[data-news-load-more]")) {
            event.preventDefault();
            loadMore().catch(error => {
                console.error("[AdminNews] Load more failed.", error);
            });
            return;
        }

        if (target.closest("[data-news-retry]")) {
            event.preventDefault();
            refresh({ force: true }).catch(error => {
                console.error("[AdminNews] Retry failed.", error);
            });
        }
    }

    function handleInput(event) {
        const target = event.target;
        if (!isElement(target)) return;

        if (target.matches("[data-news-search]")) {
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
            event.target.matches("[data-news-form]")
        ) {
            void handleFormSubmit(event);
        }
    }

    function handleDialogClick(event) {
        if (event.target === dom.formDialog) closeForm();
        if (event.target === dom.deleteDialog) closeDeleteDialog();
    }

    function handleDialogCancel(event) {
        if (event.target === dom.formDialog) {
            if (state.saving) {
                event.preventDefault();
                return;
            }
            event.preventDefault();
            closeForm();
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

    function bindEvents() {
        if (eventsBound || !dom.root) return;

        dom.root.addEventListener("click", handleClick);
        dom.root.addEventListener("input", handleInput);
        dom.root.addEventListener("submit", handleSubmit);

        dom.formDialog?.addEventListener("click", handleDialogClick);
        dom.deleteDialog?.addEventListener("click", handleDialogClick);
        dom.formDialog?.addEventListener("cancel", handleDialogCancel);
        dom.deleteDialog?.addEventListener("cancel", handleDialogCancel);

        eventsBound = true;
    }

    function unbindEvents() {
        if (!eventsBound || !dom.root) return;

        dom.root.removeEventListener("click", handleClick);
        dom.root.removeEventListener("input", handleInput);
        dom.root.removeEventListener("submit", handleSubmit);

        dom.formDialog?.removeEventListener("click", handleDialogClick);
        dom.deleteDialog?.removeEventListener("click", handleDialogClick);
        dom.formDialog?.removeEventListener("cancel", handleDialogCancel);
        dom.deleteDialog?.removeEventListener("cancel", handleDialogCancel);

        eventsBound = false;
    }

    /* ====================================================================
       INITIALIZATION
    ==================================================================== */

    async function init(options = {}) {
        if (state.initialized) return getState();

        const container = options.container;
        if (!isElement(container)) {
            throw new TypeError(
                "AdminNews.init() requires the container Element supplied by AdminContent."
            );
        }

        if (
            options.collection &&
            toSafeString(options.collection).toLowerCase() !== COLLECTION
        ) {
            throw new Error(`AdminNews can only manage the ${COLLECTION} collection.`);
        }

        requireAdminAccess();
        getAdminAPI();

        dom.root = container;
        onStateChange = typeof options.onStateChange === "function"
            ? options.onStateChange
            : null;
        notify = typeof options.notify === "function"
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
        state.totalNumber = null;
        state.hasMore = false;
        state.nextCursor = "";
        state.searchQuery = "";
        state.externalFilters = {
            search: "",
            category: "all",
            status: "all"
        };
        state.orderByField = "createdAt";
        state.error = null;
        state.lastUpdatedAt = null;
        state.editingId = "";
        state.pendingDeleteId = "";

        render();

        // AdminContent owns the initial collection read.
        // Set autoLoad:true only when using this module independently.
        if (options.autoLoad === true) {
            try {
                await refresh({ force: true });
            } catch (error) {
                console.error("[AdminNews] Initial load failed.", error);
            }
        }

        return getState();
    }

    /* ====================================================================
       CLEANUP
    ==================================================================== */

    function destroy() {
        requestSequence += 1;

        if (searchTimer) {
            window.clearTimeout(searchTimer);
            searchTimer = null;
        }

        unbindEvents();
        closeDialog(dom.formDialog);
        closeDialog(dom.deleteDialog);

        if (dom.root) dom.root.innerHTML = "";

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
        state.totalNumber = null;
        state.hasMore = false;
        state.nextCursor = "";
        state.searchQuery = "";
        state.externalFilters = {
            search: "",
            category: "all",
            status: "all"
        };
        state.orderByField = "createdAt";
        state.error = null;
        state.lastUpdatedAt = null;
        state.editingId = "";
        state.pendingDeleteId = "";

        return true;
    }

    /* ====================================================================
       PUBLIC MODULE API — CONSUMED BY ADMINCONTENT
    ==================================================================== */

    window.AdminNews = Object.freeze({
        init,
        refresh,
        loadMore,
        getState,
        setSearchQuery,
        setFilters,
        openCreateForm,
        openCreateDialog: openCreateForm,
        openEditForm,
        closeForm,
        destroy,
        EVENTS
    });

    console.info("[AdminNews] Module loaded successfully — Version 4.1.");

})(window, document);
