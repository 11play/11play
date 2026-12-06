
"use strict";

/* =========================================================
   11PLAY — ADMIN FIREBASE BRIDGE
   File: admin/js/admin.firebase.js

   Purpose:
   - Connect Admin Panel with existing Firebase services.
   - Reuse the centralized Firebase configuration.
   - Reuse the existing FunctionsClient.
   - Provide Admin-specific Firebase access.
   - Support Sites, Banners and News management.
   - Preserve the existing Firebase Spark architecture.

   Architecture:
   - Firebase Authentication
   - Cloud Firestore
   - Direct Firestore through FunctionsClient
   - No deployed Cloud Functions
   - No Firebase Storage
   - No additional Firebase initialization

   Security:
   - Firestore Security Rules remain authoritative.
   - Admin authentication is required for protected actions.
   - No direct security-rule bypass.
   - Existing main website remains untouched.

========================================================= */

(function initializeAdminFirebase(window) {

    "use strict";


    /* =====================================================
       01. CONFIGURATION
    ===================================================== */

    const SOLE_ADMIN_EMAIL =
        "casinobuzzbd@gmail.com";

    const COLLECTIONS = Object.freeze({

        SITES: "sites",

        BANNERS: "banners",

        NEWS: "news"

    });

    const ALLOWED_COLLECTIONS = Object.freeze([

        COLLECTIONS.SITES,

        COLLECTIONS.BANNERS,

        COLLECTIONS.NEWS

    ]);

    const EVENTS = Object.freeze({

        INITIALIZED:
            "admin-firebase:initialized",

        READY:
            "admin-firebase:ready",

        ERROR:
            "admin-firebase:error",

        STATE_CHANGED:
            "admin-firebase:state-changed"

    });


    /* =====================================================
       02. INTERNAL STATE
    ===================================================== */

    const state = {

        initialized: false,

        ready: false,

        initializing: false,

        authReady: false,

        firestoreReady: false,

        projectId: "",

        currentUser: null,

        lastError: null,

        lastInitializedAt: null

    };


    /* =====================================================
       03. ERROR HANDLING
    ===================================================== */

    class AdminFirebaseError extends Error {

        constructor({

            code = "admin-firebase-error",

            message = "Admin Firebase operation failed.",

            cause = null

        } = {}) {

            super(message);

            this.name = "AdminFirebaseError";

            this.code = String(code);

            if (cause) {

                this.cause = cause;

            }

            Error.captureStackTrace?.(
                this,
                AdminFirebaseError
            );

        }

    }


    function createError(

        code,

        message,

        cause = null

    ) {

        return new AdminFirebaseError({

            code,

            message,

            cause

        });

    }


    function normalizeError(error) {

        const code =

            String(error?.code || "")

                .replace(/^.*\//, "") ||

            "admin-firebase-error";


        const message =

            String(error?.message || "").trim() ||

            "The Firebase operation could not be completed.";


        return {

            code,

            message,

            originalError: error || null

        };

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

        const prototype =

            Object.getPrototypeOf(value);

        return (

            prototype === Object.prototype ||

            prototype === null

        );

    }


    function safeString(value) {

        if (

            value === null ||

            value === undefined

        ) {

            return "";

        }

        return String(value)

            .normalize("NFKC")

            .trim();

    }


    function emit(eventName, detail = {}) {

        try {

            window.dispatchEvent(

                new window.CustomEvent(

                    eventName,

                    {

                        detail: {

                            ...detail

                        }

                    }

                )

            );

        } catch (error) {

            console.warn(

                "[AdminFirebase] Event dispatch failed.",

                error

            );

        }

    }


    function publishState() {

        emit(

            EVENTS.STATE_CHANGED,

            getState()

        );

    }


    /* =====================================================
       05. FIREBASE CONFIGURATION
    ===================================================== */

    function getFirebaseConfig() {

        const config =

            window.FirebaseConfig || null;


        if (!config) {

            throw createError(

                "firebase-config-unavailable",

                "FirebaseConfig is unavailable. Check firebase.config.js loading order."

            );

        }


        if (

            typeof config.isReady !== "function" ||

            config.isReady() !== true

        ) {

            throw createError(

                "firebase-not-ready",

                "Firebase Authentication and Firestore are not fully initialized."

            );

        }


        return config;

    }


    /* =====================================================
       06. FIREBASE AUTHENTICATION
    ===================================================== */

    function getAuth() {

        const config =

            getFirebaseConfig();


        const auth =

            config.auth ||

            window.firebaseAuth ||

            null;


        if (

            !auth ||

            typeof auth.onAuthStateChanged !== "function"

        ) {

            throw createError(

                "firebase-auth-unavailable",

                "Firebase Authentication is unavailable."

            );

        }


        state.authReady = true;

        return auth;

    }


    function getCurrentUser() {

        const auth = getAuth();

        const user = auth.currentUser || null;

        state.currentUser = user;

        return user;

    }


    function isAuthenticated() {

        const user = getCurrentUser();

        return Boolean(

            user &&

            user.uid

        );

    }


    function isSoleAdmin() {

        const user = getCurrentUser();

        if (!user) {

            return false;

        }

        return (

            safeString(user.email).toLowerCase() ===

            SOLE_ADMIN_EMAIL.toLowerCase()

        );

    }


    function onAuthStateChanged(callback) {

        if (typeof callback !== "function") {

            throw new TypeError(

                "A valid authentication callback is required."

            );

        }

        const auth = getAuth();

        return auth.onAuthStateChanged(

            user => {

                state.currentUser = user || null;

                state.authReady = true;

                publishState();

                callback(user || null);

            },

            error => {

                state.lastError = normalizeError(error);

                emit(EVENTS.ERROR, {

                    error: state.lastError

                });

            }

        );

    }


    /* =====================================================
       07. FIRESTORE DATABASE
    ===================================================== */

    function getFirestore() {

        const config =

            getFirebaseConfig();


        const database =

            config.firestore ||

            window.firebaseDB ||

            null;


        if (

            !database ||

            typeof database.collection !== "function"

        ) {

            throw createError(

                "firestore-unavailable",

                "Firebase Firestore is unavailable. Check firebase.config.js."

            );

        }


        state.firestoreReady = true;

        return database;

    }


    function getFieldValue() {

        if (

            !window.firebase ||

            !window.firebase.firestore ||

            !window.firebase.firestore.FieldValue

        ) {

            throw createError(

                "firestore-fieldvalue-unavailable",

                "Firestore FieldValue is unavailable."

            );

        }

        return window.firebase.firestore.FieldValue;

    }


    /* =====================================================
       08. FUNCTIONS CLIENT CONNECTION
    ===================================================== */

    function getFunctionsClient() {

        const client =

            window.FunctionsClient || null;


        if (!client) {

            throw createError(

                "functions-client-unavailable",

                "FunctionsClient is unavailable. Check functions.client.js loading order."

            );

        }


        const requiredMethods = [

            "getAdminSession",

            "getAdminDashboardSummary",

            "getAdminUsers",

            "getAdminUserDetails",

            "markOfferPaid",

            "getAdminContent",

            "createAdminContent",

            "updateAdminContent",

            "deleteAdminContent"

        ];


        const missingMethods =

            requiredMethods.filter(

                method =>

                    typeof client[method] !== "function"

            );


        if (missingMethods.length > 0) {

            throw createError(

                "functions-client-methods-missing",

                "FunctionsClient is missing required methods: " +

                missingMethods.join(", ")

            );

        }


        return client;

    }


    /* =====================================================
       09. INITIALIZATION
    ===================================================== */

    function init() {

        if (state.ready) {

            return getState();

        }


        if (state.initializing) {

            return getState();

        }


        state.initializing = true;

        state.lastError = null;


        try {

            /*
             * Verify existing Firebase configuration.
             * Do not initialize another Firebase App.
             */

            const config =

                getFirebaseConfig();


            /*
             * Verify Authentication.
             */

            const auth = getAuth();


            /*
             * Verify Firestore.
             */

            const database = getFirestore();


            /*
             * Verify existing Spark client.
             */

            const client = getFunctionsClient();


            /*
             * Initialize existing client.
             */

            if (

                typeof client.init === "function"

            ) {

                client.init();

            }


            state.projectId =

                safeString(config.projectId);


            state.currentUser =

                auth.currentUser || null;


            state.authReady = true;

            state.firestoreReady = true;

            state.initialized = true;

            state.ready = true;

            state.initializing = false;

            state.lastInitializedAt =

                new Date().toISOString();


            emit(EVENTS.INITIALIZED, {

                projectId: state.projectId,

                architecture: "spark-firestore-direct"

            });


            emit(EVENTS.READY, {

                ready: true,

                projectId: state.projectId

            });


            console.info(

                "[AdminFirebase] Successfully connected.",

                {

                    projectId: state.projectId,

                    authReady: state.authReady,

                    firestoreReady: state.firestoreReady,

                    functionsClientReady: Boolean(client),

                    architecture: "spark-firestore-direct"

                }

            );


            publishState();


            return getState();

        } catch (error) {

            state.initializing = false;

            state.ready = false;

            state.lastError = normalizeError(error);


            emit(EVENTS.ERROR, {

                error: state.lastError

            });


            console.error(

                "[AdminFirebase] Initialization failed.",

                error

            );


            publishState();


            throw error;

        }

    }


    /* =====================================================
       10. CONNECTION VALIDATION
    ===================================================== */

    function isReady() {

        try {

            const config = getFirebaseConfig();

            const database = getFirestore();

            const auth = getAuth();

            const client = getFunctionsClient();


            return Boolean(

                config &&

                database &&

                auth &&

                client

            );

        } catch (_) {

            return false;

        }

    }


    function assertReady() {

        if (!state.ready) {

            init();

        }


        if (!isReady()) {

            throw createError(

                "admin-firebase-not-ready",

                "Admin Firebase connection is not ready."

            );

        }


        return true;

    }


    /* =====================================================
       11. COLLECTION VALIDATION
    ===================================================== */

    function normalizeCollection(collection) {

        const value =

            safeString(collection).toLowerCase();


        if (!ALLOWED_COLLECTIONS.includes(value)) {

            throw createError(

                "invalid-content-collection",

                "Only sites, banners and news collections are supported."

            );

        }


        return value;

    }


    function normalizeDocumentId(id) {

        const value = safeString(id);


        if (

            !value ||

            value.length > 1500 ||

            value.includes("/") ||

            value === "." ||

            value === ".."

        ) {

            throw createError(

                "invalid-document-id",

                "A valid Firestore document ID is required."

            );

        }


        return value;

    }


    function normalizeData(data) {

        if (!isPlainObject(data)) {

            throw createError(

                "invalid-content-data",

                "Content data must be a valid object."

            );

        }


        return data;

    }


    /* =====================================================
       12. ADMIN SESSION
    ===================================================== */

    async function getAdminSession() {

        assertReady();

        const client = getFunctionsClient();


        try {

            return await client.getAdminSession();

        } catch (error) {

            state.lastError = normalizeError(error);

            throw error;

        }

    }


    /* =====================================================
       13. ADMIN DASHBOARD
    ===================================================== */

    async function getAdminDashboardSummary() {

        assertReady();

        const client = getFunctionsClient();


        try {

            return await client.getAdminDashboardSummary();

        } catch (error) {

            state.lastError = normalizeError(error);

            throw error;

        }

    }


    /* =====================================================
       14. ADMIN CONTENT — READ
    ===================================================== */

    async function getAdminContent(

        collection,

        options = {}

    ) {

        assertReady();


        const targetCollection =

            normalizeCollection(collection);


        if (!isPlainObject(options)) {

            throw createError(

                "invalid-content-options",

                "Content query options must be an object."

            );

        }


        const client = getFunctionsClient();


        try {

            return await client.getAdminContent({

                collection: targetCollection,

                ...options

            });

        } catch (error) {

            state.lastError = normalizeError(error);

            throw error;

        }

    }


    /* =====================================================
       15. ADMIN CONTENT — CREATE
    ===================================================== */

    async function createAdminContent(

        collection,

        data,

        documentId = ""

    ) {

        assertReady();


        const targetCollection =

            normalizeCollection(collection);


        const targetData =

            normalizeData(data);


        const client = getFunctionsClient();


        const payload = {

            collection: targetCollection,

            data: targetData

        };


        if (safeString(documentId)) {

            payload.id =

                normalizeDocumentId(documentId);

        }


        try {

            return await client.createAdminContent(

                payload

            );

        } catch (error) {

            state.lastError = normalizeError(error);

            throw error;

        }

    }


    /* =====================================================
       16. ADMIN CONTENT — UPDATE
    ===================================================== */

    async function updateAdminContent(

        collection,

        documentId,

        data

    ) {

        assertReady();


        const targetCollection =

            normalizeCollection(collection);


        const targetId =

            normalizeDocumentId(documentId);


        const targetData =

            normalizeData(data);


        const client = getFunctionsClient();


        try {

            return await client.updateAdminContent({

                collection: targetCollection,

                id: targetId,

                data: targetData

            });

        } catch (error) {

            state.lastError = normalizeError(error);

            throw error;

        }

    }


    /* =====================================================
       17. ADMIN CONTENT — DELETE
    ===================================================== */

    async function deleteAdminContent(

        collection,

        documentId

    ) {

        assertReady();


        const targetCollection =

            normalizeCollection(collection);


        const targetId =

            normalizeDocumentId(documentId);


        const client = getFunctionsClient();


        try {

            return await client.deleteAdminContent({

                collection: targetCollection,

                id: targetId

            });

        } catch (error) {

            state.lastError = normalizeError(error);

            throw error;

        }

    }


    /* =====================================================
       18. SITES
    ===================================================== */

    async function getAdminSites(options = {}) {

        return getAdminContent(

            COLLECTIONS.SITES,

            options

        );

    }


    async function createAdminSite(data, id = "") {

        return createAdminContent(

            COLLECTIONS.SITES,

            data,

            id

        );

    }


    async function updateAdminSite(id, data) {

        return updateAdminContent(

            COLLECTIONS.SITES,

            id,

            data

        );

    }


    async function deleteAdminSite(id) {

        return deleteAdminContent(

            COLLECTIONS.SITES,

            id

        );

    }


    /* =====================================================
       19. BANNERS
    ===================================================== */

    async function getAdminBanners(options = {}) {

        return getAdminContent(

            COLLECTIONS.BANNERS,

            options

        );

    }


    async function createAdminBanner(data, id = "") {

        return createAdminContent(

            COLLECTIONS.BANNERS,

            data,

            id

        );

    }


    async function updateAdminBanner(id, data) {

        return updateAdminContent(

            COLLECTIONS.BANNERS,

            id,

            data

        );

    }


    async function deleteAdminBanner(id) {

        return deleteAdminContent(

            COLLECTIONS.BANNERS,

            id

        );

    }


    /* =====================================================
       20. NEWS
    ===================================================== */

    async function getAdminNews(options = {}) {

        return getAdminContent(

            COLLECTIONS.NEWS,

            options

        );

    }


    async function createAdminNews(data, id = "") {

        return createAdminContent(

            COLLECTIONS.NEWS,

            data,

            id

        );

    }


    async function updateAdminNews(id, data) {

        return updateAdminContent(

            COLLECTIONS.NEWS,

            id,

            data

        );

    }


    async function deleteAdminNews(id) {

        return deleteAdminContent(

            COLLECTIONS.NEWS,

            id

        );

    }


    /* =====================================================
       21. STATE
    ===================================================== */

    function getState() {

        return Object.freeze({

            initialized: state.initialized,

            ready: state.ready,

            initializing: state.initializing,

            authReady: state.authReady,

            firestoreReady: state.firestoreReady,

            projectId: state.projectId,

            currentUser: state.currentUser

                ? {

                    uid: state.currentUser.uid || "",

                    email: state.currentUser.email || "",

                    emailVerified:

                        state.currentUser.emailVerified === true

                }

                : null,

            lastError: state.lastError,

            lastInitializedAt: state.lastInitializedAt

        });

    }


    /* =====================================================
       22. PUBLIC API
    ===================================================== */

    const AdminFirebase = Object.freeze({

        // Initialization

        init,

        isReady,

        assertReady,

        getState,


        // Firebase access

        getFirebaseConfig,

        getFirestore,

        getAuth,

        getFieldValue,


        // Authentication

        getCurrentUser,

        isAuthenticated,

        isSoleAdmin,

        onAuthStateChanged,


        // Admin session

        getAdminSession,

        getAdminDashboardSummary,


        // Generic content CRUD

        getAdminContent,

        createAdminContent,

        updateAdminContent,

        deleteAdminContent,


        // Sites

        getAdminSites,

        createAdminSite,

        updateAdminSite,

        deleteAdminSite,


        // Banners

        getAdminBanners,

        createAdminBanner,

        updateAdminBanner,

        deleteAdminBanner,


        // News

        getAdminNews,

        createAdminNews,

        updateAdminNews,

        deleteAdminNews,


        // Constants and errors

        COLLECTIONS,

        ALLOWED_COLLECTIONS,

        EVENTS,

        SOLE_ADMIN_EMAIL,

        AdminFirebaseError

    });


    /* =====================================================
       23. GLOBAL REGISTRATION
    ===================================================== */

    if (window.AdminFirebase) {

        console.warn(

            "[AdminFirebase] Existing AdminFirebase instance detected. Skipping duplicate registration."

        );

        return;

    }


    window.AdminFirebase = AdminFirebase;


    console.info(

        "[AdminFirebase] Admin Firebase bridge loaded."

    );


})(window);
