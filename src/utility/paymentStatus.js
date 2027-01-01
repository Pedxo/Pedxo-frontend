/*
 * ============================================================
 * PAYMENT FREQUENCY HELPERS
 * ============================================================
 *
 * Supported values:
 *
 * weekly
 * biweekly
 * monthly
 *
 * This accepts:
 *
 * "weekly"
 * "Weekly"
 * "bi-weekly"
 * "Bi-weekly"
 * "bi weekly"
 * "BIWEEKLY"
 */

export const normalizePaymentFrequency = (frequency) => {
  const normalized = String(frequency || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]/g, "");

  switch (normalized) {
    case "weekly":
      return "weekly";

    case "biweekly":
      return "biweekly";

    case "monthly":
      return "monthly";

    default:
      return "";
  }
};


/*
 * ============================================================
 * CALCULATE NEXT PAYMENT DATE
 * ============================================================
 */

export const calculateNextPaymentDate = (startDate, frequency) => {
  if (!startDate) return null;

  const normalizedFrequency = normalizePaymentFrequency(frequency);

  const date = new Date(startDate);

  if (Number.isNaN(date.getTime())) {
    return null;
  }

  switch (normalizedFrequency) {
    case "weekly":
      date.setDate(date.getDate() + 7);
      break;

    case "biweekly":
      date.setDate(date.getDate() + 14);
      break;

    case "monthly":
      date.setMonth(date.getMonth() + 1);
      break;

    default:
      return null;
  }

  return date;
};


/*
 * ============================================================
 * GET LAST SUCCESSFUL PAYMENT
 * ============================================================
 */

export const getLastSuccessfulPayment = (
  emp,
  transactions = []
) => {
  if (
    !emp?.contractId ||
    !emp?.talentAssignedId
  ) {
    return null;
  }

  const key =
    `${emp.contractId}_${emp.talentAssignedId}`;

  const empPayments = transactions.filter((trx) => {
    return (
      trx.type === "payout" &&
      String(trx.status || "").toLowerCase() === "successful" &&
      trx.ini_reference?.startsWith(`PAY-${key}-`)
    );
  });

  if (!empPayments.length) {
    return null;
  }

  const validDates = empPayments
    .map((trx) =>
      new Date(trx.created_at)
    )
    .filter(
      (date) =>
        !Number.isNaN(date.getTime())
    );

  if (!validDates.length) {
    return null;
  }

  return new Date(
    Math.max(
      ...validDates.map(
        (date) => date.getTime()
      )
    )
  );
};


/*
 * ============================================================
 * PAYMENT STATUS
 * ============================================================
 */

export const getPaymentStatus = (
  emp,
  transactions = []
) => {
  if (!emp?.paymentRate) {
    return "due";
  }

  const frequency =
    normalizePaymentFrequency(
      emp.paymentFrequency
    );

  /*
   * Do not silently treat an invalid frequency
   * as paid.
   */
  if (!frequency) {
    console.warn(
      "Invalid payment frequency:",
      emp.paymentFrequency,
      {
        employee: emp.fullName,
        contractId: emp.contractId,
        talentAssignedId: emp.talentAssignedId,
      }
    );

    return "due";
  }

  const lastPayment =
    getLastSuccessfulPayment(
      emp,
      transactions
    );

  /*
   * No successful payment means this employee
   * needs payment.
   */
  if (!lastPayment) {
    return "due";
  }

  const nextPaymentDate =
    calculateNextPaymentDate(
      lastPayment,
      frequency
    );

  if (!nextPaymentDate) {
    return "due";
  }

  return new Date() >= nextPaymentDate
    ? "due"
    : "paid";
};