import * as utils from "@effect/vitest/utils"
import { SchemaIssue } from "effect"
import * as Assert from "effect/testing/Assert"

export {
  assertEquals,
  assertExitFailure,
  assertExitSuccess,
  assertFailure,
  assertFalse,
  assertInclude,
  assertInstanceOf,
  assertMatch,
  assertNone,
  assertSome,
  assertSuccess,
  assertTrue,
  deepStrictEqual,
  doesNotThrow,
  fail,
  notDeepStrictEqual,
  strictEqual,
  throwsAsync
} from "@effect/vitest/utils"

export const assertCauseFail: typeof Assert.causeFail = Assert.causeFail

export function assertSchemaIssueError(
  self: unknown,
  expectedIssueMessage: string,
  ..._: Array<never>
): asserts self is Error & { readonly cause: SchemaIssue.Issue } {
  utils.assertInstanceOf(self, Error)
  utils.strictEqual(self.message, "Schema validation failed")
  utils.assertTrue(SchemaIssue.isIssue(self.cause))
  utils.strictEqual(SchemaIssue.defaultFormatter(self.cause), expectedIssueMessage)
}

// Internal tests also accept an exact error message.
export const throws = Assert.helper((
  thunk: () => void,
  error?: string | Error | ((u: unknown) => undefined),
  ..._: Array<never>
) => {
  if (typeof error === "string") Assert.throws(thunk, Error, error)
  else utils.throws(thunk, error)
})
