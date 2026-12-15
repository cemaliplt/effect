import * as utils from "@effect/vitest/utils"
import { Exit, Option, Result } from "effect"
import { expect, test } from "tstyche"

test("legacy assertions retain their original narrowing signatures", () => {
  const some: Option.Option<number> = Option.some(1)
  utils.assertSome(some, 1)
  expect(some).type.toBe<Option.Some<number>>()
  const none: Option.Option<number> = Option.none()
  utils.assertNone(none)
  expect(none).type.toBe<Option.None<never>>()
  const success: Result.Result<number, string> = Result.succeed(1)
  utils.assertSuccess(success, 1)
  expect(success).type.toBe<Result.Success<number, never>>()
  const failure: Result.Result<number, string> = Result.fail("error")
  utils.assertFailure(failure, "error")
  expect(failure).type.toBe<Result.Failure<never, string>>()
  const exit: Exit.Exit<number, string> = Exit.succeed(1)
  utils.assertExitSuccess(exit, 1)
  expect(exit).type.toBe<Exit.Success<number, never>>()
  const value: unknown = "hello"
  utils.assertTrue(typeof value === "string")
  expect(value).type.toBe<string>()
})

test("legacy exception helpers accept Error instances and keep void returns", () => {
  expect(utils.throws(() => {}, new Error())).type.toBe<void>()
  expect(utils.throwsAsync(() => Promise.resolve(), new Error())).type.toBe<Promise<void>>()
  expect(utils.assertMatch("abc", /a/)).type.toBe<void>()
  expect(utils.doesNotThrow(() => 1)).type.toBe<void>()
})
