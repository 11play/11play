
"use strict";

/* =========================================================
   11PLAY — FIREBASE SPARK CLIENT
   File: js/account/firebase/functions.client.js

   Architecture:
   - Firebase Authentication
   - Cloud Firestore directly
   - Firebase Spark compatible
   - No Cloud Functions
   - No Firebase Storage

   Supported:
   - Profile management
   - Google account verification
   - Mobile number management
   - Admin session
   - Dashboard summary
   - Users management
   - Offer Paid management
   - Sites CRUD
   - Banners CRUD
   - News CRUD
   - Search, sorting and pagination

   Security:
   - Admin: casinobuzzbd@gmail.com
   - Firestore Security Rules are authoritative
   - Offer status is isolated from user profiles
========================================================= */

(() => {
    "use strict";

    /* =====================================================
       01. CONFIGURATION
    ===================================================== */

    const COMPATIBILITY_REGION = "asia-south1";

    const ADMIN_EMAIL = "casinobuzzbd@gmail.com";

    const GOOGLE_PROVIDER_ID = "google.com";

    const SCHEMA_VERSION = 4;

    const DEFAULT_LIMIT = 50;

    const MAXIMUM_LIMIT = 100;

    const MAXIMUM_CURSOR_LENGTH = 512;

    const MAXIMUM_CONTENT_BYTES = 65536;

    const MAXIMUM_CONTENT_DEPTH = 8;

    const COLLECTIONS = Object.freeze({
        USERS: "profileUsers",
        EMAILS: "profileEmails",
        OFFER_STATUS: "profileOfferStatus",
        SITES: "sites",
        BANNERS: "banners",
        NEWS: "news"
    });

    const ADMIN_CONTENT_COLLECTIONS = Object.freeze([
        COLLECTIONS.SITES,
        COLLECTIONS.BANNERS,
        COLLECTIONS.NEWS
    ]);

    const ADMIN_CONTENT_ORDER_FIELDS = Object.freeze([
        "createdAt",
        "updatedAt",
        "order",
        "name",
        "title",
        "siteName"
    ]);

    const ADMIN_CONTENT_RESERVED_FIELDS = new Set([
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

    const PROFILE_STATUS = Object.freeze({
        ACTIVE: "active",
        SUSPENDED: "suspended",
        BLOCKED: "blocked"
    });

    const FUNCTION_NAMES = Object.freeze({
        ENSURE_PROFILE: "ensureProfile",
        GET_MY_PROFILE: "getMyProfile",
        SAVE_MOBILE_NUMBER: "saveMobileNumber",

        GET_ADMIN_SESSION: "getAdminSession",
        GET_ADMIN_DASHBOARD_SUMMARY: "getAdminDashboardSummary",
        GET_ADMIN_USERS: "getAdminUsers",
        GET_ADMIN_USER_DETAILS: "getAdminUserDetails",

        MARK_OFFER_PAID: "markOfferPaid",

        GET_ADMIN_CONTENT: "getAdminContent",
        CREATE_ADMIN_CONTENT: "createAdminContent",
        UPDATE_ADMIN_CONTENT: "updateAdminContent",
        DELETE_ADMIN_CONTENT: "deleteAdminContent"
    });

    /* =====================================================
       02. INTERNAL STATE
    ===================================================== */

    let firestoreInstance = null;

    let authInstance = null;

    let initialized = false;

    /* =====================================================
       03. CLIENT ERROR
    ===================================================== */

    class FunctionsClientError extends Error {
        constructor({
            code = "unknown",
            message = "The requested operation could not be completed.",
            details = null,
            functionName = ""
        } = {}) {
            super(message);

            this.name = "FunctionsClientError";

            this.code = String(code || "unknown");

            this.details = details;

            this.functionName = String(functionName || "");

            this.field = details && typeof details === "object"
                ? String(details.field || "")
                : "";

            Error.captureStackTrace?.(
                this,
                FunctionsClientError
            );
        }
    }

    /* =====================================================
       04. GENERAL HELPERS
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
            String(value)
                .normalize("NFKC")
                .trim() || fallback
        );
    }

    function normalizeEmail(value) {
        return toSafeString(value).toLowerCase();
    }

    function toSafeNumber(value, fallback = 0) {
        const number = Number(value);

        return Number.isFinite(number)
            ? number
            : fallback;
    }

    function toPositiveInteger(
        value,
        fallback = DEFAULT_LIMIT,
        maximum = MAXIMUM_LIMIT
    ) {
        const number = Math.floor(
            toSafeNumber(value, fallback)
        );

        return Math.min(
            maximum,
            Math.max(1, number || fallback)
        );
    }

    function normalizePayload(payload) {
        if (payload === null || payload === undefined) {
            return {};
        }

        if (!isPlainObject(payload)) {
            throw clientError(
                "invalid-argument",
                "Operation data must be a plain object."
            );
        }

        return { ...payload };
    }

    function clientError(
        code,
        message,
        field = "",
        details = null
    ) {
        return new FunctionsClientError({
            code,
            message,
            details: details || (
                field ? { field } : null
            )
        });
    }

    function dispatchClientEvent(eventName, detail = {}) {
        window.dispatchEvent(
            new CustomEvent(eventName, {
                detail
            })
        );
    }

    function normalizeError(error, functionName = "") {
        if (error instanceof FunctionsClientError) {
            if (!error.functionName) {
                error.functionName = functionName;
            }

            return error;
        }

        const rawCode = toSafeString(error?.code);

        const code = rawCode
            .replace(/^functions\//, "")
            .replace(/^firestore\//, "") || "unknown";

        const messages = {
            "permission-denied":
                "You do not have permission to complete this operation.",

            "unauthenticated":
                "Google sign-in is required.",

            "invalid-argument":
                "The submitted information is not valid.",

            "failed-precondition":
                "This operation is not available yet.",

            "already-exists":
                "This information has already been saved.",

            "not-found":
                "The requested information was not found.",

            "unavailable":
                "The service is temporarily unavailable. Please try again.",

            "deadline-exceeded":
                "The request took too long. Please try again.",

            "aborted":
                "The operation was interrupted. Please try again."
        };

        return new FunctionsClientError({
            code,

            message:
                toSafeString(error?.message) ||
                messages[code] ||
                "The requested operation could not be completed.",

            details: error?.details || null,

            functionName
        });
    }

    function sanitizeId(value, field = "id") {
        const id = toSafeString(value);

        if (
            !id ||
            id.length > 512 ||
            id.includes("/") ||
            id === "." ||
            id === ".."
        ) {
            throw clientError(
                "invalid-argument",
                `A valid ${field} is required.`,
                field
            );
        }

        return id;
    }

    function sanitizeEmail(value) {
        const email = normalizeEmail(value);

        if (
            !email ||
            email.length > 320 ||
            !email.includes("@") ||
            email.startsWith("@") ||
            email.endsWith("@") ||
            email.includes("/")
        ) {
            throw clientError(
                "invalid-argument",
                "A valid Google email is required.",
                "email"
            );
        }

        return email;
    }

    /* =====================================================
       05. FIREBASE RESOLUTION
    ===================================================== */

    function assertFirebaseAvailable() {
        if (!window.firebase) {
            throw clientError(
                "firebase-not-loaded",
                "Firebase SDK is not loaded. Load Firebase compat SDK before this file."
            );
        }
    }

    function resolveFirestore() {
        if (firestoreInstance) {
            return firestoreInstance;
        }

        assertFirebaseAvailable();

        const config = window.FirebaseConfig || {};

        const candidates = [
            config.firestore,
            config.db,
            window.firebaseDB,
            window.db
        ];

        for (const candidate of candidates) {
            if (
                candidate &&
                typeof candidate.collection === "function"
            ) {
                firestoreInstance = candidate;
                return firestoreInstance;
            }

            if (typeof candidate === "function") {
                try {
                    const instance = candidate();

                    if (
                        instance &&
                        typeof instance.collection === "function"
                    ) {
                        firestoreInstance = instance;
                        return firestoreInstance;
                    }
                } catch {
                    // Try the next Firebase reference.
                }
            }
        }

        if (
            typeof window.firebase.firestore === "function"
        ) {
            firestoreInstance = window.firebase.firestore();

            if (
                firestoreInstance &&
                typeof firestoreInstance.collection === "function"
            ) {
                return firestoreInstance;
            }
        }

        throw clientError(
            "firestore-not-ready",
            "Firebase Firestore is not available. Check firebase.config.js and Firebase compat SDK."
        );
    }

    function resolveAuth() {
        if (authInstance) {
            return authInstance;
        }

        assertFirebaseAvailable();

        const config = window.FirebaseConfig || {};

        const candidates = [
            config.auth,
            window.firebaseAuth,
            window.auth
        ];

        for (const candidate of candidates) {
            if (
                candidate &&
                typeof candidate.onAuthStateChanged === "function"
            ) {
                authInstance = candidate;
                return authInstance;
            }

            if (typeof candidate === "function") {
                try {
                    const instance = candidate();

                    if (
                        instance &&
                        typeof instance.onAuthStateChanged === "function"
                    ) {
                        authInstance = instance;
                        return authInstance;
                    }
                } catch {
                    // Try the next Firebase reference.
                }
            }
        }

        if (
            typeof window.firebase.auth === "function"
        ) {
            authInstance = window.firebase.auth();

            if (
                authInstance &&
                typeof authInstance.onAuthStateChanged === "function"
            ) {
                return authInstance;
            }
        }

        throw clientError(
            "auth-not-ready",
            "Firebase Authentication is not available."
        );
    }

    function getFieldValue() {
        assertFirebaseAvailable();

        const value =
            window.firebase?.firestore?.FieldValue;

        if (!value) {
            throw clientError(
                "firestore-not-ready",
                "Firebase Firestore FieldValue is not available."
            );
        }

        return value;
    }

    function serverTimestamp() {
        return getFieldValue().serverTimestamp();
    }

    /* =====================================================
       06. DATE AND SERIALIZATION HELPERS
    ===================================================== */

    function resolveDate(value) {
        if (!value) {
            return null;
        }

        if (typeof value.toDate === "function") {
            try {
                return value.toDate();
            } catch {
                return null;
            }
        }

        if (typeof value.toMillis === "function") {
            try {
                return new Date(value.toMillis());
            } catch {
                return null;
            }
        }

        if (value instanceof Date) {
            return Number.isNaN(value.getTime())
                ? null
                : value;
        }

        if (Number.isFinite(value?.seconds)) {
            const date = new Date(value.seconds * 1000);

            return Number.isNaN(date.getTime())
                ? null
                : date;
        }

        if (
            typeof value === "string" &&
            !value.trim()
        ) {
            return null;
        }

        const date = new Date(value);

        return Number.isNaN(date.getTime())
            ? null
            : date;
    }

    function isServerTimestampSentinel(value) {
        if (
            !value ||
            typeof value !== "object"
        ) {
            return false;
        }

        return toSafeString(value?._methodName)
            .toLowerCase()
            .includes("servertimestamp");
    }

    function serializeValue(value) {
        if (
            value === null ||
            value === undefined
        ) {
            return value;
        }

        if (isServerTimestampSentinel(value)) {
            return new Date().toISOString();
        }

        if (typeof value.toDate === "function") {
            try {
                return value.toDate().toISOString();
            } catch {
                return null;
            }
        }

        if (typeof value.toMillis === "function") {
            try {
                return new Date(value.toMillis()).toISOString();
            } catch {
                return null;
            }
        }

        if (value instanceof Date) {
            return Number.isNaN(value.getTime())
                ? null
                : value.toISOString();
        }

        if (Array.isArray(value)) {
            return value.map(serializeValue);
        }

        if (isPlainObject(value)) {
            const output = {};

            Object.entries(value).forEach(
                ([key, nestedValue]) => {
                    output[key] = serializeValue(nestedValue);
                }
            );

            return output;
        }

        return value;
    }

    /* =====================================================
       07. SORTING HELPERS
    ===================================================== */

    function sortableValue(value) {
        if (
            value === null ||
            value === undefined ||
            value === ""
        ) {
            return null;
        }

        if (typeof value === "number") {
            return {
                type: "number",
                value
            };
        }

        if (value instanceof Date) {
            return {
                type: "number",
                value: value.getTime()
            };
        }

        if (
            value &&
            typeof value.toMillis === "function"
        ) {
            return {
                type: "number",
                value: value.toMillis()
            };
        }

        if (
            value &&
            typeof value.toDate === "function"
        ) {
            return {
                type: "number",
                value: value.toDate().getTime()
            };
        }

        if (typeof value === "string") {
            const trimmed = value.trim();

            if (
                /^\d{4}-\d{2}-\d{2}/.test(trimmed)
            ) {
                const dateValue = Date.parse(trimmed);

                if (Number.isFinite(dateValue)) {
                    return {
                        type: "number",
                        value: dateValue
                    };
                }
            }

            return {
                type: "string",
                value: trimmed.toLowerCase()
            };
        }

        return {
            type: "string",
            value: String(value).toLowerCase()
        };
    }

    function compareSortValues(left, right) {
        const a = sortableValue(left);
        const b = sortableValue(right);

        if (a === null && b === null) {
            return 0;
        }

        if (a === null) {
            return 1;
        }

        if (b === null) {
            return -1;
        }

        if (
            a.type === "number" &&
            b.type === "number"
        ) {
            return a.value - b.value;
        }

        return String(a.value).localeCompare(
            String(b.value),
            undefined,
            {
                numeric: true,
                sensitivity: "base"
            }
        );
    }

    function sortDocumentSnapshots(
        documents,
        fields,
        direction = "desc"
    ) {
        const sortFields = Array.isArray(fields)
            ? fields
            : [fields];

        return documents.slice().sort(
            (left, right) => {
                const leftData = left.data() || {};
                const rightData = right.data() || {};

                let leftValue = null;
                let rightValue = null;

                for (const field of sortFields) {
                    if (
                        leftData[field] !== undefined &&
                        leftData[field] !== null
                    ) {
                        leftValue = leftData[field];
                        break;
                    }
                }

                for (const field of sortFields) {
                    if (
                        rightData[field] !== undefined &&
                        rightData[field] !== null
                    ) {
                        rightValue = rightData[field];
                        break;
                    }
                }

                const a = sortableValue(leftValue);
                const b = sortableValue(rightValue);

                // Always put missing sort values last.
                if (a === null && b !== null) return 1;
                if (a !== null && b === null) return -1;

                let comparison = compareSortValues(
                    leftValue,
                    rightValue
                );

                if (direction === "desc") {
                    comparison *= -1;
                }

                if (comparison !== 0) {
                    return comparison;
                }

                // Stable document ID tie-breaker.
                return left.id.localeCompare(right.id);
            }
        );
    }

    /* =====================================================
       08. ADMIN CONTENT VALIDATION
    ===================================================== */

    function normalizeAdminContentCollection(value) {
        const collectionName = toSafeString(value).toLowerCase();

        if (
            !ADMIN_CONTENT_COLLECTIONS.includes(collectionName)
        ) {
            throw clientError(
                "invalid-argument",
                "Content collection must be sites, banners or news.",
                "collection"
            );
        }

        return collectionName;
    }

    function normalizeAdminContentValue(
        value,
        fieldName,
        depth = 0
    ) {
        if (depth > MAXIMUM_CONTENT_DEPTH) {
            throw clientError(
                "invalid-argument",
                `${fieldName} exceeds the maximum nesting depth.`,
                fieldName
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
                throw clientError(
                    "invalid-argument",
                    `${fieldName} contains a string that is too long.`,
                    fieldName
                );
            }

            return value;
        }

        if (typeof value === "number") {
            if (!Number.isFinite(value)) {
                throw clientError(
                    "invalid-argument",
                    `${fieldName} must contain finite numbers.`,
                    fieldName
                );
            }

            return value;
        }

        if (Array.isArray(value)) {
            if (value.length > 500) {
                throw clientError(
                    "invalid-argument",
                    `${fieldName} contains too many items.`,
                    fieldName
                );
            }

            return value.map(
                (item, index) =>
                    normalizeAdminContentValue(
                        item,
                        `${fieldName}[${index}]`,
                        depth + 1
                    )
            );
        }

        if (!isPlainObject(value)) {
            throw clientError(
                "invalid-argument",
                `${fieldName} must contain JSON-compatible values only.`,
                fieldName
            );
        }

        const entries = Object.entries(value);

        if (entries.length > 100) {
            throw clientError(
                "invalid-argument",
                `${fieldName} contains too many fields.`,
                fieldName
            );
        }

        const output = {};

        for (const [key, nestedValue] of entries) {
            if (
                !key ||
                key.length > 120 ||
                [
                    "__proto__",
                    "prototype",
                    "constructor"
                ].includes(key)
            ) {
                throw clientError(
                    "invalid-argument",
                    `${fieldName} contains an invalid field name.`,
                    fieldName
                );
            }

            output[key] = normalizeAdminContentValue(
                nestedValue,
                `${fieldName}.${key}`,
                depth + 1
            );
        }

        return output;
    }

    function normalizeAdminContentData(value) {
        if (!isPlainObject(value)) {
            throw clientError(
                "invalid-argument",
                "Content data must be a plain object.",
                "data"
            );
        }

        const output = normalizeAdminContentValue(
            value,
            "data"
        );

        if (
            !isPlainObject(output) ||
            Object.keys(output).length === 0
        ) {
            throw clientError(
                "invalid-argument",
                "Content data cannot be empty.",
                "data"
            );
        }

        for (const key of Object.keys(output)) {
            if (ADMIN_CONTENT_RESERVED_FIELDS.has(key)) {
                throw clientError(
                    "invalid-argument",
                    `The "${key}" field is managed by the system.`,
                    key
                );
            }
        }

        let serialized;

        try {
            serialized = JSON.stringify(output);
        } catch {
            throw clientError(
                "invalid-argument",
                "Content data must be JSON-compatible.",
                "data"
            );
        }

        if (serialized.length > MAXIMUM_CONTENT_BYTES) {
            throw clientError(
                "invalid-argument",
                "Content data exceeds the 64 KB limit.",
                "data"
            );
        }

        return output;
    }

    function normalizeAdminSearchText(value) {
        return toSafeString(value)
            .normalize("NFKC")
            .toLowerCase()
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/\s+/g, " ")
            .trim();
    }

    function contentMatchesSearch(data, search) {
        const normalizedSearch =
            normalizeAdminSearchText(search);

        if (!normalizedSearch) {
            return true;
        }

        const values = [];

        function collect(value) {
            if (
                value === null ||
                value === undefined
            ) {
                return;
            }

            if (
                typeof value === "string" ||
                typeof value === "number" ||
                typeof value === "boolean"
            ) {
                values.push(String(value));
                return;
            }

            if (Array.isArray(value)) {
                value.forEach(collect);
                return;
            }

            if (isPlainObject(value)) {
                Object.values(value).forEach(collect);
            }
        }

        collect(data);

        const searchableText =
            normalizeAdminSearchText(values.join(" "));

        if (searchableText.includes(normalizedSearch)) {
            return true;
        }

        const terms = normalizedSearch
            .split(/[\s,;|]+/)
            .filter(Boolean);

        return terms.length > 0 &&
            terms.every(
                term => searchableText.includes(term)
            );
    }

    function normalizeAdminContentOptions(payload = {}) {
        const source = isPlainObject(payload)
            ? payload
            : {};

        const limit = toPositiveInteger(
            source.limit ?? source.pageSize,
            DEFAULT_LIMIT,
            MAXIMUM_LIMIT
        );

        const direction = toSafeString(
            source.direction ?? source.sortDirection
        ).toLowerCase() || "desc";

        if (!["asc", "desc"].includes(direction)) {
            throw clientError(
                "invalid-argument",
                "Content sort direction must be asc or desc.",
                "direction"
            );
        }

        const orderBy = toSafeString(
            source.orderBy ?? source.sortBy
        ) || "createdAt";

        if (
            !ADMIN_CONTENT_ORDER_FIELDS.includes(orderBy)
        ) {
            throw clientError(
                "invalid-argument",
                "Unsupported content ordering field.",
                "orderBy"
            );
        }

        const search = toSafeString(
            source.search ??
            source.searchTerm ??
            source.keyword
        );

        if (search.length > 120) {
            throw clientError(
                "invalid-argument",
                "Content search query is too long.",
                "search"
            );
        }

        const active =
            source.active !== undefined
                ? source.active
                : source.isActive;

        if (
            active !== undefined &&
            typeof active !== "boolean"
        ) {
            throw clientError(
                "invalid-argument",
                "Content active filter must be true or false.",
                "active"
            );
        }

        const cursor = toSafeString(
            source.cursor ??
            source.nextCursor ??
            source.pageToken
        );

        if (
            cursor.length > MAXIMUM_CURSOR_LENGTH ||
            cursor.includes("/")
        ) {
            throw clientError(
                "invalid-argument",
                "Content cursor is invalid.",
                "cursor"
            );
        }

        return {
            limit,
            direction,
            orderBy,
            search,
            active,
            cursor
        };
    }

    function projectAdminContent(snapshot) {
        const data = snapshot.data() || {};

        return serializeValue({
            ...data,
            id: snapshot.id
        });
    }

    function matchesContentFilters(data, options) {
        if (options.active !== undefined) {
            const activeValue =
                data.active !== undefined
                    ? data.active
                    : data.isActive;

            if (activeValue !== options.active) {
                return false;
            }
        }

        if (
            options.search &&
            !contentMatchesSearch(data, options.search)
        ) {
            return false;
        }

        return true;
    }

    /* =====================================================
       09. AUTHENTICATION HELPERS
    ===================================================== */

    function getProviderIds(user) {
        if (
            !user ||
            !Array.isArray(user.providerData)
        ) {
            return [];
        }

        return Array.from(
            new Set(
                user.providerData
                    .map(provider =>
                        toSafeString(provider?.providerId)
                    )
                    .filter(Boolean)
            )
        );
    }

    async function waitForAuthentication() {
        if (
            window.AuthService &&
            typeof window.AuthService.whenReady === "function"
        ) {
            try {
                await window.AuthService.whenReady();
            } catch (error) {
                console.warn(
                    "[FunctionsClient] Auth initialization warning.",
                    error
                );
            }
        }

        const auth = resolveAuth();

        if (typeof auth.authStateReady === "function") {
            await auth.authStateReady();
        }

        const user = auth.currentUser || null;

        if (!user?.uid) {
            throw clientError(
                "unauthenticated",
                "Google sign-in is required."
            );
        }

        const email = sanitizeEmail(user.email);

        const providerIds = getProviderIds(user);

        if (!providerIds.includes(GOOGLE_PROVIDER_ID)) {
            throw clientError(
                "permission-denied",
                "A Google-connected account is required."
            );
        }

        if (user.emailVerified !== true) {
            throw clientError(
                "permission-denied",
                "A verified Google email is required."
            );
        }

        /*
         * If token information is available, verify that the
         * current authentication session used Google.
         */

        if (typeof user.getIdTokenResult === "function") {
            try {
                const tokenResult =
                    await user.getIdTokenResult(false);

                const signInProvider =
                    toSafeString(
                        tokenResult?.signInProvider ||
                        tokenResult?.claims?.firebase?.sign_in_provider
                    );

                if (
                    signInProvider &&
                    signInProvider !== GOOGLE_PROVIDER_ID
                ) {
                    throw clientError(
                        "permission-denied",
                        "Sign in directly with Google to continue."
                    );
                }
            } catch (error) {
                if (error instanceof FunctionsClientError) {
                    throw error;
                }

                console.warn(
                    "[FunctionsClient] Sign-in provider verification warning.",
                    error
                );
            }
        }

        return user;
    }

    async function requireAdmin() {
        const user = await waitForAuthentication();

        if (
            normalizeEmail(user.email) !== ADMIN_EMAIL
        ) {
            throw clientError(
                "permission-denied",
                "Admin access is required."
            );
        }

        return user;
    }

    /* =====================================================
       10. PROFILE HELPERS
    ===================================================== */

    function getUsernameFromEmail(email) {
        const normalizedEmail = normalizeEmail(email);

        const separatorIndex =
            normalizedEmail.indexOf("@");

        if (separatorIndex <= 0) {
            return "user";
        }

        return normalizedEmail.slice(
            0,
            separatorIndex
        );
    }

    function normalizeMobileNumber(value) {
        let mobileNumber = toSafeString(value)
            .replace(/[\s\-()]/g, "");

        if (/^1[3-9]\d{8}$/.test(mobileNumber)) {
            mobileNumber = `+880${mobileNumber}`;
        } else if (/^01[3-9]\d{8}$/.test(mobileNumber)) {
            mobileNumber = `+88${mobileNumber}`;
        } else if (/^8801[3-9]\d{8}$/.test(mobileNumber)) {
            mobileNumber = `+${mobileNumber}`;
        }

        if (!/^\+8801[3-9]\d{8}$/.test(mobileNumber)) {
            throw clientError(
                "invalid-argument",
                "Enter a valid Bangladesh mobile number.",
                "mobileNumber"
            );
        }

        return mobileNumber;
    }

    function isValidMobileNumber(value) {
        return /^\+8801[3-9]\d{8}$/.test(
            toSafeString(value)
        );
    }

    function isActiveProfile(profile) {
        const status =
            toSafeString(profile?.status) ||
            PROFILE_STATUS.ACTIVE;

        return status === PROFILE_STATUS.ACTIVE;
    }

    function createProviderIds(user) {
        const providerIds = getProviderIds(user);

        return providerIds.length
            ? providerIds
            : [GOOGLE_PROVIDER_ID];
    }

    function getRegistrationDateFromAuth(user) {
        return resolveDate(
            user?.metadata?.creationTime ||
            user?.metadata?.createdAt ||
            null
        );
    }

    function getLastLoginFromAuth(user) {
        return resolveDate(
            user?.metadata?.lastSignInTime ||
            user?.metadata?.lastLoginAt ||
            null
        );
    }

    /* =====================================================
       11. PROFILE PROJECTION

       Offer Paid information is deliberately excluded.
    ===================================================== */

    function projectProfile(data, id = "") {
        const source = data || {};

        const uid = toSafeString(
            source.uid || id
        );

        const email = normalizeEmail(source.email);

        const displayName = toSafeString(
            source.displayName || source.name
        );

        const photoURL = toSafeString(
            source.photoURL || source.photo
        );

        const mobileNumber = isValidMobileNumber(
            source.mobileNumber
        )
            ? toSafeString(source.mobileNumber)
            : "";

        const googleConnected =
            source.isGoogleConnected === true ||
            source.googleConnected === true ||
            (
                Array.isArray(source.providerIds) &&
                source.providerIds.includes(GOOGLE_PROVIDER_ID)
            );

        return serializeValue({
            id: id || uid,

            uid,

            name: displayName,

            displayName,

            username: getUsernameFromEmail(email),

            email,

            photo: photoURL,

            photoURL,

            emailVerified: source.emailVerified === true,

            providerIds: Array.isArray(source.providerIds)
                ? Array.from(
                    new Set(
                        source.providerIds
                            .map(toSafeString)
                            .filter(Boolean)
                    )
                )
                : [],

            isGoogleConnected: googleConnected,

            googleConnected,

            isGoogleSignIn: source.isGoogleSignIn === true,

            isAuthenticated: Boolean(uid),

            authenticated: Boolean(uid),

            accountType: toSafeString(
                source.accountType
            ) || "google",

            mobileNumber,

            mobileAdded:
                source.mobileAdded === true ||
                Boolean(mobileNumber),

            mobileLocked:
                source.mobileLocked === true ||
                source.isMobileLocked === true ||
                Boolean(mobileNumber),

            isMobileLocked:
                source.isMobileLocked === true ||
                source.mobileLocked === true ||
                Boolean(mobileNumber),

            registrationDate:
                source.registrationDate ||
                source.createdAt ||
                null,

            createdAt:
                source.createdAt ||
                source.registrationDate ||
                null,

            lastLogin:
                source.lastLogin ||
                source.lastLoginAt ||
                null,

            lastLoginAt:
                source.lastLoginAt ||
                source.lastLogin ||
                null,

            status:
                toSafeString(source.status) ||
                PROFILE_STATUS.ACTIVE,

            schemaVersion: SCHEMA_VERSION
        });
    }

    /* =====================================================
       12. OFFER STATUS PROJECTION
    ===================================================== */

    function projectOfferStatus(data, uid = "") {
        const source = data || {};

        return serializeValue({
            uid: toSafeString(source.uid || uid),

            offerPaid: source.offerPaid === true,

            offerPaidAt: source.offerPaidAt || null,

            offerPaidByUid: toSafeString(
                source.offerPaidByUid
            ),

            offerPaidByEmail: normalizeEmail(
                source.offerPaidByEmail
            )
        });
    }

    /* =====================================================
       13. ADMIN USER PROJECTION
    ===================================================== */

    function projectAdminUser(
        profileData,
        id = "",
        offerStatusData = null
    ) {
        const profile = projectProfile(
            profileData,
            id
        );

        const offerStatus = projectOfferStatus(
            offerStatusData,
            profile.uid
        );

        return {
            uid: profile.uid,

            name: profile.name,

            displayName: profile.displayName,

            username: profile.username,

            email: profile.email,

            photo: profile.photo,

            photoURL: profile.photoURL,

            emailVerified: profile.emailVerified,

            mobileNumber: profile.mobileNumber,

            mobileAdded: profile.mobileAdded,

            registrationDate: profile.registrationDate,

            createdAt: profile.createdAt,

            lastLogin: profile.lastLogin,

            lastLoginAt: profile.lastLoginAt,

            accountType: profile.accountType,

            status: profile.status,

            offerPaid: offerStatus.offerPaid,

            offerPaidAt: offerStatus.offerPaidAt,

            offerPaidByUid: offerStatus.offerPaidByUid,

            offerPaidByEmail: offerStatus.offerPaidByEmail
        };
    }

    /* =====================================================
       14. FIRESTORE REFERENCES
    ===================================================== */

    function getUserReference(uid) {
        return resolveFirestore()
            .collection(COLLECTIONS.USERS)
            .doc(sanitizeId(uid, "userId"));
    }

    function getEmailReference(email) {
        return resolveFirestore()
            .collection(COLLECTIONS.EMAILS)
            .doc(sanitizeEmail(email));
    }

    function getOfferStatusReference(uid) {
        return resolveFirestore()
            .collection(COLLECTIONS.OFFER_STATUS)
            .doc(sanitizeId(uid, "userId"));
    }

    /* =====================================================
       15. PROFILE CREATION DATA
    ===================================================== */

    function createProfileData(user, timestamp) {
        const email = sanitizeEmail(user.email);

        const username = getUsernameFromEmail(email);

        const displayName =
            toSafeString(user.displayName) ||
            username;

        const photoURL = toSafeString(user.photoURL);

        const registrationDate =
            getRegistrationDateFromAuth(user);

        const lastLogin =
            getLastLoginFromAuth(user);

        return {
            uid: user.uid,

            name: displayName,

            displayName,

            username,

            email,

            photo: photoURL,

            photoURL,

            emailVerified: user.emailVerified === true,

            providerIds: createProviderIds(user),

            googleConnected: true,

            isGoogleConnected: true,

            isGoogleSignIn: true,

            accountType: "google",

            mobileNumber: "",

            mobileAdded: false,

            mobileLocked: false,

            isMobileLocked: false,

            registrationDate:
                registrationDate || timestamp,

            createdAt: timestamp,

            lastLogin:
                lastLogin || timestamp,

            lastLoginAt:
                lastLogin || timestamp,

            updatedAt: timestamp,

            status: PROFILE_STATUS.ACTIVE,

            schemaVersion: SCHEMA_VERSION
        };
    }

    /* =====================================================
       16. PROFILE REFRESH DATA
    ===================================================== */

    function createProfileRefreshPatch(
        user,
        existingProfile,
        timestamp
    ) {
        const email = sanitizeEmail(user.email);

        const username = getUsernameFromEmail(email);

        const displayName =
            toSafeString(user.displayName) ||
            username;

        const photoURL = toSafeString(user.photoURL);

        const lastLogin = getLastLoginFromAuth(user);

        return {
            name: displayName,

            displayName,

            username,

            email,

            photo: photoURL,

            photoURL,

            emailVerified: user.emailVerified === true,

            providerIds: createProviderIds(user),

            googleConnected: true,

            isGoogleConnected: true,

            isGoogleSignIn: true,

            accountType: "google",

            lastLogin:
                lastLogin || timestamp,

            lastLoginAt:
                lastLogin || timestamp,

            updatedAt: timestamp,

            status:
                toSafeString(existingProfile?.status) ||
                PROFILE_STATUS.ACTIVE,

            schemaVersion: SCHEMA_VERSION
        };
    }

    /* =====================================================
       17. EMAIL RESERVATION
    ===================================================== */

    function createEmailReservationData(user, timestamp) {
        const email = sanitizeEmail(user.email);

        return {
            email,

            uid: user.uid,

            userId: user.uid,

            provider: GOOGLE_PROVIDER_ID,

            createdAt: timestamp,

            schemaVersion: SCHEMA_VERSION
        };
    }

    /* =====================================================
       18. ENSURE PROFILE
    ===================================================== */

    async function ensureProfile() {
        const user = await waitForAuthentication();

        const email = sanitizeEmail(user.email);

        const db = resolveFirestore();

        const profileRef = getUserReference(user.uid);

        const emailRef = getEmailReference(email);

        try {
            const result = await db.runTransaction(
                async transaction => {
                    // All reads before writes.

                    const profileSnapshot =
                        await transaction.get(profileRef);

                    const emailSnapshot =
                        await transaction.get(emailRef);

                    const timestamp = serverTimestamp();

                    // Enforce unique verified Google email.

                    if (emailSnapshot.exists) {
                        const reservedEmail =
                            emailSnapshot.data() || {};

                        const reservedUid = toSafeString(
                            reservedEmail.uid ||
                            reservedEmail.userId
                        );

                        if (
                            reservedUid &&
                            reservedUid !== user.uid
                        ) {
                            throw clientError(
                                "already-exists",
                                "This Google email is already linked to another 11Play account.",
                                "email"
                            );
                        }
                    }

                    // Create new Profile.

                    if (!profileSnapshot.exists) {
                        const profile = createProfileData(
                            user,
                            timestamp
                        );

                        transaction.set(
                            profileRef,
                            profile
                        );

                        if (!emailSnapshot.exists) {
                            transaction.set(
                                emailRef,
                                createEmailReservationData(
                                    user,
                                    timestamp
                                )
                            );
                        }

                        return {
                            created: true,
                            updated: false,
                            profile
                        };
                    }

                    const existingProfile =
                        profileSnapshot.data() || {};

                    if (!isActiveProfile(existingProfile)) {
                        throw clientError(
                            "permission-denied",
                            "This profile is not active."
                        );
                    }

                    const existingEmail = normalizeEmail(
                        existingProfile.email
                    );

                    if (
                        existingEmail &&
                        existingEmail !== email
                    ) {
                        throw clientError(
                            "failed-precondition",
                            "The Google email does not match this 11Play account.",
                            "email"
                        );
                    }

                    const patch = createProfileRefreshPatch(
                        user,
                        existingProfile,
                        timestamp
                    );

                    transaction.update(
                        profileRef,
                        patch
                    );

                    // Migrate older Profile email reservations.

                    if (!emailSnapshot.exists) {
                        transaction.set(
                            emailRef,
                            createEmailReservationData(
                                user,
                                timestamp
                            )
                        );
                    }

                    return {
                        created: false,
                        updated: true,
                        profile: {
                            ...existingProfile,
                            ...patch
                        }
                    };
                }
            );

            const response = {
                success: true,

                created: result.created === true,

                updated: result.updated === true,

                profile: projectProfile(
                    result.profile,
                    user.uid
                )
            };

            dispatchClientEvent(
                "profile:ensured",
                {
                    result: response
                }
            );

            return response;

        } catch (error) {
            throw normalizeError(
                error,
                FUNCTION_NAMES.ENSURE_PROFILE
            );
        }
    }

    /* =====================================================
       19. GET MY PROFILE
    ===================================================== */

    async function getMyProfile() {
        const user = await waitForAuthentication();

        const profileRef = getUserReference(user.uid);

        try {
            let snapshot = await profileRef.get();

            if (!snapshot.exists) {
                await ensureProfile();

                snapshot = await profileRef.get();
            }

            if (!snapshot.exists) {
                throw clientError(
                    "not-found",
                    "Profile was not found."
                );
            }

            const profile = snapshot.data() || {};

            if (!isActiveProfile(profile)) {
                throw clientError(
                    "permission-denied",
                    "This profile is not active."
                );
            }

            const storedEmail = normalizeEmail(
                profile.email
            );

            const currentEmail = normalizeEmail(
                user.email
            );

            if (
                storedEmail &&
                storedEmail !== currentEmail
            ) {
                throw clientError(
                    "permission-denied",
                    "The authenticated Google account does not match this Profile."
                );
            }

            return {
                success: true,

                profile: projectProfile(
                    profile,
                    snapshot.id
                )
            };

        } catch (error) {
            throw normalizeError(
                error,
                FUNCTION_NAMES.GET_MY_PROFILE
            );
        }
    }

    /* =====================================================
       20. SAVE MOBILE NUMBER

       - Bangladesh number validation
       - No global uniqueness restriction
       - Same mobile can be used by multiple users
       - Saved mobile cannot be changed
    ===================================================== */

    async function saveMobileNumber(mobileNumber) {
        const user = await waitForAuthentication();

        const normalizedMobile =
            normalizeMobileNumber(mobileNumber);

        const db = resolveFirestore();

        const profileRef = getUserReference(user.uid);

        try {
            const result = await db.runTransaction(
                async transaction => {
                    const profileSnapshot =
                        await transaction.get(profileRef);

                    if (!profileSnapshot.exists) {
                        throw clientError(
                            "not-found",
                            "Profile was not found."
                        );
                    }

                    const profile =
                        profileSnapshot.data() || {};

                    if (!isActiveProfile(profile)) {
                        throw clientError(
                            "permission-denied",
                            "This profile is not active."
                        );
                    }

                    const existingMobile = toSafeString(
                        profile.mobileNumber
                    );

                    // Mobile is permanently locked once saved.

                    if (
                        existingMobile &&
                        existingMobile !== normalizedMobile
                    ) {
                        throw clientError(
                            "failed-precondition",
                            "The mobile number has already been permanently saved.",
                            "mobileNumber"
                        );
                    }

                    if (
                        existingMobile === normalizedMobile
                    ) {
                        return {
                            changed: false,
                            duplicate: true,
                            profile
                        };
                    }

                    if (
                        profile.mobileLocked === true ||
                        profile.isMobileLocked === true ||
                        profile.mobileAdded === true
                    ) {
                        throw clientError(
                            "failed-precondition",
                            "The mobile number has already been locked.",
                            "mobileNumber"
                        );
                    }

                    const timestamp = serverTimestamp();

                    const profilePatch = {
                        mobileNumber: normalizedMobile,

                        mobileAdded: true,

                        mobileLocked: true,

                        isMobileLocked: true,

                        updatedAt: timestamp,

                        schemaVersion: SCHEMA_VERSION
                    };

                    transaction.update(
                        profileRef,
                        profilePatch
                    );

                    return {
                        changed: true,

                        duplicate: false,

                        profile: {
                            ...profile,
                            ...profilePatch
                        }
                    };
                }
            );

            const response = {
                success: true,

                changed: result.changed === true,

                duplicate: result.duplicate === true,

                mobileNumber: normalizedMobile,

                profile: projectProfile(
                    result.profile,
                    user.uid
                )
            };

            dispatchClientEvent(
                "profile:mobile-saved",
                {
                    result: response,
                    uid: user.uid
                }
            );

            return response;

        } catch (error) {
            throw normalizeError(
                error,
                FUNCTION_NAMES.SAVE_MOBILE_NUMBER
            );
        }
    }

    /* =====================================================
       21. ADMIN SESSION
    ===================================================== */

    async function getAdminSession() {
        const admin = await requireAdmin();

        return {
            success: true,

            admin: {
                uid: admin.uid,

                email: normalizeEmail(admin.email),

                displayName:
                    toSafeString(admin.displayName) ||
                    "Admin",

                name:
                    toSafeString(admin.displayName) ||
                    "Admin",

                photoURL: toSafeString(admin.photoURL),

                role: "admin",

                isAdmin: true
            }
        };
    }

    /* =====================================================
       22. ADMIN DASHBOARD SUMMARY
    ===================================================== */

    async function getAdminDashboardSummary() {
        await requireAdmin();

        const db = resolveFirestore();

        try {
            const [
                usersSnapshot,
                offerStatusSnapshot
            ] = await Promise.all([
                db.collection(COLLECTIONS.USERS).get(),

                db.collection(COLLECTIONS.OFFER_STATUS).get()
            ]);

            const summary = {
                users: {
                    total: 0,
                    active: 0,
                    suspended: 0,
                    blocked: 0
                },

                offers: {
                    paid: 0
                }
            };

            usersSnapshot.forEach(documentSnapshot => {
                const profile = documentSnapshot.data() || {};

                const status =
                    toSafeString(profile.status) ||
                    PROFILE_STATUS.ACTIVE;

                summary.users.total += 1;

                if (status === PROFILE_STATUS.SUSPENDED) {
                    summary.users.suspended += 1;
                } else if (status === PROFILE_STATUS.BLOCKED) {
                    summary.users.blocked += 1;
                } else {
                    summary.users.active += 1;
                }
            });

            offerStatusSnapshot.forEach(documentSnapshot => {
                const offerStatus =
                    documentSnapshot.data() || {};

                if (offerStatus.offerPaid === true) {
                    summary.offers.paid += 1;
                }
            });

            return {
                success: true,
                summary
            };

        } catch (error) {
            throw normalizeError(
                error,
                FUNCTION_NAMES.GET_ADMIN_DASHBOARD_SUMMARY
            );
        }
    }

    /* =====================================================
       23. ADMIN USERS — PAGINATION AND SEARCH
    ===================================================== */

    async function getAdminUsers(payload = {}) {
        await requireAdmin();

        const source = normalizePayload(payload);

        const limit = toPositiveInteger(
            source.limit,
            DEFAULT_LIMIT,
            MAXIMUM_LIMIT
        );

        const cursor = toSafeString(source.cursor);

        const status = toSafeString(
            source.status
        ).toLowerCase();

        const search = toSafeString(
            source.search ??
            source.searchTerm ??
            source.keyword
        );

        if (
            status &&
            !Object.values(PROFILE_STATUS).includes(status)
        ) {
            throw clientError(
                "invalid-argument",
                "Invalid user profile status.",
                "status"
            );
        }

        if (
            cursor.length > MAXIMUM_CURSOR_LENGTH ||
            cursor.includes("/")
        ) {
            throw clientError(
                "invalid-argument",
                "User pagination cursor is invalid.",
                "cursor"
            );
        }

        const db = resolveFirestore();

        try {
            /*
             * Read and sort the Admin user list locally.
             *
             * This avoids requiring a Firestore composite index
             * and keeps older records without registrationDate
             * from disappearing from the Admin list.
             *
             * For very large user collections, replace this
             * strategy with indexed server-side pagination.
             */

            const snapshot = await db
                .collection(COLLECTIONS.USERS)
                .get();

            const allDocuments = sortDocumentSnapshots(
                snapshot.docs,
                ["registrationDate", "createdAt"],
                "desc"
            );

            let cursorIndex = -1;

            if (cursor) {
                cursorIndex = allDocuments.findIndex(
                    document => document.id === cursor
                );

                if (cursorIndex < 0) {
                    throw clientError(
                        "invalid-argument",
                        "The user pagination cursor is no longer available.",
                        "cursor"
                    );
                }
            }

            function matchesUser(document) {
                const profile = document.data() || {};

                const profileStatus =
                    toSafeString(profile.status) ||
                    PROFILE_STATUS.ACTIVE;

                if (
                    status &&
                    profileStatus !== status
                ) {
                    return false;
                }

                if (
                    search &&
                    !contentMatchesSearch(profile, search)
                ) {
                    return false;
                }

                return true;
            }

            const filteredDocuments =
                allDocuments.filter(matchesUser);

            const remainingDocuments =
                allDocuments
                    .slice(cursorIndex + 1)
                    .filter(matchesUser);

            const pageDocuments =
                remainingDocuments.slice(0, limit);

            const hasMore =
                remainingDocuments.length > limit;

            /*
             * Offer Paid data is fetched separately.
             * It is never added to the ordinary Profile response.
             */

            const offerSnapshots = await Promise.all(
                pageDocuments.map(document =>
                    getOfferStatusReference(document.id).get()
                )
            );

            const users = pageDocuments.map(
                (document, index) => {
                    const offerSnapshot = offerSnapshots[index];

                    return projectAdminUser(
                        document.data() || {},
                        document.id,
                        offerSnapshot?.exists
                            ? offerSnapshot.data()
                            : null
                    );
                }
            );

            return {
                success: true,

                users,

                items: users,

                count: users.length,

                total: filteredDocuments.length,

                totalCount: allDocuments.length,

                filteredTotal: filteredDocuments.length,

                hasMore,

                nextCursor:
                    hasMore && pageDocuments.length
                        ? pageDocuments[
                            pageDocuments.length - 1
                        ].id
                        : ""
            };

        } catch (error) {
            throw normalizeError(
                error,
                FUNCTION_NAMES.GET_ADMIN_USERS
            );
        }
    }

    /* =====================================================
       24. ADMIN USER DETAILS
    ===================================================== */

    async function getAdminUserDetails(payload = {}) {
        await requireAdmin();

        const source = normalizePayload(payload);

        const userId = sanitizeId(
            source.userId || source.uid,
            "userId"
        );

        try {
            const [
                profileSnapshot,
                offerSnapshot
            ] = await Promise.all([
                getUserReference(userId).get(),

                getOfferStatusReference(userId).get()
            ]);

            if (!profileSnapshot.exists) {
                throw clientError(
                    "not-found",
                    "User profile was not found."
                );
            }

            const user = projectAdminUser(
                profileSnapshot.data() || {},
                profileSnapshot.id,
                offerSnapshot.exists
                    ? offerSnapshot.data()
                    : null
            );

            return {
                success: true,
                user,
                data: user
            };

        } catch (error) {
            throw normalizeError(
                error,
                FUNCTION_NAMES.GET_ADMIN_USER_DETAILS
            );
        }
    }

    /* =====================================================
       25. ADMIN — MARK OFFER PAID

       Storage:
       profileOfferStatus/{uid}

       Never modifies profileUsers/{uid}.
       There is no reverse/unpaid operation.
    ===================================================== */

    async function markOfferPaid(payload = {}) {
        const admin = await requireAdmin();

        const source = normalizePayload(payload);

        const userId = sanitizeId(
            source.userId || source.uid,
            "userId"
        );

        const db = resolveFirestore();

        const profileRef = getUserReference(userId);

        const offerStatusRef =
            getOfferStatusReference(userId);

        try {
            const result = await db.runTransaction(
                async transaction => {
                    const [
                        profileSnapshot,
                        offerStatusSnapshot
                    ] = await Promise.all([
                        transaction.get(profileRef),

                        transaction.get(offerStatusRef)
                    ]);

                    if (!profileSnapshot.exists) {
                        throw clientError(
                            "not-found",
                            "User profile was not found.",
                            "userId"
                        );
                    }

                    if (offerStatusSnapshot.exists) {
                        const existingStatus =
                            offerStatusSnapshot.data() || {};

                        if (existingStatus.offerPaid === true) {
                            return {
                                changed: false,
                                alreadyPaid: true,
                                status: existingStatus
                            };
                        }
                    }

                    const timestamp = serverTimestamp();

                    const offerStatus = {
                        uid: userId,

                        offerPaid: true,

                        offerPaidAt: timestamp,

                        offerPaidByUid: admin.uid,

                        offerPaidByEmail: normalizeEmail(
                            admin.email
                        ),

                        createdAt:
                            offerStatusSnapshot.exists
                                ? (
                                    offerStatusSnapshot.data()?.createdAt ||
                                    timestamp
                                )
                                : timestamp,

                        updatedAt: timestamp,

                        schemaVersion: SCHEMA_VERSION
                    };

                    transaction.set(
                        offerStatusRef,
                        offerStatus,
                        { merge: true }
                    );

                    return {
                        changed: true,
                        alreadyPaid: false,
                        status: offerStatus
                    };
                }
            );

            const response = {
                success: true,

                changed: result.changed === true,

                alreadyPaid: result.alreadyPaid === true,

                userId,

                offerStatus: projectOfferStatus(
                    result.status,
                    userId
                )
            };

            dispatchClientEvent(
                "admin:offer-paid",
                {
                    result: response,
                    userId
                }
            );

            return response;

        } catch (error) {
            throw normalizeError(
                error,
                FUNCTION_NAMES.MARK_OFFER_PAID
            );
        }
    }

    /* =====================================================
       26. ADMIN CONTENT — READ

       Collections:
       - sites
       - banners
       - news

       Features:
       - Search
       - Active filter
       - Sorting
       - Cursor pagination
       - Total count

       Note:
       CMS collections are read in one request and filtered
       locally. This also supports older documents that may
       not contain the selected sorting field.
    ===================================================== */

    async function getAdminContent(payload = {}) {
        await requireAdmin();

        const source = normalizePayload(payload);

        const collectionName =
            normalizeAdminContentCollection(
                source.collection
            );

        const options =
            normalizeAdminContentOptions(source);

        const collectionReference =
            resolveFirestore().collection(
                collectionName
            );

        try {
            const snapshot =
                await collectionReference.get();

            const allDocuments =
                sortDocumentSnapshots(
                    snapshot.docs,
                    [options.orderBy],
                    options.direction
                );

            let cursorIndex = -1;

            if (options.cursor) {
                cursorIndex = allDocuments.findIndex(
                    document =>
                        document.id === options.cursor
                );

                if (cursorIndex < 0) {
                    throw clientError(
                        "invalid-argument",
                        "The content pagination cursor is no longer available.",
                        "cursor"
                    );
                }
            }

            const filteredDocuments =
                allDocuments.filter(document =>
                    matchesContentFilters(
                        document.data() || {},
                        options
                    )
                );

            const remainingDocuments =
                allDocuments
                    .slice(cursorIndex + 1)
                    .filter(document =>
                        matchesContentFilters(
                            document.data() || {},
                            options
                        )
                    );

            const pageDocuments =
                remainingDocuments.slice(
                    0,
                    options.limit
                );

            const items = pageDocuments.map(
                projectAdminContent
            );

            const hasMore =
                remainingDocuments.length > options.limit;

            const totalCount = allDocuments.length;

            const filteredTotal =
                filteredDocuments.length;

            return {
                success: true,

                collection: collectionName,

                items,

                data: items,

                content: items,

                count: items.length,

                total: totalCount,

                totalCount,

                collectionTotal: totalCount,

                filteredTotal,

                hasMore,

                nextCursor:
                    hasMore && pageDocuments.length
                        ? pageDocuments[
                            pageDocuments.length - 1
                        ].id
                        : ""
            };

        } catch (error) {
            throw normalizeError(
                error,
                FUNCTION_NAMES.GET_ADMIN_CONTENT
            );
        }
    }

    /* =====================================================
       27. ADMIN CONTENT — CREATE
    ===================================================== */

    async function createAdminContent(payload = {}) {
        const admin = await requireAdmin();

        const source = normalizePayload(payload);

        const collectionName =
            normalizeAdminContentCollection(
                source.collection
            );

        const data =
            normalizeAdminContentData(source.data);

        const requestedId =
            toSafeString(source.id);

        const db = resolveFirestore();

        const collectionReference =
            db.collection(collectionName);

        const documentReference = requestedId
            ? collectionReference.doc(
                sanitizeId(requestedId, "contentId")
            )
            : collectionReference.doc();

        const adminEmail =
            normalizeEmail(admin.email);

        try {
            await db.runTransaction(
                async transaction => {
                    const existingSnapshot =
                        await transaction.get(
                            documentReference
                        );

                    if (existingSnapshot.exists) {
                        throw clientError(
                            "already-exists",
                            "A content item with this ID already exists.",
                            "id"
                        );
                    }

                    const timestamp = serverTimestamp();

                    transaction.set(
                        documentReference,
                        {
                            ...data,

                            createdAt: timestamp,

                            updatedAt: timestamp,

                            createdByUid: admin.uid,

                            createdByEmail: adminEmail,

                            updatedByUid: admin.uid,

                            updatedByEmail: adminEmail
                        }
                    );
                }
            );

            const createdSnapshot =
                await documentReference.get();

            const item = createdSnapshot.exists
                ? projectAdminContent(createdSnapshot)
                : null;

            return {
                success: true,

                collection: collectionName,

                id: documentReference.id,

                item,

                data: item
            };

        } catch (error) {
            throw normalizeError(
                error,
                FUNCTION_NAMES.CREATE_ADMIN_CONTENT
            );
        }
    }

    /* =====================================================
       28. ADMIN CONTENT — UPDATE
    ===================================================== */

    async function updateAdminContent(payload = {}) {
        const admin = await requireAdmin();

        const source = normalizePayload(payload);

        const collectionName =
            normalizeAdminContentCollection(
                source.collection
            );

        const documentId = sanitizeId(
            source.id,
            "contentId"
        );

        const data =
            normalizeAdminContentData(source.data);

        const db = resolveFirestore();

        const documentReference =
            db.collection(collectionName)
                .doc(documentId);

        const adminEmail =
            normalizeEmail(admin.email);

        try {
            await db.runTransaction(
                async transaction => {
                    const existingSnapshot =
                        await transaction.get(
                            documentReference
                        );

                    if (!existingSnapshot.exists) {
                        throw clientError(
                            "not-found",
                            "The content item was not found.",
                            "id"
                        );
                    }

                    transaction.update(
                        documentReference,
                        {
                            ...data,

                            updatedAt: serverTimestamp(),

                            updatedByUid: admin.uid,

                            updatedByEmail: adminEmail
                        }
                    );
                }
            );

            const updatedSnapshot =
                await documentReference.get();

            const item = updatedSnapshot.exists
                ? projectAdminContent(updatedSnapshot)
                : null;

            return {
                success: true,

                collection: collectionName,

                id: documentId,

                item,

                data: item
            };

        } catch (error) {
            throw normalizeError(
                error,
                FUNCTION_NAMES.UPDATE_ADMIN_CONTENT
            );
        }
    }

    /* =====================================================
       29. ADMIN CONTENT — DELETE
    ===================================================== */

    async function deleteAdminContent(payload = {}) {
        await requireAdmin();

        const source = normalizePayload(payload);

        const collectionName =
            normalizeAdminContentCollection(
                source.collection
            );

        const documentId = sanitizeId(
            source.id,
            "contentId"
        );

        const db = resolveFirestore();

        const documentReference =
            db.collection(collectionName)
                .doc(documentId);

        try {
            await db.runTransaction(
                async transaction => {
                    const existingSnapshot =
                        await transaction.get(
                            documentReference
                        );

                    if (!existingSnapshot.exists) {
                        throw clientError(
                            "not-found",
                            "The content item was not found.",
                            "id"
                        );
                    }

                    transaction.delete(
                        documentReference
                    );
                }
            );

            return {
                success: true,

                collection: collectionName,

                id: documentId,

                deleted: true
            };

        } catch (error) {
            throw normalizeError(
                error,
                FUNCTION_NAMES.DELETE_ADMIN_CONTENT
            );
        }
    }

    /* =====================================================
       30. LOCAL OPERATION ROUTER
    ===================================================== */

    const LOCAL_HANDLERS = Object.freeze({
        [FUNCTION_NAMES.ENSURE_PROFILE]:
            () => ensureProfile(),

        [FUNCTION_NAMES.GET_MY_PROFILE]:
            () => getMyProfile(),

        [FUNCTION_NAMES.SAVE_MOBILE_NUMBER]:
            payload =>
                saveMobileNumber(
                    payload.mobileNumber
                ),

        [FUNCTION_NAMES.GET_ADMIN_SESSION]:
            () => getAdminSession(),

        [FUNCTION_NAMES.GET_ADMIN_DASHBOARD_SUMMARY]:
            () => getAdminDashboardSummary(),

        [FUNCTION_NAMES.GET_ADMIN_USERS]:
            payload => getAdminUsers(payload),

        [FUNCTION_NAMES.GET_ADMIN_USER_DETAILS]:
            payload => getAdminUserDetails(payload),

        [FUNCTION_NAMES.MARK_OFFER_PAID]:
            payload => markOfferPaid(payload),

        [FUNCTION_NAMES.GET_ADMIN_CONTENT]:
            payload => getAdminContent(payload),

        [FUNCTION_NAMES.CREATE_ADMIN_CONTENT]:
            payload => createAdminContent(payload),

        [FUNCTION_NAMES.UPDATE_ADMIN_CONTENT]:
            payload => updateAdminContent(payload),

        [FUNCTION_NAMES.DELETE_ADMIN_CONTENT]:
            payload => deleteAdminContent(payload)
    });

    /* =====================================================
       31. GENERIC LOCAL CALL
    ===================================================== */

    async function call(
        functionName,
        payload = {},
        options = {}
    ) {
        const normalizedFunctionName =
            toSafeString(functionName);

        if (!normalizedFunctionName) {
            throw clientError(
                "invalid-argument",
                "Operation name is required."
            );
        }

        const handler =
            LOCAL_HANDLERS[normalizedFunctionName];

        if (typeof handler !== "function") {
            throw clientError(
                "not-found",
                `Unsupported operation: ${normalizedFunctionName}`
            );
        }

        const normalizedPayload =
            normalizePayload(payload);

        try {
            /*
             * All currently supported handlers independently
             * enforce authentication. This keeps authorization
             * checks close to the actual operation.
             */

            const data = await handler(
                normalizedPayload
            );

            dispatchClientEvent(
                "profile:function-success",
                {
                    functionName: normalizedFunctionName,

                    data,

                    transport: "firestore"
                }
            );

            return data;

        } catch (error) {
            const normalizedError =
                normalizeError(
                    error,
                    normalizedFunctionName
                );

            console.error(
                `[FunctionsClient] ${normalizedFunctionName} failed:`,
                normalizedError
            );

            dispatchClientEvent(
                "profile:function-error",
                {
                    functionName: normalizedFunctionName,

                    error: normalizedError,

                    transport: "firestore"
                }
            );

            throw normalizedError;
        }
    }

    function callNamed(functionName, payload = {}) {
        return call(
            functionName,
            payload,
            {
                requireAuth: true
            }
        );
    }

    /* =====================================================
       32. DIRECT CONTENT COMPATIBILITY METHODS
    ===================================================== */

    function getAdminSites(payload = {}) {
        return callNamed(
            FUNCTION_NAMES.GET_ADMIN_CONTENT,
            {
                ...payload,
                collection: COLLECTIONS.SITES
            }
        );
    }

    function createAdminSite(data, id = "") {
        return callNamed(
            FUNCTION_NAMES.CREATE_ADMIN_CONTENT,
            {
                collection: COLLECTIONS.SITES,
                data,
                ...(id ? { id } : {})
            }
        );
    }

    function updateAdminSite(id, data) {
        return callNamed(
            FUNCTION_NAMES.UPDATE_ADMIN_CONTENT,
            {
                collection: COLLECTIONS.SITES,
                id,
                data
            }
        );
    }

    function deleteAdminSite(id) {
        return callNamed(
            FUNCTION_NAMES.DELETE_ADMIN_CONTENT,
            {
                collection: COLLECTIONS.SITES,
                id
            }
        );
    }

    function getAdminBanners(payload = {}) {
        return callNamed(
            FUNCTION_NAMES.GET_ADMIN_CONTENT,
            {
                ...payload,
                collection: COLLECTIONS.BANNERS
            }
        );
    }

    function createAdminBanner(data, id = "") {
        return callNamed(
            FUNCTION_NAMES.CREATE_ADMIN_CONTENT,
            {
                collection: COLLECTIONS.BANNERS,
                data,
                ...(id ? { id } : {})
            }
        );
    }

    function updateAdminBanner(id, data) {
        return callNamed(
            FUNCTION_NAMES.UPDATE_ADMIN_CONTENT,
            {
                collection: COLLECTIONS.BANNERS,
                id,
                data
            }
        );
    }

    function deleteAdminBanner(id) {
        return callNamed(
            FUNCTION_NAMES.DELETE_ADMIN_CONTENT,
            {
                collection: COLLECTIONS.BANNERS,
                id
            }
        );
    }

    function getAdminNews(payload = {}) {
        return callNamed(
            FUNCTION_NAMES.GET_ADMIN_CONTENT,
            {
                ...payload,
                collection: COLLECTIONS.NEWS
            }
        );
    }

    function createAdminNews(data, id = "") {
        return callNamed(
            FUNCTION_NAMES.CREATE_ADMIN_CONTENT,
            {
                collection: COLLECTIONS.NEWS,
                data,
                ...(id ? { id } : {})
            }
        );
    }

    function updateAdminNews(id, data) {
        return callNamed(
            FUNCTION_NAMES.UPDATE_ADMIN_CONTENT,
            {
                collection: COLLECTIONS.NEWS,
                id,
                data
            }
        );
    }

    function deleteAdminNews(id) {
        return callNamed(
            FUNCTION_NAMES.DELETE_ADMIN_CONTENT,
            {
                collection: COLLECTIONS.NEWS,
                id
            }
        );
    }

    /* =====================================================
       33. INITIALIZATION
    ===================================================== */

    function init() {
        resolveFirestore();

        resolveAuth();

        initialized = true;

        console.info(
            "[FunctionsClient] Ready — Firebase Spark, Profile, Admin, Sites, Banners and News."
        );

        return true;
    }

    function isReady() {
        return Boolean(
            initialized &&
            firestoreInstance &&
            authInstance
        );
    }

    function getRegion() {
        return COMPATIBILITY_REGION;
    }

    function getInstance() {
        return resolveFirestore();
    }

    /* =====================================================
       34. PUBLIC API
    ===================================================== */

    window.FunctionsClient = Object.freeze({

        /* Initialization */

        init,

        isReady,

        call,

        getRegion,

        getInstance,

        /* Profile */

        ensureProfile,

        getMyProfile,

        saveMobileNumber,

        /* Admin session */

        getAdminSession,

        getAdminDashboardSummary,

        /* Admin users */

        getAdminUsers,

        getAdminUserDetails,

        /* Offer */

        markOfferPaid,

        /* Generic content CRUD */

        getAdminContent,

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

        createAdminNews,

        updateAdminNews,

        deleteAdminNews,

        /* Constants and errors */

        FunctionsClientError,

        FUNCTION_NAMES,

        COLLECTIONS,

        ADMIN_CONTENT_COLLECTIONS,

        ADMIN_CONTENT_ORDER_FIELDS,

        SCHEMA_VERSION

    });

})();
