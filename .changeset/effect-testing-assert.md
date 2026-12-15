---
"effect": minor
"@effect/doctest": patch
"@effect/vitest": minor
---

Add `Assert` to `effect/testing` and `@effect/vitest` with structured failures and redacted diffs for tests and doctests.

### Breaking changes

- `@effect/vitest/utils` and `TestSchema` now report `Assert.AssertionError`. Check its structured fields if you previously matched Node or Vitest error messages. Deep strict comparisons retain Node's rules and use the operators `"equals"` and `"notEquals"`.
- Option, Result and Exit helpers use Effect equality. Use `deepStrictEqual` on the whole value for Node comparisons. Await promises before comparing their results with `assertEquals`.
- `assertMatch` searches from index zero without changing `lastIndex`. Use `RegExp.test` directly for stateful matching.
