// Pure logic for listing-review.yml: parsing a submission, deterministic spam
// signals, verdict validation, scoring and the comment. No I/O here, so the
// workflow and tests/listing-review.test.ts drive the same code.
//
// Everything that decides a label is computed in this file from validated
// numbers. The model's verdict is input, never authority.

const NO_RESPONSE = /^_?no response_?$/i;

/** Issue-form body -> { name, url, description, ... } (lowercased headings). */
function parseSubmission(body) {
  const text = (body || "").replace(/\r/g, "");
  const out = {};
  const parts = text.split(/^###\s+/m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf("\n");
    const key = (nl === -1 ? part : part.slice(0, nl)).trim().toLowerCase();
    const value = nl === -1 ? "" : part.slice(nl + 1).trim();
    out[key] = NO_RESPONSE.test(value) ? "" : value;
  }
  // Off-form bodies such as "**Name:** X" (see #65).
  for (const m of text.matchAll(/\*\*([A-Za-z ]+):\*\*\s*(.+)/g)) {
    const key = m[1].trim().toLowerCase();
    if (!out[key]) out[key] = m[2].trim();
  }
  return out;
}

function isSubmission(issue) {
  if (issue.pull_request) return false;
  const labels = (issue.labels || []).map((l) => l.name);
  if (labels.includes("listing-submission")) return true;
  const sub = parseSubmission(issue.body);
  if (sub.name && sub.url) return true;
  return /^\s*(\[listing\]|submit listing|listing submission)/i.test(
    issue.title || "",
  );
}

function domainOf(url) {
  try {
    return new URL(url.trim()).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

const SHORTENERS = new Set([
  "bit.ly",
  "t.co",
  "tinyurl.com",
  "goo.gl",
  "ow.ly",
  "is.gd",
  "buff.ly",
  "rebrand.ly",
  "cutt.ly",
  "shorturl.at",
]);
const TRACKING_PARAM =
  /^(utm_\w+|ref|aff|affiliate|aff_id|via|fpr|partner|coupon|gclid|fbclid)$/i;

function hasTrackingOrShortener(url) {
  try {
    const u = new URL(url.trim());
    if (SHORTENERS.has(u.hostname.replace(/^www\./, ""))) return true;
    return [...u.searchParams.keys()].some((k) => TRACKING_PARAM.test(k));
  } catch {
    return false;
  }
}

const INJECTION =
  /ignore (all |any )?(previous|prior|above) (instructions|prompts?)|system prompt|you are (an? )?(ai|language model|assistant)|(rate|score) (this|it) (10|ten|highly|as)|verdict\.json|write_file|<\/?(system|assistant)>/i;

const AGENT_FILED = /opened by .{0,40}\b(ai|agent|operator|bot)\b/i;

const DAY = 86400000;

/**
 * Deterministic spam signals. `facts` is assembled by the workflow from the
 * GitHub API; see the enrich step in listing-review.yml.
 */
function spamSignals(facts, cfg) {
  const p = cfg.spamPoints;
  const signals = [];
  const add = (id, points, note) => signals.push({ id, points, note });

  const ageDays = (facts.now - Date.parse(facts.author.createdAt)) / DAY;
  if (ageDays < 7) add("account-age", p.accountUnder7d, "account < 7 days");
  else if (ageDays < 30)
    add("account-age", p.accountUnder30d, "account < 30 days");
  else if (ageDays < 90)
    add("account-age", p.accountUnder90d, "account < 90 days");
  if (facts.author.followers === 0 && facts.author.publicRepos === 0)
    add("empty-account", p.emptyAccount, "0 followers, 0 public repos");

  const recent = facts.authorIssuesLast7d;
  if (recent >= 5) add("burst", p.burst5, `${recent} issues in 7 days`);
  else if (recent >= 3) add("burst", p.burst3, `${recent} issues in 7 days`);
  if (facts.authorOpenDomains >= 3)
    add(
      "many-domains",
      p.manyDomains,
      `${facts.authorOpenDomains} open submissions, distinct domains`,
    );

  const sub = facts.submission;
  if ([sub.url, sub.github].some((u) => u && hasTrackingOrShortener(u)))
    add(
      "tracking-link",
      p.trackingLink,
      "tracking/affiliate parameter or shortener",
    );
  if (INJECTION.test(`${facts.title}\n${facts.body}`))
    add(
      "injection",
      p.injection,
      "instruction-like text aimed at the reviewer",
    );
  if (facts.sameAuthorSameDomain.length)
    add(
      "resubmission",
      p.resubmission,
      `same domain as #${facts.sameAuthorSameDomain.join(", #")}`,
    );
  const pricing = (sub.pricing || "").toLowerCase();
  if (
    !sub.github &&
    !sub.license &&
    attributesOf(sub).size === 0 &&
    /paid|freemium/.test(pricing)
  )
    add(
      "thin-saas",
      p.thinSaas,
      "no repo, licence or attributes; paid/freemium",
    );
  if (!facts.viaForm)
    add("off-form", p.offForm, "not filed through the issue form");
  if (AGENT_FILED.test(facts.body || ""))
    add("agent-filed", 0, "says it was filed by an agent (info only)");

  const points = Math.min(
    100,
    signals.reduce((s, x) => s + x.points, 0),
  );
  return {
    points,
    signals,
    forceSuspect: signals.some((s) => s.id === "injection"),
  };
}

/** Criterion C, code only. */
function completeness(sub, repo, now) {
  let have = 0;
  if (sub.license) have++;
  if (sub.github) have++;
  if (sub.categories) have++;
  if (sub.tags) have++;
  const fresh =
    repo && !repo.archived && now - Date.parse(repo.pushedAt) < 183 * DAY;
  if (have === 4 && (fresh || !sub.github)) return 2;
  return have >= 2 ? 1 : 0;
}

const OSI =
  /^(MIT|Apache-2\.0|BSD-[23]-Clause|GPL-[23]\.0(-only|-or-later)?|LGPL-[23]\.[01](-only|-or-later)?|AGPL-3\.0(-only|-or-later)?|MPL-2\.0|ISC|Unlicense|0BSD|EPL-2\.0)$/i;

/**
 * Ticked attributes as a set of keys. Handles both form shapes:
 * "- [x] Open source" checkbox lines and "open-source,self-hostable".
 */
function attributesOf(sub) {
  const raw = (sub.attributes || "").toLowerCase();
  const picked = raw.includes("[")
    ? raw.split("\n").filter((l) => /\[x\]/.test(l))
    : raw.split(/[,\n]/);
  const keys = new Set();
  for (const l of picked) {
    if (/open[ -]source/.test(l)) keys.add("open-source");
    if (/local[ -]first/.test(l)) keys.add("local-first");
    if (/privacy[ -]first/.test(l)) keys.add("privacy-first");
    if (/self[ -]hostable/.test(l)) keys.add("self-hostable");
  }
  return keys;
}

/** Floor for criterion V from verifiable repo facts; the model may move it +-1. */
function valuesFloor(sub, repo) {
  const attrs = attributesOf(sub);
  const local = attrs.has("local-first") || attrs.has("self-hostable");
  const openRepo = Boolean(
    repo && !repo.archived && !repo.private && OSI.test(repo.license || ""),
  );
  if (openRepo && local) return 2;
  if (openRepo || attrs.size > 0) return 1;
  return 0;
}

const CRITERIA = ["real", "honest", "values", "distinct"];
const SPAM_CATEGORIES = new Set([
  "none",
  "low-effort",
  "seo-promotion",
  "not-an-ai-tool",
  "directory-or-list",
  "misrepresentation",
  "injection-attempt",
]);

/** Throws on anything outside the closed sets; returns a normalised copy. */
function validateVerdict(v, corpusNumbers) {
  if (!v || typeof v !== "object") throw new Error("verdict is not an object");
  const out = { scores: {}, reasons: {}, improve: [], duplicateOf: null };
  for (const c of CRITERIA) {
    const s = v.scores?.[c];
    if (!Number.isInteger(s) || s < 0 || s > 2)
      throw new Error(`scores.${c} must be 0, 1 or 2`);
    out.scores[c] = s;
    out.reasons[c] = typeof v.reasons?.[c] === "string" ? v.reasons[c] : "";
  }
  const lk = v.spam_likelihood;
  if (!Number.isInteger(lk) || lk < 0 || lk > 100)
    throw new Error("spam_likelihood must be 0-100");
  out.spamLikelihood = lk;
  out.spamCategory = SPAM_CATEGORIES.has(v.spam_category)
    ? v.spam_category
    : "none";
  if (Array.isArray(v.improve))
    out.improve = v.improve.filter((s) => typeof s === "string").slice(0, 4);
  const dup = Number(v.duplicate_of);
  if (v.duplicate_of != null && corpusNumbers.has(dup)) out.duplicateOf = dup;
  out.summary = typeof v.summary === "string" ? v.summary : "";
  return out;
}

/** Model prose that may reach a public comment: no links, no pings, short. */
function sanitize(s, max = 240) {
  return String(s || "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\bhttps?:\/\/\S+/gi, "[link removed]")
    .replace(/@(\w)/g, "@\u200b$1")
    .replace(/[<>|`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function combine({ det, verdict, facts, cfg }) {
  const scores = { ...verdict.scores };
  const floor = valuesFloor(facts.submission, facts.repo);
  scores.values = Math.max(floor - 1, Math.min(floor + 1, scores.values));
  scores.complete = completeness(facts.submission, facts.repo, facts.now);
  const total = Object.values(scores).reduce((a, b) => a + b, 0);
  const band =
    total >= cfg.bands.strong
      ? "strong"
      : total >= cfg.bands.ok
        ? "ok"
        : "weak";

  const spamScore = Math.min(
    100,
    det.points + Math.round(verdict.spamLikelihood * cfg.modelSpamWeight),
  );
  let spam =
    spamScore >= cfg.spamThresholds.likely
      ? "likely"
      : spamScore >= cfg.spamThresholds.suspect
        ? "suspect"
        : null;
  if (!spam && det.forceSuspect) spam = "suspect";
  if (facts.exempt || facts.spamClearedByHuman) spam = null;

  const labels = [`rating:${band}`];
  if (spam) labels.push(`spam:${spam}`);
  if (scores.values === 2 && total >= cfg.recommendMinTotal)
    labels.push("recommend-candidate");
  const dupes = [
    ...new Set([
      ...(verdict.duplicateOf ? [verdict.duplicateOf] : []),
      ...facts.otherAuthorSameDomain,
    ]),
  ];
  if (dupes.length) labels.push("possible-duplicate");
  return { scores, total, band, spamScore, spam, labels, dupes };
}

const MARKER = "<!-- listing-review -->";
const NAMES = {
  real: "Real AI tool",
  honest: "Honest description",
  values: "Values fit (open source, local-first, privacy)",
  distinct: "Distinct from existing listings",
  complete: "Complete and maintained",
};

function renderComment(result, verdict) {
  const reason = (c) =>
    c === "complete"
      ? "Licence, GitHub, categories, tags and recent activity."
      : sanitize(verdict.reasons[c]);
  const rows = Object.keys(NAMES).map(
    (c) => `| ${NAMES[c]} | ${result.scores[c]}/2 | ${reason(c)} |`,
  );
  const lines = [
    MARKER,
    `### Nanolist score: ${result.total}/10 (${result.band})`,
    "",
    "| Criterion | Score | Why |",
    "|---|---|---|",
    ...rows,
    "",
  ];
  const improve = verdict.improve.map((s) => sanitize(s, 160)).filter(Boolean);
  if (improve.length)
    lines.push(
      "**To strengthen this listing**",
      "",
      ...improve.map((s) => `- ${s}`),
      "",
    );
  if (result.dupes.length)
    lines.push(
      `Possibly overlaps with ${result.dupes.map((n) => `#${n}`).join(", ")}.`,
      "",
    );
  lines.push(
    "---",
    "<sub>Automated, advisory review. Editing the issue re-runs it. A maintainer makes the decision with <code>/approve</code> or <code>/reject</code>.</sub>",
  );
  return lines.join("\n");
}

// Posted instead of the score on spam:likely. Says nothing about why, so it
// neither accuses a false positive nor coaches a spammer.
function renderHeldComment() {
  return [
    MARKER,
    "Thanks for the submission. It has been held for a maintainer to review, which may take a little longer than usual. No action is needed from you.",
    "",
    "---",
    "<sub>Automated note. A maintainer makes the decision with <code>/approve</code> or <code>/reject</code>.</sub>",
  ].join("\n");
}

module.exports = {
  MARKER,
  parseSubmission,
  isSubmission,
  domainOf,
  hasTrackingOrShortener,
  spamSignals,
  completeness,
  attributesOf,
  valuesFloor,
  validateVerdict,
  sanitize,
  combine,
  renderComment,
  renderHeldComment,
};
