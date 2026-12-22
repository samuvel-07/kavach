'use strict';

/**
 * Dynamic Date & Dataset Coverage Reference for NL-to-SQL / Structured Planner.
 * Fixes Stage 00 defect where explicit years like "in 2025" were incorrectly
 * mapped to the current year range.
 */
function getDateContext(dateRange = null) {
  const now = new Date();
  const currentYear = now.getUTCFullYear();
  const today = now.toISOString().split('T')[0];

  const yesterday = new Date(now);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const yesterdayStr = yesterday.toISOString().split('T')[0];

  const weekStart = new Date(now);
  const dayOfWeek = now.getUTCDay() || 7;
  weekStart.setUTCDate(now.getUTCDate() - dayOfWeek + 1);
  const weekStartStr = weekStart.toISOString().split('T')[0];

  const monthStart = `${currentYear}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`;
  const yearStart = `${currentYear}-01-01`;

  const last7 = new Date(now);
  last7.setUTCDate(last7.getUTCDate() - 7);
  const last7Str = last7.toISOString().split('T')[0];

  const last30 = new Date(now);
  last30.setUTCDate(last30.getUTCDate() - 30);
  const last30Str = last30.toISOString().split('T')[0];

  const coverageLine = dateRange && dateRange.min && dateRange.max
    ? `- Dataset coverage: ${dateRange.min} to ${dateRange.max} (records outside this window will return 0 rows)`
    : '- Dataset coverage: use explicit dates from the question without inventing future records';

  return `
CURRENT DATE & DATASET COVERAGE (use exact literal YYYY-MM-DD strings):
- Today's date: ${today}
- Current year: ${currentYear}
- Yesterday: ${yesterdayStr}
- This week (from Monday): ${weekStartStr} to ${today}
- This month: ${monthStart} to ${today}
- This year (${currentYear}): ${yearStart} to ${today}
- Last 7 days: ${last7Str} to ${today}
- Last 30 days: ${last30Str} to ${today}
${coverageLine}

DATE RULES:
- When the user specifies an explicit calendar year YYYY (e.g. "in 2023", "in 2024", "in 2025", "in 2026"), ALWAYS use CrimeRegisteredDate BETWEEN 'YYYY-01-01' AND 'YYYY-12-31' for that exact year.
- When the user says "this year" (without naming a year), use CrimeRegisteredDate >= '${yearStart}' AND CrimeRegisteredDate <= '${today}'.
- When the user says "last year", use CrimeRegisteredDate BETWEEN '${currentYear - 1}-01-01' AND '${currentYear - 1}-12-31'.
- When the user says "today" -> use CrimeRegisteredDate = '${today}'.
- When the user says "yesterday" -> use CrimeRegisteredDate = '${yesterdayStr}'.
- When the user says "this week" -> use CrimeRegisteredDate >= '${weekStartStr}' AND CrimeRegisteredDate <= '${today}'.
- When the user says "this month" -> use CrimeRegisteredDate >= '${monthStart}' AND CrimeRegisteredDate <= '${today}'.
- When the user says "last 7 days" or "past week" -> use CrimeRegisteredDate >= '${last7Str}' AND CrimeRegisteredDate <= '${today}'.
- When the user says "last 30 days" or "past month" -> use CrimeRegisteredDate >= '${last30Str}' AND CrimeRegisteredDate <= '${today}'.
- NEVER map an explicit past year like 2024 or 2025 to the current year.
`.trim();
}

module.exports = { getDateContext };
