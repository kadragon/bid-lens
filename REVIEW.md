# Review Guidance

Repo-specific checks that no test, lint rule or CI job enforces. Report a violation with file:line evidence.

- **Existing tests not weakened:** diff `test/` against the base. Loosened assertions, removed cases or an added `.skip` that only serve to get a green run block the merge. A strengthened assertion or a legitimately updated expectation is fine.
- **Red proof on filter changes:** a rule change in `src/collector/filter.ts` needs a new case in `test/filter.test.ts` that fails without the change. Existing cases stay untouched.
- **Migrations are append-only:** an existing file under `migrations/` must not be modified or deleted. Schema changes go in a new `000N_*.sql`, and the `bids` primary key `(bid_ntce_no, bid_ntce_ord)` stays intact.
- **SQL isolation:** no SQL outside `src/db/repo.ts`. Queries use bound parameters.
