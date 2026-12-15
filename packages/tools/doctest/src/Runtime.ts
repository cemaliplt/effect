/**
 * @since 4.0.0
 */

// oxlint-disable-next-line effect/no-import-from-barrel-package -- test is only exported from the package root
import { test as vitest } from "@effect/vitest"
import * as Assert from "effect/testing/Assert"

/**
 * Asserts that two values are equal using Effect's equality semantics.
 *
 * @category testing
 * @since 4.0.0
 */
export const assertEquals: <A>(actual: A, expected: A) => void = Assert.equals

/**
 * Registers a documentation snippet as a test.
 *
 * @category testing
 * @since 4.0.0
 */
export const test = (
  name: string,
  run: () => unknown | PromiseLike<unknown>
): void => {
  vitest(name, run)
}
