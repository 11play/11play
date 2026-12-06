
"use strict";

/* =========================================================
   11PLAY — ADMIN DASHBOARD API CLIENT
   File: admin/js/admin.api.js

   Responsibilities:
   - Connect Admin modules to FunctionsClient
   - Use Firebase Spark / direct-Firestore architecture
   - Normalize errors and validate request payloads
   - Publish request-state events
   - Never access Firestore directly
   - Never call deployed Cloud Functions

   Supported:
   - Admin session and dashboard summary
   - Registered users and read-only user details
   - Mark Offer as Paid (one-way operation)
   - Sites CRUD
   - Banners CRUD
   - News CRUD
   - Content Search
   - Cursor-based Pagination
   - Backward-compatible Admin module methods

   Security:
   - Sole Admin: casinobuzzbd@gmail.com
   - Client-side checks protect the interface only
   - Firestore Security Rules remain authoritative
   - Content collections are allowlisted
========================================================= */

(function initializeAdminAPI(window) {
    "use strict";

    /* =====================================================
       CONFIGURATION
    ===================================================== */

    const REGION = "asia-south1";
    const SOLE_ADMIN_EMAIL = "casinobuzzbd@gmail.com";

    const DEFAULT_LIMIT = 50;
    const MAXIMUM_LIMIT = 100;
    const MAXIMUM_CURSOR_LENGTH = 512;
    const MAXIMUM_CONTENT_LENGTH = 65536;
    const MAXIMUM_CONTENT_DEPTH = 8;

    const PROFILE_STATUSES = Object.freeze([
        "active",
        "suspended",
        "blocked"
    ]);

    const CONTENT_COLLECTIONS = Object.freeze({
        SITES: "sites",
        BANNERS: "banners",
        NEWS: "news"
    });

    const CONTENT_COLLECTION_VALUES = Object.freeze(
        Object.values(CONTENT_COLLECTIONS)
    );

    const CONTENT_ORDER_FIELDS = Object.freeze([
        "createdAt",
        "updatedAt",
        "order",
        "name",
        "title",
        "siteName"
    ]);

    const CONTENT_RESERVED_FIELDS = new Set([
        "id",
        "createdAt",
        "updatedAt",
        "createdByUid",
        "createdByEmail",
        "updatedByUid",
        "updatedByEmail",
        "deletedAt",
        "deletedByUid",
        "deletedByEmail"
    ]);

    const EVENTS = Object.freeze({
        REQUEST_STARTED: "admin-api:request-started",
        REQUEST_SUCCEEDED: "admin-api:request-succeeded",
        REQUEST_FAILED: "admin-api:request-failed",
        STATE_CHANGED: "admin-api:state-changed"
    });

    const FUNCTION_NAMES = Object.freeze({
        GET_ADMIN_SESSION: "getAdminSession",
        GET_DASHBOARD_SUMMARY: "getAdminDashboardSummary",
        GET_USERS: "getAdminUsers",
        GET_USER_DETAILS: "getAdminUserDetails",
        MARK_OFFER_PAID: "markOfferPaid",
        GET_ADMIN_CONTENT: "getAdminContent",
        CREATE_ADMIN_CONTENT: "createAdminContent",
        UPDATE_ADMIN_CONTENT: "updateAdminContent",
        DELETE_ADMIN_CONTENT: "deleteAdminContent"
    });

    const CLIENT_METHOD_NAMES = Object.freeze({
        [FUNCTION_NAMES.GET_ADMIN_SESSION]: "getAdminSession",
        [FUNCTION_NAMES.GET_DASHBOARD_SUMMARY]: "getAdminDashboardSummary",
        [FUNCTION_NAMES.GET_USERS]: "getAdminUsers",
        [FUNCTION_NAMES.GET_USER_DETAILS]: "getAdminUserDetails",
        [FUNCTION_NAMES.MARK_OFFER_PAID]: "markOfferPaid",
        [FUNCTION_NAMES.GET_ADMIN_CONTENT]: "getAdminContent",
        [FUNCTION_NAMES.CREATE_ADMIN_CONTENT]: "createAdminContent",
        [FUNCTION_NAMES.UPDATE_ADMIN_CONTENT]: "updateAdminContent",
        [FUNCTION_NAMES.DELETE_ADMIN_CONTENT]: "deleteAdminContent"
    });

    const ALLOWED_FUNCTIONS = new Set(
        Object.values(FUNCTION_NAMES)
    );

    /* =====================================================
       ERROR TYPE AND STATE
    ===================================================== */

    class AdminAPIError extends Error {
        constructor({
            code = "unknown",
            message = "The Admin operation could not be completed.",
            details = null,
            field = "",
            functionName = "",
            cause = null
        } = {}) {
            super(message);

            this.name = "AdminAPIError";
            this.code = String(code || "unknown");
            this.details = details;
            this.field = String(field || "");
            this.functionName = String(functionName || "");

            if (cause) {
                this.cause = cause;
            }

            Error.captureStackTrace?.(this, AdminAPIError);
        }
    }

    const state = {
        initialized: false,
        activeRequests: 0,
        lastFunctionName: "",
        lastRequestAt: null,
        lastSuccessAt: null,
        lastError: null
    };

    /* =====================================================
       GENERAL HELPERS
    ===================================================== */

    function isPlainObject(value) {
        if (
            !value ||
            typeof value !== "object" ||
            Array.isArray(value)
        ) {
            return false;
        }

        const prototype = Object.getPrototypeOf(value);

        return (
            prototype === Object.prototype ||
            prototype === null
        );
    }

    function hasOwn(object, property) {
        return Object.prototype.hasOwnProperty.call(
            object,
            property
        );
    }

    function toSafeString(value, fallback = "") {
        if (value === null || value === undefined) {
            return fallback;
        }

        return (
            String(value).normalize("NFKC").trim() ||
            fallback
        );
    }

    function normalizeEmail(value) {
        return toSafeString(value).toLowerCase();
    }

    function cloneValue(value) {
        if (value === null || value === undefined) {
            return value;
        }

        if (typeof window.structuredClone === "function") {
            try {
                return window.structuredClone(value);
            } catch {
                // Use JSON fallback.
            }
        }

        try {
            return JSON.parse(JSON.stringify(value));
        } catch {
            return value;
        }
    }

    function toSafeLimit(value, fallback = DEFAULT_LIMIT) {
        const number = Number(value);

        if (!Number.isFinite(number)) {
            return fallback;
        }

        return Math.min(
            MAXIMUM_LIMIT,
            Math.max(1, Math.floor(number))
        );
    }

    function requireIdentifier(value, fieldName = "userId") {
        const identifier = toSafeString(value);

        if (
            !identifier ||
            identifier.length > 1500 ||
            identifier.includes("/") ||
            identifier === "." ||
            identifier === ".."
        ) {
            throw new TypeError(
                `${fieldName} is invalid.`
            );
        }

        return identifier;
    }

    function normalizeCursor(value, fieldName = "cursor") {
        const cursor = toSafeString(value);

        if (!cursor) {
            return "";
        }

        if (
            cursor.length > MAXIMUM_CURSOR_LENGTH ||
            cursor === "." ||
            cursor === ".." ||
            cursor.includes("/") ||
            /^__.*__$/.test(cursor)
        ) {
            throw new TypeError(
                `${fieldName} is invalid.`
            );
        }

        return cursor;
    }

    function normalizeProfileStatus(value) {
        const status = toSafeString(value).toLowerCase();

        if (!status) {
            return "";
        }

        if (!PROFILE_STATUSES.includes(status)) {
            throw new TypeError(
                "Profile status must be active, suspended or blocked."
            );
        }

        return status;
    }

    function normalizeContentCollection(value) {
        const collection = toSafeString(value).toLowerCase();

        if (!CONTENT_COLLECTION_VALUES.includes(collection)) {
            throw new TypeError(
                "Content collection must be sites, banners or news."
            );
        }

        return collection;
    }

    function normalizeContentId(
        value,
        fieldName = "contentId"
    ) {
        const identifier = toSafeString(value);

        if (
            !identifier ||
            identifier.length > 300 ||
            identifier.includes("/") ||
            identifier === "." ||
            identifier === ".."
        ) {
            throw new TypeError(
                `${fieldName} is invalid.`
            );
        }

        return identifier;
    }

    /* =====================================================
       CONTENT DATA VALIDATION
    ===================================================== */

    function normalizeContentValue(
        value,
        fieldName,
        depth = 0
    ) {
        if (depth > MAXIMUM_CONTENT_DEPTH) {
            throw new TypeError(
                `${fieldName} exceeds the maximum nesting depth.`
            );
        }

        if (
            value === null ||
            typeof value === "boolean"
        ) {
            return value;
        }

        if (typeof value === "string") {
            if (value.length > 20000) {
                throw new TypeError(
                    `${fieldName} contains a string that is too long.`
                );
            }

            return value;
        }

        if (typeof value === "number") {
            if (!Number.isFinite(value)) {
                throw new TypeError(
                    `${fieldName} must contain finite numbers.`
                );
            }

            return value;
        }

        if (Array.isArray(value)) {
            if (value.length > 500) {
                throw new TypeError(
                    `${fieldName} contains too many items.`
                );
            }

            return value.map((item, index) =>
                normalizeContentValue(
                    item,
                    `${fieldName}[${index}]`,
                    depth + 1
                )
            );
        }

        if (!isPlainObject(value)) {
            throw new TypeError(
                `${fieldName} must contain JSON-compatible data only.`
            );
        }

        const result = {};
        const entries = Object.entries(value);

        if (entries.length > 100) {
            throw new TypeError(
                `${fieldName} contains too many fields.`
            );
        }

        for (const [key, item] of entries) {
            if (
                !key ||
                key.length > 120 ||
                [
                    "__proto__",
                    "prototype",
                    "constructor"
                ].includes(key)
            ) {
                throw new TypeError(
                    `${fieldName} contains an invalid field name.`
                );
            }

            result[key] = normalizeContentValue(
                item,
                `${fieldName}.${key}`,
                depth + 1
            );
        }

        return result;
    }

    function normalizeContentData(value) {
        if (!isPlainObject(value)) {
            throw new TypeError(
                "Content data must be a plain object."
            );
        }

        const data = normalizeContentValue(
            value,
            "contentData"
        );

        if (
            !isPlainObject(data) ||
            Object.keys(data).length === 0
        ) {
            throw new TypeError(
                "Content data cannot be empty."
            );
        }

        for (const key of Object.keys(data)) {
            if (CONTENT_RESERVED_FIELDS.has(key)) {
                throw new TypeError(
                    `The "${key}" field is managed by the system and cannot be supplied.`
                );
            }
        }

        const serialized = JSON.stringify(data);

        if (serialized.length > MAXIMUM_CONTENT_LENGTH) {
            throw new TypeError(
                "Content data exceeds the 64 KB request limit."
            );
        }

        return data;
    }

    /* =====================================================
       CONTENT LIST OPTIONS

       Supports:
       - limit / pageSize
       - cursor / nextCursor / pageToken
       - search / searchTerm / keyword
       - orderBy / sortBy
       - direction / sortDirection
       - active filter

       Cursor-based pagination is forwarded to
       FunctionsClient without changing its response.
    ===================================================== */

    function normalizeContentListOptions(options = {}) {
        const source = isPlainObject(options)
            ? options
            : {};

        const requestedLimit =
            source.limit !== undefined
                ? source.limit
                : source.pageSize;

        const requestedOrder =
            source.orderBy ||
            source.sortBy ||
            "createdAt";

        const requestedDirection =
            source.direction ||
            source.sortDirection ||
            "desc";

        const payload = {
            limit: toSafeLimit(requestedLimit),
            orderBy: toSafeString(
                requestedOrder,
                "createdAt"
            ),
            direction: toSafeString(
                requestedDirection,
                "desc"
            ).toLowerCase()
        };

        if (
            !["asc", "desc"].includes(payload.direction)
        ) {
            throw new TypeError(
                "Content sort direction must be asc or desc."
            );
        }

        const requestedCursor =
            source.cursor ??
            source.nextCursor ??
            source.pageToken ??
            "";

        const cursor = normalizeCursor(
            requestedCursor,
            "content cursor"
        );

        if (cursor) {
            payload.cursor = cursor;
        }

        const requestedActive =
            source.active !== undefined
                ? source.active
                : source.isActive;

        if (requestedActive !== undefined) {
            if (typeof requestedActive !== "boolean") {
                throw new TypeError(
                    "Content active filter must be true or false."
                );
            }

            payload.active = requestedActive;
        }

        const requestedSearch =
            source.search ??
            source.searchTerm ??
            source.keyword ??
            "";

        const search = toSafeString(requestedSearch);

        if (search.length > 120) {
            throw new TypeError(
                "Content search query is too long."
            );
        }

        if (search) {
            payload.search = search;
        }

        if (
            !CONTENT_ORDER_FIELDS.includes(payload.orderBy)
        ) {
            throw new TypeError(
                "Unsupported content ordering field."
            );
        }

        return payload;
    }

    function normalizeFunctionName(functionName) {
        const name = toSafeString(functionName);

        if (!ALLOWED_FUNCTIONS.has(name)) {
            throw new TypeError(
                `Unsupported Admin operation: ${name || "unknown"}`
            );
        }

        return name;
    }

    function unwrapClientResult(response) {
        if (
            response &&
            typeof response === "object" &&
            hasOwn(response, "data") &&
            Object.keys(response).length === 1
        ) {
            return response.data;
        }

        return response;
    }

    /* =====================================================
       ERROR NORMALIZATION
    ===================================================== */

    function normalizeError(error, functionName = "") {
        const rawCode = toSafeString(error?.code);

        const code = rawCode.includes("/")
            ? rawCode.split("/").pop()
            : rawCode;

        const details = isPlainObject(error?.details)
            ? error.details
            : isPlainObject(error?.data)
                ? error.data
                : null;

        return Object.freeze({
            code: code || "unknown",

            message:
                toSafeString(
                    details?.message ||
                    error?.message
                ) ||
                "The Admin operation could not be completed.",

            details,

            field: toSafeString(
                error?.field ||
                details?.field
            ),

            functionName: toSafeString(functionName)
        });
    }

    /* =====================================================
       STATE EVENTS
    ===================================================== */

    function dispatch(eventName, detail = {}) {
        window.dispatchEvent(
            new CustomEvent(eventName, {
                detail: cloneValue(detail)
            })
        );
    }

    function getState() {
        return Object.freeze({
            initialized: state.initialized,

            loading: state.activeRequests > 0,

            activeRequests: state.activeRequests,

            lastFunctionName: state.lastFunctionName,

            lastRequestAt: state.lastRequestAt,

            lastSuccessAt: state.lastSuccessAt,

            lastError: cloneValue(state.lastError)
        });
    }

    function publishState() {
        dispatch(
            EVENTS.STATE_CHANGED,
            getState()
        );
    }

    function beginRequest(functionName) {
        state.activeRequests += 1;

        state.lastFunctionName = functionName;

        state.lastRequestAt = new Date().toISOString();

        state.lastError = null;

        dispatch(EVENTS.REQUEST_STARTED, {
            functionName,
            activeRequests: state.activeRequests
        });

        publishState();
    }

    function completeRequest(functionName) {
        state.lastSuccessAt = new Date().toISOString();

        state.lastError = null;

        dispatch(EVENTS.REQUEST_SUCCEEDED, {
            functionName,
            completedAt: state.lastSuccessAt
        });
    }

    function failRequest(functionName, error) {
        const normalizedError = normalizeError(
            error,
            functionName
        );

        state.lastError = normalizedError;

        dispatch(EVENTS.REQUEST_FAILED, {
            functionName,
            error: normalizedError
        });

        return new AdminAPIError({
            ...normalizedError,
            cause: error
        });
    }

    function endRequest() {
        state.activeRequests = Math.max(
            0,
            state.activeRequests - 1
        );

        publishState();
    }

    /* =====================================================
       FUNCTIONS CLIENT

       Uses the existing shared Firebase client.
       No new Firebase app is created here.
       No direct Firestore access is performed here.
    ===================================================== */

    function requireFunctionsClient() {
        const client = window.FunctionsClient || null;

        if (!client) {
            throw new AdminAPIError({
                code: "functions-client-not-loaded",

                message:
                    "Firebase Spark Client is not loaded."
            });
        }

        return client;
    }

    async function invokeThroughFunctionsClient(
        functionName,
        payload
    ) {
        const client = requireFunctionsClient();

        const methodName =
            CLIENT_METHOD_NAMES[functionName];

        if (
            methodName &&
            typeof client[methodName] === "function"
        ) {
            return unwrapClientResult(
                await client[methodName](payload)
            );
        }

        /*
         * Compatibility route for FunctionsClient.call().
         *
         * This is local client routing, not a deployed
         * Cloud Function invocation.
         */

        if (typeof client.call === "function") {
            return unwrapClientResult(
                await client.call(
                    functionName,
                    payload
                )
            );
        }

        throw new AdminAPIError({
            code: "client-method-unavailable",

            message:
                `FunctionsClient method is unavailable: ${functionName}`,

            functionName
        });
    }

    /* =====================================================
       GENERIC INVOCATION
    ===================================================== */

    async function invokeCallable(
        functionName,
        payload = {}
    ) {
        const name = normalizeFunctionName(
            functionName
        );

        const requestPayload = isPlainObject(payload)
            ? payload
            : {};

        if (!state.initialized) {
            init();
        }

        beginRequest(name);

        try {
            const result =
                await invokeThroughFunctionsClient(
                    name,
                    requestPayload
                );

            if (
                result &&
                typeof result === "object" &&
                result.success === false
            ) {
                const operationError = new Error(
                    toSafeString(
                        result.message ||
                        result.error?.message
                    ) ||
                    "The Admin operation was not successful."
                );

                operationError.code =
                    toSafeString(
                        result.code ||
                        result.error?.code
                    ) ||
                    "admin-operation-failed";

                operationError.details =
                    isPlainObject(result.details)
                        ? result.details
                        : isPlainObject(result.error)
                            ? result.error
                            : null;

                throw operationError;
            }

            completeRequest(name);

            return result;

        } catch (error) {
            if (
                error instanceof AdminAPIError &&
                error.functionName === name
            ) {
                state.lastError = normalizeError(
                    error,
                    name
                );

                dispatch(EVENTS.REQUEST_FAILED, {
                    functionName: name,
                    error: state.lastError
                });

                throw error;
            }

            throw failRequest(name, error);

        } finally {
            endRequest();
        }
    }

    /* =====================================================
       INITIALIZATION AND IDENTITY
    ===================================================== */

    function init() {
        const client = requireFunctionsClient();

        /*
         * Initialize the existing shared Firebase client
         * from the Admin side before any Admin request.
         *
         * No new Firebase app is created here.
         */

        if (typeof client.init === "function") {
            const initialized = client.init();

            if (initialized === false) {
                throw new AdminAPIError({
                    code: "firebase-client-init-failed",

                    message:
                        "The shared Firebase client could not be initialized."
                });
            }
        }

        if (
            typeof client.isReady === "function" &&
            !client.isReady()
        ) {
            throw new AdminAPIError({
                code: "firebase-client-not-ready",

                message:
                    "Firebase Authentication and Firestore are not ready."
            });
        }

        state.initialized = true;

        publishState();

        return getState();
    }

    function destroy() {
        state.initialized = false;

        state.activeRequests = 0;

        state.lastFunctionName = "";

        state.lastRequestAt = null;

        state.lastSuccessAt = null;

        state.lastError = null;

        publishState();

        return true;
    }

    function isSoleAdminEmail(email) {
        return normalizeEmail(email) === SOLE_ADMIN_EMAIL;
    }

    /* =====================================================
       ADMIN SESSION AND DASHBOARD
    ===================================================== */

    function getAdminSession() {
        return invokeCallable(
            FUNCTION_NAMES.GET_ADMIN_SESSION,
            {}
        );
    }

    function getAdminDashboardSummary() {
        return invokeCallable(
            FUNCTION_NAMES.GET_DASHBOARD_SUMMARY,
            {}
        );
    }

    /* =====================================================
       USERS — READ ONLY
    ===================================================== */

    function getAdminUsers(options = {}) {
        const source = isPlainObject(options)
            ? options
            : {};

        const payload = {
            limit: toSafeLimit(source.limit)
        };

        const status = normalizeProfileStatus(
            source.status
        );

        if (status) {
            payload.status = status;
        }

        const cursor = normalizeCursor(
            source.cursor
        );

        if (cursor) {
            payload.cursor = cursor;
        }

        return invokeCallable(
            FUNCTION_NAMES.GET_USERS,
            payload
        );
    }

    function getAdminUserDetails(
        userId,
        options = {}
    ) {
        const source = isPlainObject(options)
            ? options
            : {};

        const payload = {
            userId: requireIdentifier(
                userId,
                "userId"
            )
        };

        if (source.limit !== undefined) {
            payload.limit = toSafeLimit(
                source.limit
            );
        }

        return invokeCallable(
            FUNCTION_NAMES.GET_USER_DETAILS,
            payload
        );
    }

    /* =====================================================
       OFFER PAID — ONE-WAY ADMIN ACTION

       There is intentionally no "unpaid" operation.
    ===================================================== */

    function markOfferPaid(userId) {
        const source = isPlainObject(userId)
            ? userId
            : { userId };

        const targetUserId = requireIdentifier(
            source.userId || source.uid,
            "userId"
        );

        return invokeCallable(
            FUNCTION_NAMES.MARK_OFFER_PAID,
            {
                userId: targetUserId
            }
        );
    }

    /* =====================================================
       CONTENT — GENERIC CRUD

       Supported:
       - sites
       - banners
       - news

       FunctionsClient performs all Firestore operations.
    ===================================================== */

    function getAdminContent(
        collection,
        options = {}
    ) {
        let targetCollection = collection;

        let sourceOptions = options;

        if (isPlainObject(collection)) {
            targetCollection = collection.collection;

            sourceOptions = collection;
        }

        const payload = {
            collection: normalizeContentCollection(
                targetCollection
            ),

            ...normalizeContentListOptions(
                sourceOptions
            )
        };

        return invokeCallable(
            FUNCTION_NAMES.GET_ADMIN_CONTENT,
            payload
        );
    }

    function createAdminContent(
        collection,
        data,
        documentId = ""
    ) {
        let targetCollection = collection;

        let sourceData = data;

        let targetId = documentId;

        if (isPlainObject(collection)) {
            targetCollection = collection.collection;

            sourceData = collection.data;

            targetId = collection.id || "";
        }

        const payload = {
            collection: normalizeContentCollection(
                targetCollection
            ),

            data: normalizeContentData(
                sourceData
            )
        };

        if (toSafeString(targetId)) {
            payload.id = normalizeContentId(
                targetId
            );
        }

        return invokeCallable(
            FUNCTION_NAMES.CREATE_ADMIN_CONTENT,
            payload
        );
    }

    function updateAdminContent(
        collection,
        documentId,
        data
    ) {
        let targetCollection = collection;

        let targetId = documentId;

        let sourceData = data;

        if (isPlainObject(collection)) {
            targetCollection = collection.collection;

            targetId = collection.id;

            sourceData = collection.data;
        }

        const payload = {
            collection: normalizeContentCollection(
                targetCollection
            ),

            id: normalizeContentId(
                targetId
            ),

            data: normalizeContentData(
                sourceData
            )
        };

        return invokeCallable(
            FUNCTION_NAMES.UPDATE_ADMIN_CONTENT,
            payload
        );
    }

    function deleteAdminContent(
        collection,
        documentId
    ) {
        let targetCollection = collection;

        let targetId = documentId;

        if (isPlainObject(collection)) {
            targetCollection = collection.collection;

            targetId = collection.id;
        }

        return invokeCallable(
            FUNCTION_NAMES.DELETE_ADMIN_CONTENT,
            {
                collection: normalizeContentCollection(
                    targetCollection
                ),

                id: normalizeContentId(
                    targetId
                )
            }
        );
    }

    /* =====================================================
       CONTENT — SITES
    ===================================================== */

    function getAdminSites(options = {}) {
        return getAdminContent(
            CONTENT_COLLECTIONS.SITES,
            options
        );
    }

    function createAdminSite(data, id = "") {
        if (
            isPlainObject(data) &&
            hasOwn(data, "data")
        ) {
            return createAdminContent({
                collection: CONTENT_COLLECTIONS.SITES,
                data: data.data,
                id: data.id || ""
            });
        }

        return createAdminContent(
            CONTENT_COLLECTIONS.SITES,
            data,
            id
        );
    }

    function updateAdminSite(id, data) {
        if (isPlainObject(id)) {
            return updateAdminContent({
                collection: CONTENT_COLLECTIONS.SITES,
                id: id.id,
                data: id.data
            });
        }

        return updateAdminContent(
            CONTENT_COLLECTIONS.SITES,
            id,
            data
        );
    }

    function deleteAdminSite(id) {
        if (isPlainObject(id)) {
            return deleteAdminContent({
                collection: CONTENT_COLLECTIONS.SITES,
                id: id.id
            });
        }

        return deleteAdminContent(
            CONTENT_COLLECTIONS.SITES,
            id
        );
    }

    /* =====================================================
       CONTENT — BANNERS
    ===================================================== */

    function getAdminBanners(options = {}) {
        return getAdminContent(
            CONTENT_COLLECTIONS.BANNERS,
            options
        );
    }

    function createAdminBanner(data, id = "") {
        if (
            isPlainObject(data) &&
            hasOwn(data, "data")
        ) {
            return createAdminContent({
                collection: CONTENT_COLLECTIONS.BANNERS,
                data: data.data,
                id: data.id || ""
            });
        }

        return createAdminContent(
            CONTENT_COLLECTIONS.BANNERS,
            data,
            id
        );
    }

    function updateAdminBanner(id, data) {
        if (isPlainObject(id)) {
            return updateAdminContent({
                collection: CONTENT_COLLECTIONS.BANNERS,
                id: id.id,
                data: id.data
            });
        }

        return updateAdminContent(
            CONTENT_COLLECTIONS.BANNERS,
            id,
            data
        );
    }

    function deleteAdminBanner(id) {
        if (isPlainObject(id)) {
            return deleteAdminContent({
                collection: CONTENT_COLLECTIONS.BANNERS,
                id: id.id
            });
        }

        return deleteAdminContent(
            CONTENT_COLLECTIONS.BANNERS,
            id
        );
    }

    /* =====================================================
       CONTENT — NEWS

       Supports:
       - Get news
       - Create news
       - Update news
       - Delete news
       - Search
       - Cursor pagination
       - Sorting
       - Active filtering

       Existing AdminNews modules can use the
       getAdminNews / createAdminNews / updateAdminNews /
       deleteAdminNews method names.
    ===================================================== */

    function getAdminNews(options = {}) {
        return getAdminContent(
            CONTENT_COLLECTIONS.NEWS,
            options
        );
    }

    function createAdminNews(data, id = "") {
        if (
            isPlainObject(data) &&
            hasOwn(data, "data")
        ) {
            return createAdminContent({
                collection: CONTENT_COLLECTIONS.NEWS,
                data: data.data,
                id: data.id || ""
            });
        }

        return createAdminContent(
            CONTENT_COLLECTIONS.NEWS,
            data,
            id
        );
    }

    function updateAdminNews(id, data) {
        if (isPlainObject(id)) {
            return updateAdminContent({
                collection: CONTENT_COLLECTIONS.NEWS,
                id: id.id,
                data: id.data
            });
        }

        return updateAdminContent(
            CONTENT_COLLECTIONS.NEWS,
            id,
            data
        );
    }

    function deleteAdminNews(id) {
        if (isPlainObject(id)) {
            return deleteAdminContent({
                collection: CONTENT_COLLECTIONS.NEWS,
                id: id.id
            });
        }

        return deleteAdminContent(
            CONTENT_COLLECTIONS.NEWS,
            id
        );
    }

    /* =====================================================
       NEWS COMPATIBILITY ALIASES

       These aliases allow AdminNews modules to use
       either Admin-prefixed or shorter method names.
    ===================================================== */

    const listAdminNews = getAdminNews;

    const listNews = getAdminNews;

    const getNews = getAdminNews;

    const createNews = createAdminNews;

    const updateNews = updateAdminNews;

    const deleteNews = deleteAdminNews;

    /* =====================================================
       PUBLIC API
    ===================================================== */

    window.AdminAPI = Object.freeze({

        /* Initialization */

        init,

        destroy,

        getState,

        invoke: invokeCallable,

        /* Session and dashboard */

        getAdminSession,

        verifySession: getAdminSession,

        getAdminDashboardSummary,

        getDashboardSummary: getAdminDashboardSummary,

        /* Users */

        getAdminUsers,

        getUsers: getAdminUsers,

        getAdminUserDetails,

        getUserDetails: getAdminUserDetails,

        /* Offer */

        markOfferPaid,

        setOfferPaid: markOfferPaid,

        /* Generic content CRUD */

        getAdminContent,

        listAdminContent: getAdminContent,

        createAdminContent,

        updateAdminContent,

        deleteAdminContent,

        /* Sites */

        getAdminSites,

        createAdminSite,

        updateAdminSite,

        deleteAdminSite,

        /* Banners */

        getAdminBanners,

        createAdminBanner,

        updateAdminBanner,

        deleteAdminBanner,

        /* News */

        getAdminNews,

        listAdminNews,

        listNews,

        getNews,

        createAdminNews,

        createNews,

        updateAdminNews,

        updateNews,

        deleteAdminNews,

        deleteNews,

        /* Identity, constants and errors */

        isSoleAdminEmail,

        AdminAPIError,

        SOLE_ADMIN_EMAIL,

        REGION,

        EVENTS,

        FUNCTION_NAMES,

        PROFILE_STATUSES,

        CONTENT_COLLECTIONS,

        CONTENT_COLLECTION_VALUES

    });

})(window);
