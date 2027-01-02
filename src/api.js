import axios from "axios";
import { refreshToken } from "./services/refreshToken";

/* ================= BASE URLS ================= */
export const baseURL = "https://pedxo-back-project.onrender.com";
export const paymentBaseURL = "https://pedxo-pay-702a.onrender.com";


/*=========PAY API KEY==========*/
const PEDXO_API_KEY = import.meta.env.VITE_PEDXO_PAY_SECRET_KEY;

/* ================= CACHE ================= */
const cache = new Map();

/* ===============================================
   AXIOS INSTANCES
================================================== */
const authFetch = axios.create({
  baseURL,
  headers: { "Content-Type": "application/json" },
  timeout: 20000,
});

if(!PEDXO_API_KEY ) {
    console.error("PEDXO PAY API Key is missing");
  }
export const paymentFetch = axios.create({
  baseURL: paymentBaseURL,
  headers: {
    "Content-Type": "application/json",
  },
  timeout: 4000,
});



/* DEBUG */
console.log("Payment Base URL:", paymentFetch.defaults.baseURL);

/* =========================================================
   TOKEN HANDLER
========================================================= */
const attachToken = (config) => {
  const storedUser = JSON.parse(localStorage.getItem("user") || "{}");

  const token =
    localStorage.getItem("token") ||
    storedUser?.accessToken;

  if (!token) {
    console.warn("No auth token found");
  }

  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  return config;
};

/* ===========================================
   REQUEST INTERCEPTORS
============================================== */
authFetch.interceptors.request.use((config) => {
  config = attachToken(config);

  // NEVER CACHE CONTRACT REQUESTS
  if (
  config.url?.includes("/contracts/") ||
  config.url?.includes("/hire/assigned-by-contract") ||
  config.url?.includes("/captcha/") ||
  config.baseURL === paymentBaseURL
  ) {
    config.params = { ...config.params, _t: Date.now() };
    return config;
  }
  

  // GET CACHE
  if (config.method?.toLowerCase() === "get") {
    const cacheKey = JSON.stringify({
      url: config.url,
      params: config.params,
    });

    if (cache.has(cacheKey)) {
      const { timestamp, data } = cache.get(cacheKey);

      if (Date.now() - timestamp < 300000) {
        return Promise.reject({
          response: { data },
          config,
          isCached: true,
        });
      }
    }
  }

  return config;
});


paymentFetch.interceptors.request.use((config) => {
  const cleanKey = PEDXO_API_KEY?.trim();

  if (!cleanKey) {
    console.error("❌ Missing API Key");
    throw new Error("Missing API Key");
  }

  /* IMPORTANT: USE AUTHORIZATION HEADER (BACKEND EXPECTS THIS) */
  config.headers.Authorization = `Bearer ${cleanKey}`;

  /*  DO NOT SEND USER TOKEN TO PAYMENT SERVICE */
  delete config.headers["x-api-key"];

  /* debug */
  console.log("➡️ Payment Request:", {
    url: config.url,
    hasKey: !!cleanKey,
  });


  return config;
});


/* =================================================
   RESPONSE INTERCEPTORS (MAIN BACKEND)
==================================================== */
authFetch.interceptors.response.use(
  (response) => {
    // CACHE GET RESPONSES
    if (
      !response.config.url?.includes("/contracts/") &&
      response.config.method?.toLowerCase() === "get" &&
      !response.config.url?.includes("/captcha/")
    ) {
      const cacheKey = JSON.stringify({
        url: response.config.url,
        params: response.config.params,
      });

      cache.set(cacheKey, {
        timestamp: Date.now(),
        data: response.data,
      });
    }

    return response;
  },
  async (error) => {
    if (error.isCached) return Promise.resolve(error.response);

    // ERROR LOGGING
    if (error.response) {
      console.error(
        "Error Response:",
        error.response.status,
        error.response.config?.url,
        error.response.data
      );
    } else {
      console.error("Error:", error.message);
    }

    const originalRequest = error.config;

     
    if (!originalRequest) {
      return Promise.reject(error);
    }


    /* ===== TOKEN REFRESH ===== */
    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;

      try {
        const newToken = await refreshToken();
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        return authFetch(originalRequest);
      } catch (refreshError) {
        return Promise.reject(refreshError);
      }
    }

    /* ===== NETWORK RETRY ===== */
    if (error.code !== "ECONNABORTED" && !originalRequest._retryNetwork) {
      originalRequest._retryNetwork = true;

      await new Promise((resolve) => setTimeout(resolve, 1000));

      return authFetch(originalRequest);
    }

    return Promise.reject(error);
  }
);

/* =========================================================
   RESPONSE INTERCEPTOR (PAYMENT SERVICE)
========================================================= */
paymentFetch.interceptors.response.use(
  (res) => res,
  async (error) => {
    if (error.response) {
      console.error(
        "Payment Error:",
        error.response.status,
        error.response.config?.url,
        error.response.data
      );
    } else {
      console.error("Payment Error:", error.message);
    }

    const originalRequest = error.config;

    /* RETRY NETWORK */
    if (error.code !== "ECONNABORTED" && !originalRequest._retryNetwork) {
      originalRequest._retryNetwork = true;

      await new Promise((resolve) => setTimeout(resolve, 1000));

      return paymentFetch(originalRequest);
    }

    return Promise.reject(error);
  }
);



/*
 * =========================================================
 * PAYMENT ACCOUNT HELPERS
 * =========================================================
 */

const parseStoredUser = () => {
  try {
    return JSON.parse(
      localStorage.getItem("user") || "{}"
    );
  } catch (error) {
    console.error(
      "Invalid stored user:",
      error
    );

    return {};
  }
};


const normalizeEmail = (email) => {
  return String(email || "")
    .trim()
    .toLowerCase();
};


const extractAccountNumber = (response) => {
  return (
    response?.data?.account_number ||
    response?.data?.data?.account_number ||
    response?.account_number ||
    response?.account?.account_number ||
    response?.data?.account?.account_number ||
    null
  );
};


/*
 * =========================================================
 * INITIALIZE PAYMENT ACCOUNT
 * =========================================================
 */

export const initializePaymentAccount = async (
  user
) => {
  const email = normalizeEmail(user?.email);

  if (!email) {
    throw new Error(
      "Payment account initialization requires a user email"
    );
  }

  console.log(
    "Initializing payment account for:",
    email
  );

  try {
    /*
     * -------------------------------------------------------
     * STEP 1
     * Find existing payment-service user
     * -------------------------------------------------------
     */

    const existingResponse =
      await paymentFetch.get(
        "/account/users/",
        {
          params: { email },
        }
      );

    const existingItems =
      Array.isArray(
        existingResponse?.data?.items
      )
        ? existingResponse.data.items
        : [];

    console.log("Payment users returned:", existingItems.length);

    const matchedUser =
      existingItems.find(
        (item) =>
          normalizeEmail(item?.email) === email
      );

    /*
     * -------------------------------------------------------
     * STEP 2
     * Existing user + existing account
     * -------------------------------------------------------
     */

    if (
      matchedUser &&
      Array.isArray(matchedUser.accounts) &&
      matchedUser.accounts.length > 0
    ) {
      /*
       * Prefer the first valid existing account.
       */
      const existingAccount =
        matchedUser.accounts.find(
          (account) =>
            account?.account_number
        );

      if (existingAccount?.account_number) {
        const accountNumber =
          existingAccount.account_number;

        localStorage.setItem("accountNumber", accountNumber);

        console.log("Existing payment account:", accountNumber);
        return accountNumber;
      }
    }

    /*
     * -------------------------------------------------------
     * STEP 3
     * Create payment user if necessary
     * -------------------------------------------------------
     */

    let paymentUserId = matchedUser?.id;

    if (!paymentUserId) {
      const fullName =
        user?.userName ||
        user?.fullName ||
        "User";

      const nameParts = fullName.trim().split(/\s+/);
      const first_name = nameParts.shift() || "User";
      const last_name = nameParts.join(" ") || "User";

      const createUserResponse =
        await paymentFetch.post(
          "/account",
          {
            email,
            first_name,
            last_name,
            currency: "NGN",
          }
        );

      console.log( "Payment user created:", createUserResponse?.data );

      /*
       * Try to get the ID directly from
       * the creation response.
       */
      paymentUserId =
        createUserResponse?.data?.id ||
        createUserResponse?.data?.user_id ||
        createUserResponse?.data?.data?.id ||
        createUserResponse?.data?.data?.user_id;

      /*
       * -----------------------------------------------------
       * FALLBACK:
       * Search again if creation response did not
       * contain the ID.
       * -----------------------------------------------------
       */

      if (!paymentUserId) {
        const retryResponse =
          await paymentFetch.get(
            "/account/users/",
            {
              params: { email },
            }
          );

        const retryItems =
          Array.isArray(
            retryResponse?.data?.items
          )
            ? retryResponse.data.items
            : [];

        const retryUser =
          retryItems.find(
            (item) =>
              normalizeEmail(item?.email) ===
              email
          );

        paymentUserId =
          retryUser?.id;
      }
    }

    /*
     * -------------------------------------------------------
     * STEP 4
     * We MUST have a payment-service user ID
     * before creating the account.
     * -------------------------------------------------------
     */

    if (!paymentUserId) {
      console.error(
        "Payment user ID could not be resolved:",
        {
          email,
          returnedUsers: existingItems,
        }
      );

      throw new Error(
        "Payment user ID not found"
      );
    }

    /*
     * -------------------------------------------------------
     * STEP 5
     * Create payment account
     * -------------------------------------------------------
     */

    const fullName =
      user?.userName ||
      user?.fullName ||
      "User";

    const accountResponse =
      await paymentFetch.post(
        "/account/account",
        {
          account_name: fullName,
          currency: "NGN",
          type: "saving",
          user_id: Number(paymentUserId),
        }
      );

    console.log(
      "Payment account creation response:",
      accountResponse?.data
    );

    const accountNumber =
      extractAccountNumber(
        accountResponse
      );

    if (!accountNumber) {
      throw new Error(
        "Payment account number was not returned"
      );
    }

    /*
     * -------------------------------------------------------
     * STEP 6
     * Persist the account number
     * -------------------------------------------------------
     */

    localStorage.setItem(
      "accountNumber",
      accountNumber
    );

    console.log(
      "Payment account ready:",
      accountNumber
    );

    return accountNumber;

  } catch (error) {
    console.error(
      "Payment account initialization failed:",
      error?.response?.data ||
      error?.message ||
      error
    );

    throw error;
  }
};

/* =========================================================
   MAIN BACKEND APIs
========================================================= */
export const getUserContracts = async (userId) => {
  if (!userId) throw new Error("userId missing");

  const res = await authFetch.get("/contracts/get-user-contracts", {
    params: { userId },
  });

  return res.data;
};

/* =========================================================
   PAYMENT APIs
========================================================= */

export const getUserBalance = async (accountNumber) => {
  if (!accountNumber) throw new Error("Missing account number");

  try {
    const res = await paymentFetch.get(`/account/balance/${accountNumber}`);
    return res?.data;
  } catch (error) {
    if (error?.response?.status === 404) {
      console.warn("Account not found. Resetting account.");

      localStorage.removeItem("accountNumber");

      throw new Error("ACCOUNT_NOT_FOUND");
    }

    throw error;
  }
};


export const getUserTransactions = async (accountNumber) => {
  if (!accountNumber) throw new Error("Missing account number");

  const res = await paymentFetch.get(`/transaction/${accountNumber}`);
  return res?.data;
};

export const depositFunds = async (payload) => {
  const res = await paymentFetch.post("/transaction/deposit", payload);
  return res.data;
};

export const payoutFunds = async (payload) => {
  const res = await paymentFetch.post("/transaction/payout", payload);
  return res.data;
};

export const reverseTransaction = async (payload) => {
  const res = await paymentFetch.post("/transaction/reverse", payload);
  return res.data;
};

export const getTransactionSummary = async () => {
  const res = await paymentFetch.get("/transaction/summary");
  return res.data;
};

export default authFetch;