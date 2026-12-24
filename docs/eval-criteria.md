# Evaluation Criteria

Acceptance is decided by the Sprint Contract below. Repo-specific review checks live in root `REVIEW.md`.

## Sprint Contract

Agree on "done" before implementing. For a multi-item sprint it lives in `tasks.md` as an h1 block while the sprint is active, and is deleted when the work merges. A single-item sprint has no `tasks.md`; the contract stays in the session.

```markdown
# <sprint title>

status: active

## Scope

- Target files/areas (absolute paths)

## Acceptance criteria

- [ ] <one checkbox per item — concrete and verifiable; never merge items into one vague line>
- [ ] <not "it works" but "case X in `pnpm test` passes">

## Out of scope

- Explicit exclusions — prevents scope creep

## Lint/test command

pnpm typecheck && pnpm lint && pnpm test
```

Without a contract the implementer builds against vague goals and the reviewer has nothing concrete to check.
