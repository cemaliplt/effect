/**
 * Compatibility helpers for existing `@effect/vitest` tests. The assertion
 * helpers delegate to `Assert`. Option, Result and Exit payloads use Effect
 * equality. The deep equality helpers retain Node's comparison rules.
 *
 * @stability unstable
 * @since 4.0.0
 */
import type * as Cause from "effect/Cause"
import type * as Exit from "effect/Exit"
import type * as Option from "effect/Option"
import type * as Result from "effect/Result"
import * as Assert from "effect/testing/Assert"
import { isDeepStrictEqual } from "node:util"

// ----------------------------
// Primitives
// ----------------------------

/**
 * Fails the current test with the provided error message.
 *
 * @deprecated Use `Assert.fail` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const fail: (message: string) => void = Assert.fail

/**
 * Asserts that `actual` is deeply strictly equal to `expected` using Node's deep strict comparison rules.
 *
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const deepStrictEqual = Assert.helper(
  <A>(actual: A, expected: A, message?: string, ..._: Array<never>) =>
    Assert.equals(actual, expected, { equivalence: isDeepStrictEqual, message })
)

/**
 * Asserts that `actual` is not deeply strictly equal to `expected` using Node's deep strict comparison rules.
 *
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const notDeepStrictEqual = Assert.helper(
  <A>(actual: A, expected: A, message?: string, ..._: Array<never>) =>
    Assert.notEquals(actual, expected, { equivalence: isDeepStrictEqual, message })
)

/**
 * Asserts that `actual` is strictly equal to `expected` using `Object.is`.
 *
 * @deprecated Use `Assert.strictEquals` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const strictEqual: <A>(actual: A, expected: A, message?: string, ...rest: Array<never>) => void =
  Assert.strictEquals

/**
 * Asserts that `actual` is equal to `expected` using the `Equal.equals` trait.
 *
 * @deprecated Use `Assert.equals` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertEquals: <A>(actual: A, expected: A, message?: string, ...rest: Array<never>) => void = Assert.equals

/**
 * Asserts that `thunk` does not throw an error.
 *
 * @deprecated Use `Assert.doesNotThrow` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const doesNotThrow = Assert.helper((thunk: () => void, message?: string, ..._: Array<never>) => {
  Assert.doesNotThrow(() => {
    thunk()
  }, message)
})

// ----------------------------
// Derived
// ----------------------------

/**
 * Asserts that `value` is an instance of `constructor`.
 *
 * @deprecated Use `Assert.instanceOf` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertInstanceOf: <C extends abstract new(...args: any) => any>(
  value: unknown,
  constructor: C,
  message?: string,
  ...rest: Array<never>
) => asserts value is InstanceType<C> = Assert.instanceOf

/**
 * Asserts that `self` is `true`.
 *
 * @deprecated Use `Assert.isTrue` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertTrue: (self: unknown, message?: string, ...rest: Array<never>) => asserts self = Assert.isTrue

/**
 * Asserts that `self` is `false`.
 *
 * @deprecated Use `Assert.isFalse` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertFalse: (self: boolean, message?: string, ...rest: Array<never>) => void = Assert.isFalse

/**
 * Asserts that `actual` includes `expected`.
 *
 * @deprecated Use `Assert.includes` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertInclude = Assert.helper((actual: string | undefined, expected: string, ..._: Array<never>) => {
  Assert.defined(actual)
  Assert.includes(actual, expected)
})

/**
 * Asserts that `actual` matches `regExp`, searching from index zero without changing `lastIndex`.
 *
 * @deprecated Use `Assert.match` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertMatch = Assert.helper((actual: string, regExp: RegExp, ..._: Array<never>) => {
  Assert.match(actual, regExp)
})

type ExpectedError = Error | ((u: unknown) => undefined)

// An expected Error instance historically compared by Node deep equality,
// including its message, cause and enumerable fields.
const validator = (expected: ExpectedError | undefined) => (actual: unknown): void => {
  if (typeof expected === "function") return expected(actual)
  if (expected !== undefined) deepStrictEqual(actual, expected)
}

/**
 * Asserts that `thunk` throws, optionally checking the thrown value against an expected `Error` or validation function.
 *
 * @deprecated Use `Assert.throws` from `@effect/vitest` with an error class, instance or validator.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const throws = Assert.helper((thunk: () => void, error?: ExpectedError, ..._: Array<never>) => {
  Assert.throws(thunk, validator(error))
})

/**
 * Asserts that `thunk` throws or returns a rejected promise, optionally checking the failure value against an expected `Error` or validation function.
 *
 * @deprecated Use `Assert.rejects` for rejections or `Assert.throws` for synchronous throws.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const throwsAsync = Assert.helper(
  async (thunk: () => Promise<void>, error?: ExpectedError, ..._: Array<never>) => {
    // Validate the reason without returning it from an async function. Returning
    // a thenable here would run it and potentially replace the original failure.
    try {
      await thunk()
    } catch (reason) {
      validator(error)(reason)
      return
    }
    Assert.fail("Expected to throw an error")
  }
)

// ----------------------------
// Option
// ----------------------------

/**
 * Asserts that `option` is `None`.
 *
 * @deprecated Use `Assert.isNone` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertNone: <A>(option: Option.Option<A>, ...rest: Array<never>) => asserts option is Option.None<never> =
  Assert.isNone

/**
 * Asserts that `a` is not `undefined`.
 *
 * @deprecated Use `Assert.defined` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertDefined: <A>(
  a: A | undefined,
  ...rest: Array<never>
) => asserts a is Exclude<A, undefined> = Assert.defined

/**
 * Asserts that `a` is `undefined`.
 *
 * @deprecated Use `Assert.isUndefined` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertUndefined: <A>(
  a: A | undefined,
  ...rest: Array<never>
) => asserts a is undefined = Assert.isUndefined

/**
 * Asserts that `option` is `Some` and contains a value equal to `expected`.
 *
 * @deprecated Use `Assert.some` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertSome: <A>(
  option: Option.Option<A>,
  expected: A,
  ...rest: Array<never>
) => asserts option is Option.Some<A> = Assert.some

// ----------------------------
// Result
// ----------------------------

/**
 * Asserts that `result` is `Success` and contains a value equal to `expected`.
 *
 * @deprecated Use `Assert.success` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertSuccess: <A, E>(
  result: Result.Result<A, E>,
  expected: A,
  ...rest: Array<never>
) => asserts result is Result.Success<A, never> = Assert.success

/**
 * Asserts that `result` is `Failure` and contains an error equal to `expected`.
 *
 * @deprecated Use `Assert.failure` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertFailure: <A, E>(
  result: Result.Result<A, E>,
  expected: E,
  ...rest: Array<never>
) => asserts result is Result.Failure<never, E> = Assert.failure

// ----------------------------
// Exit
// ----------------------------

/**
 * Asserts that `exit` is a failure with a cause equal to `expected`.
 *
 * @deprecated Use `Assert.exitFailure` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertExitFailure: <A, E>(
  exit: Exit.Exit<A, E>,
  expected: Cause.Cause<E>,
  ...rest: Array<never>
) => asserts exit is Exit.Failure<never, E> = Assert.exitFailure

/**
 * Asserts that `exit` is a success with a value equal to `expected`.
 *
 * @deprecated Use `Assert.exitSuccess` from `@effect/vitest`.
 * @stability unstable
 * @category testing
 * @since 4.0.0
 */
export const assertExitSuccess: <A, E>(
  exit: Exit.Exit<A, E>,
  expected: A,
  ...rest: Array<never>
) => asserts exit is Exit.Success<A, never> = Assert.exitSuccess
