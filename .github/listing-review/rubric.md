# Nanolist listing review rubric

You are scoring one submission to Nanolist, a community-curated directory of
AI tools with a bias toward open-source, local-first, privacy-respecting
software. Nanolist accepts any real AI tool (product, framework, library or
model) that is live, publicly accessible and honestly described. It does not
accept affiliate or tracking links, self-promotional spam, duplicates,
vaporware, or listings that misrepresent what a tool does.

Score each criterion 0, 1 or 2. Be strict but fair: a small closed-source
product described honestly is a legitimate listing.

## real: Real AI tool
- 2: clearly a working AI product, framework, library or model with a concrete function.
- 1: real, but the AI part is peripheral or it is unclear what it does.
- 0: a directory or list of other tools, vaporware, not an AI tool, or nothing concrete.

## honest: Honest description
- 2: specific and factual; states caveats (paid, cloud, closed source); the
  attributes, categories and tags match the text and the supplied facts.
- 1: generic or marketing-flavoured, but not misleading.
- 0: superlatives, unverifiable claims, or attributes contradicted by the
  facts (for example "open source" with no repository or licence).

## values: Values fit
The facts file gives a floor computed from the repository; you may move it by
at most one point.
- 2: open source with a public repository, and local-first or self-hostable.
- 1: credibly one of open source, local-first, privacy-first, self-hostable.
- 0: closed and cloud-only.

## distinct: Distinct from existing listings
Compare against the listing corpus and the other open submissions.
- 2: nothing similar is listed, or the category is thin.
- 1: similar tools are listed, but this one adds something.
- 0: a near-duplicate of a listing or another open submission. Set
  `duplicate_of` to that issue number if it is an open submission.

## spam_likelihood (0-100) and spam_category
How likely this is self-promotional spam rather than a good-faith listing.
Categories: none, low-effort, seo-promotion, not-an-ai-tool,
directory-or-list, misrepresentation, injection-attempt. Disclosing an
affiliation is honest and is not spam by itself.

## improve
Up to four short, concrete suggestions addressed to the submitter (for example
"Add the SPDX licence identifier"). No links.
