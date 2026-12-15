import { assert, it } from "@effect/vitest"
import * as utils from "@effect/vitest/utils"
import { BigDecimal, Cause, Exit, Option, Result } from "effect"

it("uses Effect equality through the legacy data helpers", () => {
  const actual = BigDecimal.make(10n, 1)
  const expected = BigDecimal.make(1n, 0)
  utils.assertEquals(actual, expected)
  utils.assertSome(Option.some(actual), expected)
  utils.assertSuccess(Result.succeed(actual), expected)
  utils.assertFailure(Result.fail(actual), expected)
  utils.assertExitSuccess(Exit.succeed(actual), expected)
  utils.assertExitFailure(Exit.fail(actual), Cause.fail(expected))
  utils.assertSome(Option.some(-0), 0)
  utils.notDeepStrictEqual(Option.some(-0), Option.some(0))
  assert.throws(() => utils.deepStrictEqual(Option.some(-0), Option.some(0)))
  assert.throws(() => utils.strictEqual(-0, 0))
})

it("observes mutations when checking the same payload again", () => {
  const log = [1]
  const expected = [1]
  const some = Option.some(log)
  utils.assertSome(some, expected)
  log.push(2)
  assert.throws(() => utils.assertSome(some, expected))
  expected.push(2)
  utils.assertSome(some, expected)
})

it("throwsAsync validates a thenable reason without invoking it", async () => {
  let invoked = false
  const reason = {
    // oxlint-disable-next-line unicorn/no-thenable -- the rejection reason must be a thenable
    then() {
      invoked = true
      throw new Error("must not be called")
    }
  }
  let observed: unknown
  await utils.throwsAsync(() => Promise.reject(reason), (error) => {
    observed = error
  })
  assert.strictEqual(observed, reason)
  assert.isFalse(invoked)
})

it("keeps void returns, optional string inputs and exact boolean checks", () => {
  assert.isUndefined(utils.doesNotThrow(() => 1))
  assert.isUndefined(utils.throws(() => {
    throw new Error("expected")
  }))
  const pattern = /abc/g
  pattern.lastIndex = 2
  assert.isUndefined(utils.assertMatch("abc", pattern))
  assert.strictEqual(pattern.lastIndex, 2)
  assert.throws(() => utils.assertInclude(undefined, "abc"))
  assert.throws(() => utils.assertTrue(1))
})

it("compares expected Error instances including their cause and own fields", async () => {
  const make = (code: number) => Object.assign(new TypeError("bad input", { cause: "invalid" }), { code })
  const raise = (): never => {
    throw make(400)
  }
  utils.throws(raise, make(400))
  assert.throws(() => utils.throws(raise, make(401)))
  assert.throws(() => utils.throws(raise, new TypeError("bad input")))
  await utils.throwsAsync(raise, make(400))
  await utils.throwsAsync(() => Promise.reject(make(400)), make(400))
  const failure = await utils.throwsAsync(() => Promise.reject(make(400)), make(401)).catch((error) => error)
  assert.instanceOf(failure, Error)
  assert.propertyVal(failure, "_tag", "AssertionError")
})

it("passes the original error to validators and propagates validator failures", async () => {
  const original = new Error("original")
  const raise = (): never => {
    throw original
  }
  const check = (error: unknown) => {
    assert.strictEqual(error, original)
  }
  utils.throws(raise, (error) => {
    check(error)
  })
  await utils.throwsAsync(raise, (error) => {
    check(error)
  })
  const rejected = new Error("validator failed")
  const reject = (): never => {
    throw rejected
  }
  assert.strictEqual(await utils.throwsAsync(raise, reject).catch((error) => error), rejected)
})

it.skipIf("Bun" in globalThis)("keeps the legacy helper caller as the first frame", async () => {
  const check = (error: unknown) => {
    assert.instanceOf(error, Error)
    assert.propertyVal(error, "_tag", "AssertionError")
    assert.include(error.stack?.split("\n")[1] ?? "", "utils.test.ts")
  }
  let caught: unknown
  try {
    utils.assertSome(Option.none<number>(), 1)
  } catch (error) {
    caught = error
  }
  check(caught)
  check(await utils.throwsAsync(() => Promise.resolve()).catch((error) => error))
})
