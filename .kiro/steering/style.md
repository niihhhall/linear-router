# Style

- Never use an en dash (U+2013) or an em dash (U+2014) anywhere: docs, code, comments, strings, commits, PRs, Linear comments written by the router. Use a comma, colon, period, parentheses or a plain hyphen.
- Text the router writes into Linear (sync comments, notes) passes `cleanDashes()` in `src/domain/text.ts`, then `assertNoDashes()`. Test: `tests/unit/text.test.ts` (from T01).
- Text copied from the operator's own issues is copied as is. The router does not rewrite his content. One exception (operator, 2026-12-03): links to Linear issues of the source workspace are pointed at the copies in the other workspace, or become the plain identifier when there is no copy (`src/domain/issue-links.ts`).
- CI runs `scripts/check-dashes.ts` over all tracked text files. Do not weaken this rule.
- Chat replies to the operator: plain words, short sentences, answer first, "Weak points" at the end of long replies.
