import { assert, describe, it } from "@effect/vitest"
import {
  BigDecimal,
  Cause,
  Chunk,
  Config,
  Context,
  Data,
  DateTime,
  Duration,
  Effect,
  Equal,
  Equivalence,
  Exit,
  Fiber,
  Hash,
  HashMap,
  Option,
  Order,
  Predicate,
  Redactable,
  Redacted,
  Result,
  Schema,
  SchemaIssue
} from "effect"
import { Command } from "effect/cli"
import { Assert } from "effect/testing"

class Person extends Data.Class<{ readonly id: number; readonly name: string }> {}

class CustomError extends Error {
  readonly code: number
  constructor(message: string, code = 500) {
    super(message)
    this.name = "CustomError"
    this.code = code
  }
}

class SecretBox {
  readonly raw: string
  constructor(raw: string) {
    this.raw = raw
  }
  [Redactable.symbolRedactable]() {
    return `${this.raw.slice(0, 2)}***`
  }
}

/** Equal by `id` only, hashing the whole value: an `Equal` that breaks the hash law. */
class BadHash implements Equal.Equal {
  readonly id: number
  readonly salt: number
  constructor(id: number, salt: number) {
    this.id = id
    this.salt = salt
  }
  [Equal.symbol](that: unknown): boolean {
    return that instanceof BadHash && that.id === this.id
  }
  [Hash.symbol](): number {
    return Hash.number(this.id * 31 + this.salt)
  }
}

const catchAssertion = (f: () => void): Assert.AssertionError => {
  let caught: unknown
  try {
    f()
  } catch (err) {
    caught = err
  }
  assert.instanceOf(caught, Assert.AssertionError, "expected an AssertionError to be thrown")
  return caught
}

/** The line of this file a stack starts at. */
const lineOf = (error: { readonly stack?: string | undefined }): number =>
  Number(error.stack?.match(/Assert\.test\.ts:(\d+):/)?.[1] ?? 0)

const assertHelperCheck = Assert.helper((actual: number, expected: number) => {
  Assert.equals(actual, expected)
})

const nestedHelperOuter = Assert.helper((actual: number, expected: number) => {
  assertHelperCheck(actual, expected)
})

describe("Assert", () => {
  // ---------------------------------------------------------------------------
  // The failure: Assert.AssertionError
  // ---------------------------------------------------------------------------

  describe("failures", () => {
    it("writes label, expectation and note into the message", () => {
      const message = (f: () => void): string => catchAssertion(f).message
      assert.strictEqual(message(() => Assert.equals(1, 2)), "equals: expected 2, got 1")
      assert.strictEqual(message(() => Assert.equals(1, 2, "count")), "count: expected 2, got 1")
      assert.strictEqual(message(() => Assert.greaterThan(1, 5)), "greaterThan: expected a value greater than 5, got 1")
      assert.strictEqual(message(() => Assert.defined(undefined)), "defined: expected a defined value, got undefined")
      assert.strictEqual(message(() => Assert.fail()), "fail failed")
      assert.strictEqual(message(() => Assert.fail("forced")), "forced")
      assert.strictEqual(message(() => Assert.fail("oops", { expected: 42 })), "oops: expected 42")
      assert.strictEqual(
        message(() => Assert.strictEquals({ a: 1 }, { a: 1 })),
        `strictEquals: expected {"a":1}, got {"a":1} (the values are equal but not the same reference)`
      )
    })

    it("never writes a Redacted or Redactable value into the message", () => {
      const err = catchAssertion(() => {
        Assert.equals(
          { token: Redacted.make("top-secret-api-key"), box: new SecretBox("hidden-token-999") },
          { token: Redacted.make("other-secret-value"), box: new SecretBox("other-token-111") }
        )
      })
      for (const secret of ["top-secret-api-key", "other-secret-value", "hidden-token-999", "other-token-111"]) {
        assert.notInclude(err.message, secret)
        assert.notInclude(JSON.stringify(err), secret)
        assert.notInclude(JSON.stringify(Schema.encodeSync(Assert.AssertionError)(err)), secret)
      }
      assert.include(err.message, "<redacted>")
    })

    it("keeps recursive mismatch details inside the redaction boundary", () => {
      const actual = { box: new SecretBox("hidden-actual") }
      const error = catchAssertion(() => Assert.matchesObject(actual, { box: { raw: "wrong" } }))
      assert.notInclude(error.message, "hidden-actual")
      assert.strictEqual(error.actual, actual)
    })

    it.effect("helper preserves sibling reasons and annotations when moving an assertion", () =>
      Effect.gen(function*() {
        class RequestId extends Context.Service<RequestId, string>()("RequestId") {}
        const error = catchAssertion(() => Assert.fail("inner"))
        const cause = Cause.combine(
          Cause.fail("other"),
          Cause.annotate(Cause.die(error), Context.make(RequestId, "id"))
        )
        const helper = Assert.helper(() => Effect.suspend(() => Effect.failCause(cause)))
        const exit = yield* Effect.exit(helper())
        if (Exit.isSuccess(exit)) return assert.fail("expected failure")
        const [failure, defect] = exit.cause.reasons
        assert.strictEqual(failure, cause.reasons[0])
        if (!Cause.isDieReason(defect)) return assert.fail("expected defect")
        assert.instanceOf(defect.defect, Assert.AssertionError)
        assert.notStrictEqual(defect.defect, error)
        assert.strictEqual(Context.getOrUndefined(Cause.reasonAnnotations(defect), RequestId), "id")
      }))

    it.effect("helper relocates typed failures and direct failed Exits", () =>
      Effect.gen(function*() {
        const error = catchAssertion(() => Assert.fail("inner"))
        const fail = Assert.helper(function check(value: Assert.AssertionError) {
          return Exit.fail(value)
        })
        assert.strictEqual(fail.name, "check")
        assert.strictEqual(fail.length, 1)
        const suspended = Assert.helper(() => Effect.suspend(() => Effect.fail(error)))
        for (const exit of [fail(error), yield* Effect.exit(suspended())]) {
          if (!Exit.isFailure(exit)) return assert.fail("expected failure")
          const reason = exit.cause.reasons[0]
          if (!Cause.isFailReason(reason)) return assert.fail("expected typed failure")
          assert.instanceOf(reason.error, Assert.AssertionError)
          assert.notStrictEqual(reason.error, error)
          assert.strictEqual(reason.error.message, error.message)
        }
        const die = Assert.helper(() => Effect.die(error))
        const defect = die()
        if (!Exit.isExit(defect) || !Exit.isFailure(defect)) return assert.fail("expected failed Exit")
        const reason = defect.cause.reasons[0]
        if (!Cause.isDieReason(reason)) return assert.fail("expected defect")
        assert.instanceOf(reason.defect, Assert.AssertionError)
        assert.notStrictEqual(reason.defect, error)
        const other = Exit.fail("other")
        assert.strictEqual(Assert.helper(() => other)(), other)
      }))

    it("preserves custom string and symbol properties of helpers", () => {
      const key = Symbol()
      const fn = Object.assign(() => 1, { x: 1, [key]: "kept" })
      const helper = Assert.helper(fn)
      assert.strictEqual(helper.x, 1)
      assert.strictEqual(helper[key], "kept")
    })

    it("names the assertion and keeps the values it compared as they are", () => {
      const actual = { a: 1 }
      const expected = { a: 2 }
      const compared = catchAssertion(() => Assert.equals(actual, expected))
      assert.strictEqual(compared.operator, "equals")
      assert.strictEqual(compared.actual, actual)
      assert.strictEqual(compared.expected, expected)

      // `undefined` is a value that was compared; a unary check compared none
      const withUndefined = catchAssertion(() => Assert.equals(1 as number | undefined, undefined))
      assert.isTrue(Object.hasOwn(withUndefined, "expected"))
      assert.isUndefined(withUndefined.expected)
      const unary = catchAssertion(() => Assert.defined(undefined))
      assert.isTrue(Object.hasOwn(unary, "actual"))
      assert.isFalse(Object.hasOwn(unary, "expected"))
      const forced = catchAssertion(() => Assert.fail("forced failure"))
      assert.isFalse(Object.hasOwn(forced, "actual"))
      assert.isFalse(Object.hasOwn(forced, "expected"))
    })

    it.effect(
      "is raised where the assertion was called, also after an await",
      () =>
        Effect.gen(function*() {
          let callLine = 0
          const thrown = catchAssertion(() => {
            callLine = lineOf(new Error()) + 1
            Assert.equals(1, 2)
          })
          assert.strictEqual(lineOf(thrown), callLine)

          const rejected = yield* Effect.promise(() => {
            callLine = lineOf(new Error()) + 1
            return Assert.rejects(Promise.resolve(1)).then(() => undefined, (e) => e)
          })
          assert.instanceOf(rejected, Assert.AssertionError)
          assert.isTrue((rejected.stack ?? "").startsWith(
            `${rejected.name}: rejects: expected the promise to reject, got 1\n`
          ))
          assert.strictEqual(lineOf(rejected), callLine)
        })
    )

    it("starts the stack at the code that called the assertion, without frames of Assert", () => {
      const firstFrame = (error: { readonly stack?: string | undefined }): string =>
        error.stack?.split("\n").find((line) => /^\s+at /.test(line)) ?? ""
      const failures = [
        catchAssertion(() => Assert.equals(1, 2)),
        catchAssertion(() => Assert.strictEquals(1 as number, 2)),
        catchAssertion(() => Assert.throws(() => 1, TypeError)),
        catchAssertion(() => Assert.present(undefined)),
        catchAssertion(() => {
          Assert.sorted([2, 1])
        }),
        catchAssertion(() => Assert.atLeast(1, 2)),
        catchAssertion(() => Assert.schema(Schema.String, 1)),
        catchAssertion(() => Assert.exitDie(Exit.succeed(1), "defect")),
        catchAssertion(() => Assert.causeFail(Cause.fail(1), 2)),
        catchAssertion(() =>
          Assert.throws(() => {
            throw new Error("wrong")
          }, TypeError)
        )
      ]
      for (const failure of failures) {
        assert.include(firstFrame(failure), "Assert.test.ts")
      }
    })

    it("keeps frame-like text in the message out of the stack frames", () => {
      const label = "unexpected output\n    at example (fixture.ts:1:2)"
      const failure = catchAssertion(() => Assert.fail(label))
      assert.strictEqual(failure.message, label)
      assert.include(failure.stack?.split("\n")[1] ?? "", "Assert.test.ts")
      const raise = () => {
        throw new Error()
      }
      const nested = catchAssertion(() =>
        Assert.throws(raise, () => {
          Assert.fail(label)
        }, "validator")
      )
      assert.strictEqual(nested.message, `validator: ${label}`)
      assert.include(nested.stack?.split("\n")[1] ?? "", "Assert.test.ts")
    })

    it("keeps multiline diagnostics out of the frames when printing a Cause", () => {
      const message = "bad input\n    at Generator.next (fixture.ts:1:2)"
      const failure = catchAssertion(() => {
        Assert.fail(message)
      })
      const pretty = Cause.prettyErrors(Cause.die(failure))[0]
      assert.strictEqual(pretty.message, message)
      assert.include(pretty.stack?.split("\n")[1] ?? "", "Assert.test.ts")
      assert.lengthOf(pretty.stack?.match(/bad input/g) ?? [], 1)
    })

    it("strips a manually constructed error's full header before adding a label", () => {
      const message = "invalid\n    at fake (fixture.ts:1:2)"
      const failure = catchAssertion(() =>
        Assert.throws(() => {
          throw new Error()
        }, () => {
          throw new Assert.AssertionError({ message })
        }, "validator")
      )
      assert.strictEqual(failure.message, `validator: ${message}`)
      assert.include(failure.stack?.split("\n")[1] ?? "", "Assert.test.ts")
    })

    it("keeps the helper caller even when the failure is deeper than the default stack limit", () => {
      const recurse = (n: number): number => n === 0 ? Assert.fail("deep") : 1 + recurse(n - 1)
      const wrapped = Assert.helper(() => recurse(30))
      let line = 0
      const failure = catchAssertion(() => {
        line = lineOf(new Error()) + 1
        wrapped()
      })
      assert.strictEqual(lineOf(failure), line)
    })

    it("preserves assertion failures with nonstandard stack formatters", () => {
      const errors = Error as { prepareStackTrace?: unknown }
      const original = Object.getOwnPropertyDescriptor(errors, "prepareStackTrace")
      const previous = errors.prepareStackTrace
      const failures: Array<unknown> = []
      try {
        for (
          const format of [
            () => [],
            () => {
              throw new Error("formatter")
            },
            () => "caller@file.js:2:3",
            (error: Error) => `${error}\n    at caller (file.js:2:3)`
          ]
        ) {
          errors.prepareStackTrace = format
          try {
            Assert.equals(1, 2)
          } catch (err) {
            failures.push(err)
          }
        }
      } finally {
        errors.prepareStackTrace = previous
        if (original) Object.defineProperty(errors, "prepareStackTrace", original)
        else delete errors.prepareStackTrace
      }
      assert.lengthOf(failures, 4)
      for (const failure of failures) assert.instanceOf(failure, Assert.AssertionError)
      if (typeof Error.captureStackTrace === "function" && !("Bun" in globalThis)) {
        assert.include((failures[2] as Assert.AssertionError).stack ?? "", "caller@file.js:2:3")
        assert.strictEqual((failures[3] as Assert.AssertionError).stack?.split("\n")[1], "    at caller (file.js:2:3)")
      }
    })

    it("keeps the original failure location when the helper has no frames", () => {
      const error = catchAssertion(() => {
        Assert.fail("original")
      })
      const wrapped = Assert.helper(() => {
        throw error
      })
      const previous = Error.stackTraceLimit
      let failure: Assert.AssertionError
      try {
        Error.stackTraceLimit = 0
        failure = catchAssertion(wrapped)
      } finally {
        Error.stackTraceLimit = previous
      }
      assert.strictEqual(failure.stack, error.stack)
    })

    it.effect(
      "starts the stack of a failure inside Assert.helper at the test that called it",
      () =>
        Effect.gen(function*() {
          let line = 0
          const direct = catchAssertion(() => {
            line = lineOf(new Error()) + 1
            assertHelperCheck(1, 2)
          })
          Assert.equals(lineOf(direct), line)
          const nested = catchAssertion(() => {
            line = lineOf(new Error()) + 1
            nestedHelperOuter(1, 2)
          })
          Assert.equals(lineOf(nested), line)

          const asyncHelper = Assert.helper(async (actual: number, expected: number) => {
            await Promise.resolve()
            Assert.equals(actual, expected)
          })
          const asyncErr = yield* Effect.promise(async () => {
            line = lineOf(new Error()) + 1
            return await asyncHelper(1, 2).then(() => undefined, (e: unknown) => e)
          })
          Assert.instanceOf(asyncErr, Assert.AssertionError)
          Assert.equals(lineOf(asyncErr), line)

          const effectHelper = Assert.helper((actual: number, expected: number) =>
            Effect.sync(() => Assert.equals(actual, expected))
          )
          line = lineOf(new Error()) + 1
          const effectExit = yield* Effect.exit(effectHelper(1, 2))
          Assert.isExitFailure(effectExit)
          const defect = Cause.findDefect(effectExit.cause)
          Assert.isSuccess(defect)
          const effectErr = defect.success
          Assert.instanceOf(effectErr, Assert.AssertionError)
          Assert.equals(lineOf(effectErr), line)

          // Any other error keeps the stack it was thrown with
          const buggyHelper = Assert.helper(() => {
            line = lineOf(new Error()) + 1
            throw new TypeError("a bug in the helper")
          })
          Assert.equals(lineOf(Assert.throws(() => buggyHelper(), TypeError)), line)
        })
    )

    it("round trips an assertion error through JSON", () => {
      const error = catchAssertion(() => Assert.equals({ a: 1 }, { a: 2 }, "mismatch"))
      const codec = Schema.toCodecJson(Assert.AssertionError)
      const decoded = Schema.decodeUnknownSync(codec)(JSON.parse(JSON.stringify(Schema.encodeSync(codec)(error))))
      assert.instanceOf(decoded, Assert.AssertionError)
      assert.strictEqual(decoded.message, error.message)
      assert.strictEqual(decoded.operator, "equals")
      assert.deepStrictEqual(decoded.actual, { a: 1 })
      assert.deepStrictEqual(decoded.expected, { a: 2 })
      assert.strictEqual(decoded.stack, error.stack)
    })
  })

  // ---------------------------------------------------------------------------
  // Equal, Equivalence & Hash
  // ---------------------------------------------------------------------------

  describe("Equal, Equivalence and Hash", () => {
    it("equals compares every data type through Equal", () => {
      const equalPairs: ReadonlyArray<readonly [label: string, actual: unknown, expected: unknown]> = [
        ["primitives", 1, 1],
        ["NaN", Number.NaN, Number.NaN],
        ["plain objects and arrays", { a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }],
        ["Map", new Map([["a", { x: 1 }]]), new Map([["a", { x: 1 }]])],
        ["Set", new Set([{ x: 1 }]), new Set([{ x: 1 }])],
        ["Date", new Date(1), new Date(1)],
        ["Option", Option.some({ a: 1 }), Option.some({ a: 1 })],
        ["Result", Result.succeed([1]), Result.succeed([1])],
        ["Exit", Exit.fail("boom"), Exit.fail("boom")],
        ["Chunk", Chunk.make(1, 2), Chunk.make(1, 2)],
        ["HashMap", HashMap.make(["a", 1], ["b", 2]), HashMap.make(["b", 2], ["a", 1])],
        ["Duration", Duration.seconds(1), Duration.millis(1000)],
        ["BigDecimal", BigDecimal.fromStringUnsafe("1.0"), BigDecimal.fromStringUnsafe("1.00")],
        ["DateTime", DateTime.makeUnsafe(0), DateTime.makeUnsafe(0)],
        ["Data.Class", new Person({ id: 1, name: "Ada" }), new Person({ id: 1, name: "Ada" })],
        ["Redacted", Redacted.make("pw"), Redacted.make("pw")]
      ]
      for (const [label, actual, expected] of equalPairs) {
        Assert.equals(actual, expected, label)
        Assert.sameHash(actual, expected, label)
        catchAssertion(() => Assert.notEquals(actual, expected, label))
      }

      const unequalPairs: ReadonlyArray<readonly [label: string, actual: unknown, expected: unknown]> = [
        ["primitives", 1, 2],
        ["plain objects", { a: [1, 2] }, { a: [1, 3] }],
        ["Option", Option.some(1), Option.none()],
        ["Chunk", Chunk.make(1, 2), Chunk.make(2, 1)],
        ["Duration", Duration.seconds(1), Duration.seconds(2)],
        ["Data.Class", new Person({ id: 1, name: "Ada" }), new Person({ id: 2, name: "Ada" })],
        ["functions", () => 1, () => 1]
      ]
      for (const [label, actual, expected] of unequalPairs) {
        Assert.notEquals(actual, expected, label)
        const err = catchAssertion(() => Assert.equals(actual, expected, label))
        Assert.strictEquals(err.actual, actual)
        Assert.strictEquals(err.expected, expected)
        Assert.startsWith(err.message, `${label}: expected `)
      }
    })

    it("equals and notEquals compare by a supplied Equivalence", () => {
      const byId = Equivalence.mapInput(Equivalence.strictEqual<number>(), (p: { readonly id: number }) => p.id)
      Assert.equals({ id: 1, name: "Ada" }, { id: 1, name: "Grace" }, { equivalence: byId })
      Assert.notEquals({ id: 1, name: "Ada" }, { id: 2, name: "Ada" }, { equivalence: byId })
      const err = catchAssertion(() =>
        Assert.equals({ id: 1, name: "Ada" }, { id: 2, name: "Ada" }, { equivalence: byId, message: "by id" })
      )
      Assert.startsWith(err.message, "by id: expected ")
      catchAssertion(() => Assert.notEquals({ id: 1, name: "Ada" }, { id: 1, name: "Grace" }, { equivalence: byId }))
    })

    it("equals and notEquals flag values that were never run or awaited", () => {
      const notRun: ReadonlyArray<readonly [actual: unknown, hint: string]> = [
        [Effect.sync(() => 1), "un-run Effect"],
        [Promise.resolve(1), "Promise"],
        [Effect.runFork(Effect.succeed(1)), "Fiber"]
      ]
      for (const [actual, hint] of notRun) {
        assert.include(catchAssertion(() => Assert.equals(actual, 1)).message, hint)
        assert.include(catchAssertion(() => Assert.notEquals(actual, 1)).message, hint)
      }
      // An Exit is a value, even though it is also an Effect
      Assert.equals(Exit.succeed(1), Exit.succeed(1))
    })

    it.effect("identifies a fiber without rendering its context", () =>
      Effect.gen(function*() {
        const fiber = yield* Effect.forkChild(Effect.never)
        const actual: unknown = fiber
        const error = catchAssertion(() => Assert.equals(actual, 1))
        assert.include(error.message, `got Fiber(${fiber.id})`)
        assert.strictEqual(error.actual, fiber)
        assert.strictEqual(error.toJSON().actual, `Fiber(${fiber.id})`)
        assert.strictEqual(Schema.encodeSync(Assert.AssertionError)(error).actual, `Fiber(${fiber.id})`)
      }))

    it("compares promises by reference and leaves nullish and Equivalence checks alone", () => {
      const promise = Promise.resolve(1)
      Assert.equals(promise, promise)
      Assert.notEquals(promise, Promise.resolve(1))
      assert.include(catchAssertion(() => Assert.equals(promise, Promise.resolve(1))).message, "by reference")
      catchAssertion(() => Assert.notEquals(promise, promise))

      const other = Promise.resolve(1)
      catchAssertion(() => Assert.some(Option.some(promise), other))
      catchAssertion(() => Assert.success(Result.succeed(promise), other))
      catchAssertion(() => Assert.failure(Result.fail(promise), other))
      catchAssertion(() => Assert.exitSuccess(Exit.succeed(promise), other))
      catchAssertion(() => Assert.causeFail(Cause.fail(promise), other))
      catchAssertion(() => Assert.propertyEquals({ promise }, "promise", other))
      Assert.notEquals({ promise }, { promise: other }, { equivalence: Equivalence.Struct({ promise: Object.is }) })

      // Asking whether there is a value at all is no forgotten await
      Assert.notEquals(promise as Promise<number> | null, null)
      Assert.notEquals(Effect.succeed(1) as Effect.Effect<number> | undefined, undefined)

      // A supplied Equivalence decides alone, and a service key is not an un-run Effect
      Assert.equals(promise, Promise.resolve(2), { equivalence: () => true })
      Assert.notEquals(Effect.sync(() => 1) as unknown, 1, { equivalence: () => false })
      class Tag extends Context.Service<Tag, number>()("Tag") {}
      Assert.notEquals<unknown>(Tag, { other: 1 })
    })

    it("formats nothing while assertions pass", () => {
      let reads = 0
      const watched = (n: number) => ({
        get value() {
          reads++
          return n
        }
      })
      const byValue = Order.mapInput(Order.Number, (w: { readonly value: number }) => w.value)
      const noRead = { order: Order.make<{ readonly value: number }>(() => 1) }
      Assert.greaterThan(watched(2), watched(1), noRead)
      Assert.between(watched(2), watched(1), watched(3), { order: Order.make<{ readonly value: number }>(() => 0) })
      Assert.notStrictEquals(watched(1), watched(1))
      Assert.equals(reads, 0)
      Assert.notEquals(watched(1), watched(2), { equivalence: () => false })
      Assert.equals(reads, 0)
      Assert.greaterThan(watched(2), watched(1), { order: byValue })
      Assert.equals(reads, 2)
    })

    it("strictEquals still fails as an assertion when Equal throws", () => {
      const throwing = () => ({
        [Equal.symbol](): boolean {
          throw new Error("equal boom")
        },
        [Hash.symbol](): number {
          return 1
        }
      })
      assert.notInclude(catchAssertion(() => Assert.strictEquals(throwing(), throwing())).message, "same reference")
    })

    it("sameHash tells a broken hash apart from unequal values", () => {
      const left = new BadHash(1, 0)
      const right = new BadHash(1, 7)
      // `Equal.equals` compares hashes first, so the two are not equal although `[Equal.symbol]` says so
      Assert.isTrue(left[Equal.symbol](right))
      Assert.notEquals(left, right)
      Assert.sameHash(left, new BadHash(1, 0))
      const err = catchAssertion(() => Assert.sameHash(left, right))
      assert.include(err.message, `hash ${Hash.hash(left)} is not ${Hash.hash(right)}`)
    })

    it("strictEquals and notStrictEquals compare by Object.is", () => {
      const obj = { a: 1 }
      Assert.strictEquals(obj, obj)
      Assert.strictEquals(Number.NaN, Number.NaN)
      Assert.notStrictEquals(obj, { a: 1 })
      Assert.notStrictEquals(0, -0)
      assert.include(catchAssertion(() => Assert.strictEquals(obj, { a: 1 })).message, "not the same reference")
      assert.notInclude(catchAssertion(() => Assert.strictEquals(obj, { a: 2 })).message, "same reference")
      catchAssertion(() => Assert.notStrictEquals(obj, obj))
      // `-0` and `0` print apart, and the message says why they differ
      assert.strictEqual(
        catchAssertion(() => Assert.strictEquals(-0, 0)).message,
        "strictEquals: expected 0, got -0 (-0 and 0 are not the same under Object.is: use equals to compare numbers)"
      )
      Assert.equals(-0, 0)
    })

    it("uses the supplied equivalence for nested values", () => {
      const equivalence = Equivalence.Struct({ total: Object.is })
      Assert.equals({ total: 0 }, { total: -0 })
      Assert.notEquals({ total: 0 }, { total: -0 }, { equivalence })
      catchAssertion(() => Assert.equals({ total: 0 }, { total: -0 }, { equivalence }))
    })

    it("fail and unreachable always fail, with the details given", () => {
      const failed = catchAssertion(() => Assert.fail("nope", { actual: 1, expected: undefined }))
      assert.strictEqual(failed.message, "nope: expected undefined, got 1")
      Assert.equals(failed.operator, "fail")
      Assert.equals(failed.actual, 1)
      Assert.isTrue(Object.hasOwn(failed, "expected"))
      Assert.isFalse(Object.hasOwn(catchAssertion(() => Assert.fail()), "actual"))
      Assert.equals(catchAssertion(() => Assert.unreachable("x" as never)).actual, "x")
    })
  })

  // ---------------------------------------------------------------------------
  // Order
  // ---------------------------------------------------------------------------

  describe("Order", () => {
    it("compares primitives by their natural order", () => {
      Assert.greaterThan(2, 1)
      Assert.greaterThanOrEqualTo(2, 2)
      Assert.atLeast(2n, 1n)
      Assert.lessThan("a", "b")
      Assert.lessThanOrEqualTo(new Date(1), new Date(1))
      Assert.atMost(1, 2)
      catchAssertion(() => Assert.greaterThan(1, 1))
      catchAssertion(() => Assert.greaterThanOrEqualTo(1, 2))
      catchAssertion(() => Assert.lessThan("b", "a"))
      catchAssertion(() => Assert.lessThanOrEqualTo(2n, 1n))

      const err = catchAssertion(() => Assert.lessThan(5, 3, "small"))
      assert.strictEqual(err.message, "small: expected a value less than 3, got 5")
      Assert.equals(err.operator, "lessThan")
      Assert.equals(err.actual, 5)
      Assert.equals(err.expected, 3)
    })

    it("compares any type by a supplied Order", () => {
      Assert.greaterThan(Duration.seconds(2), Duration.seconds(1), { order: Duration.Order })
      Assert.lessThan(BigDecimal.fromStringUnsafe("1.5"), BigDecimal.fromStringUnsafe("2"), { order: BigDecimal.Order })
      Assert.atMost(DateTime.makeUnsafe(0), DateTime.makeUnsafe(1), { order: DateTime.Order })
      Assert.between(Duration.seconds(2), Duration.seconds(1), Duration.seconds(3), { order: Duration.Order })
      Assert.sorted([Duration.seconds(1), Duration.seconds(2)], { order: Duration.Order })

      const byAge = Order.mapInput(Order.Number, (p: { readonly age: number }) => p.age)
      Assert.greaterThan({ age: 30 }, { age: 20 }, { order: byAge })
      const err = catchAssertion(() => Assert.greaterThan({ age: 20 }, { age: 30 }, { order: byAge, message: "older" }))
      Assert.startsWith(err.message, "older: expected a value greater than ")
      Assert.equals(err.actual, { age: 20 })

      // A value with no natural order and no Order given is a usage error, not a failed assertion
      Assert.throws(() => (Assert.greaterThan as any)({ age: 1 }, { age: 2 }), TypeError, /pass \{ order \}/)
    })

    it("never orders NaN or an invalid Date", () => {
      const invalid = new Date(Number.NaN)
      catchAssertion(() => Assert.greaterThan(Number.NaN, 1))
      catchAssertion(() => Assert.lessThan(1, Number.NaN))
      catchAssertion(() => Assert.lessThanOrEqualTo(invalid, new Date()))
      catchAssertion(() => Assert.between(Number.NaN, 0, 1))
      catchAssertion(() => Assert.sorted([1, Number.NaN, 2]))
    })

    it("never compares two kinds of primitive, and lets an explicit Order decide", () => {
      const mixed: ReadonlyArray<() => void> = [
        () => (Assert.greaterThan as any)(2, "abc"),
        () => (Assert.greaterThan as any)("abc", 2),
        () => (Assert.lessThan as any)(2, new Date(1000)),
        () => (Assert.greaterThan as any)(new Date(0), 100),
        () => (Assert.sorted as any)([1, "2", 3]),
        () => (Assert.sorted as any)([new Date(0), 1]),
        () => (Assert.between as any)(new Date(500), 0, 1000)
      ]
      for (const call of mixed) {
        assert.include(catchAssertion(call).message, "different kinds")
      }
      // `Order.Number` orders NaN, and the caller asked for it
      Assert.lessThan(Number.NaN, 1, { order: Order.Number })
      // A literal on the left takes a bound of the Order's own type
      Assert.lessThan("a" as "a" | "b", "c", { order: Order.String })
    })

    it("between honours inclusive and exclusive bounds", () => {
      Assert.between(1, 1, 3)
      Assert.between(3, 1, 3)
      Assert.between("b", "a", "c")
      catchAssertion(() => Assert.between(0, 1, 3))
      catchAssertion(() => Assert.between(1, 1, 3, { exclusiveMinimum: true }))
      catchAssertion(() => Assert.between(3, 1, 3, { exclusiveMaximum: true }))
      assert.strictEqual(
        catchAssertion(() => Assert.between(3, 1, 3, { exclusiveMaximum: true })).message,
        "between: expected a value in [1, 3), got 3"
      )
    })

    it("sorted checks ascending, descending and strict order", () => {
      Assert.sorted([])
      Assert.sorted([1])
      Assert.sorted([1, 2, 2, 3])
      Assert.sorted(new Set(["a", "b"]))
      Assert.sorted([3, 2, 2, 1], { reverse: true })
      catchAssertion(() => Assert.sorted([1, 2, 2, 3], { strict: true }))
      catchAssertion(() => Assert.sorted([1, 2, 3], { reverse: true }))
      assert.include(catchAssertion(() => Assert.sorted([1, 3, 2])).message, "index 1 is 3, index 2 is 2")
    })

    it("rejects non-iterables before sorting", () => {
      catchAssertion(() => Assert.sorted(123 as any))
    })

    it("closeTo compares numbers within an absolute or relative tolerance", () => {
      catchAssertion(() => Assert.closeTo("1" as any, 1))
      assert.throws(() => Assert.closeTo(1, 1, {} as any), TypeError)
      Assert.closeTo(0.1 + 0.2, 0.3)
      Assert.closeTo(10, 10.4, 0.5)
      Assert.closeTo(10, 10.4, { absolute: 0.5 })
      Assert.closeTo(1000, 1010, { relative: 0.01 })
      Assert.closeTo(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)
      catchAssertion(() => Assert.closeTo(10, 11, 0.5))
      catchAssertion(() => Assert.closeTo(1000, 1011, { relative: 0.01 }))
      catchAssertion(() => Assert.closeTo(Number.NaN, Number.NaN))
      catchAssertion(() => Assert.closeTo(1, 1.1, -1))
      catchAssertion(() => Assert.closeTo(1, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY))
      // A difference that overflows is within no relative tolerance
      catchAssertion(() => Assert.closeTo(Number.MAX_VALUE, -Number.MAX_VALUE, { relative: 1.1 }))
    })
  })

  // ---------------------------------------------------------------------------
  // Option, Result, Exit & Cause
  // ---------------------------------------------------------------------------

  describe("Option, Result, Exit and Cause", () => {
    it("Option: asserts the variant and compares the value", () => {
      const present: Option.Option<{ readonly id: number }> = Option.some({ id: 1 })
      const absent: Option.Option<{ readonly id: number }> = Option.none()
      Assert.isSome(present)
      Assert.equals(present.value.id, 1)
      Assert.isNone(absent)
      Assert.some(present, { id: 1 })
      Assert.some(Option.some(Duration.seconds(1)), Duration.millis(1000))
      catchAssertion(() => Assert.isSome(absent))
      catchAssertion(() => Assert.isNone(present))
      const mismatch = catchAssertion(() => Assert.some(present, { id: 2 }, "user"))
      assert.strictEqual(mismatch.message, `user: expected some({"id":2}), got some({"id":1})`)
      Assert.equals(mismatch.operator, "some")
      Assert.strictEquals(mismatch.actual, present)
      Assert.equals(mismatch.expected, Option.some({ id: 2 }))
      assert.strictEqual(
        catchAssertion(() => Assert.some(absent, { id: 1 })).message,
        `some: expected some({"id":1}), got none()`
      )
    })

    it("Result: asserts the variant and compares the value or the error", () => {
      const ok: Result.Result<number, string> = Result.succeed(1)
      const failed: Result.Result<number, string> = Result.fail("boom")
      Assert.isSuccess(ok)
      Assert.equals(ok.success, 1)
      Assert.isFailure(failed)
      Assert.equals(failed.failure, "boom")
      Assert.success(ok, 1)
      Assert.failure(failed, "boom")
      Assert.success(Result.succeed(Chunk.make(1, 2)), Chunk.make(1, 2))
      const failing: ReadonlyArray<() => void> = [
        () => Assert.isSuccess(failed),
        () => Assert.isFailure(ok),
        () => Assert.success(ok, 2),
        () => Assert.success(failed, 1),
        () => Assert.failure(failed, "other"),
        () => Assert.failure(ok, "boom")
      ]
      failing.forEach(catchAssertion)
      Assert.equals(catchAssertion(() => Assert.failure(ok, "boom")).expected, Result.fail("boom"))
    })

    it("checks reasons on causes and exits, including combined failures", () => {
      const interrupted = Cause.combine(Cause.interrupt(1), Cause.interrupt(2))
      const mixed = Cause.combine(interrupted, Cause.combine(Cause.fail("boom"), Cause.die("defect")))
      for (const value of [mixed, Exit.failCause(mixed)]) {
        Assert.hasFails(value)
        Assert.hasDies(value)
        Assert.hasInterrupts(value)
        const error = catchAssertion(() => Assert.hasInterruptsOnly(value, "worker"))
        assert.strictEqual(error.operator, "hasInterruptsOnly")
        assert.strictEqual(error.actual, value)
        assert.include(error.message, "worker:")
      }
      Assert.hasInterruptsOnly(interrupted)
      Assert.hasInterruptsOnly(Exit.failCause(interrupted))
      for (const check of [Assert.hasFails, Assert.hasDies, Assert.hasInterrupts, Assert.hasInterruptsOnly]) {
        for (const value of [Cause.empty, Exit.failCause(Cause.empty), Exit.succeed(1)]) {
          const error = catchAssertion(() => check(value))
          assert.strictEqual(error.actual, value)
        }
      }
      catchAssertion(() => Assert.hasFails(Cause.die("defect")))
      catchAssertion(() => Assert.hasDies(Exit.fail("boom")))
      catchAssertion(() => Assert.hasInterrupts(Cause.fail("boom")))
    })

    it("compares the entire cause for exact failure and defect assertions", () => {
      const failed = Cause.fail({ code: 42 })
      const died = Cause.die("defect")
      const mixed = Cause.combine(failed, died)
      Assert.causeEquals(mixed, Cause.combine(Cause.fail({ code: 42 }), Cause.die("defect")))
      Assert.causeFail(failed, { code: 42 })
      Assert.causeDie(died, "defect")
      Assert.exitFail(Exit.failCause(failed), { code: 42 })
      Assert.exitDie(Exit.failCause(died), "defect")
      const exit = Exit.failCause(mixed)
      for (
        const [operator, call] of [
          ["causeEquals", () => Assert.causeEquals(mixed, Cause.combine(died, failed))],
          ["causeFail", () => Assert.causeFail(mixed, { code: 42 })],
          ["causeDie", () => Assert.causeDie(mixed, "defect")],
          ["exitFail", () => Assert.exitFail(exit, { code: 42 })],
          ["exitDie", () => Assert.exitDie(exit, "defect")]
        ] as const
      ) {
        assert.strictEqual(catchAssertion(call).operator, operator)
      }
      const error = catchAssertion(() => Assert.exitFail(Exit.succeed(1), "boom", "request"))
      assert.include(error.message, "request:")
      assert.isTrue(Equal.equals(error.expected, Exit.fail("boom")))
      catchAssertion(() => Assert.exitDie(Exit.succeed("defect"), "defect"))
      catchAssertion(() => Assert.causeFail(failed, { code: 0 }))
      catchAssertion(() => Assert.causeDie(died, "other"))
    })

    it("Exit: asserts the variant and compares the value or the cause", () => {
      const ok: Exit.Exit<number, string> = Exit.succeed(1)
      const failed: Exit.Exit<number, string> = Exit.fail("boom")
      Assert.isExitSuccess(ok)
      Assert.equals(ok.value, 1)
      Assert.isExitFailure(failed)
      Assert.isTrue(Cause.hasFails(failed.cause))
      Assert.exitSuccess(ok, 1)
      Assert.exitFailure(failed, Cause.fail("boom"))
      Assert.exitFailure(Exit.die("defect"), Cause.die("defect"))
      Assert.exitFailure(Exit.interrupt(7), Cause.interrupt(7))
      const failing: ReadonlyArray<() => void> = [
        () => Assert.isExitSuccess(failed),
        () => Assert.isExitFailure(ok),
        () => Assert.exitSuccess(ok, 2),
        () => Assert.exitSuccess(failed, 1),
        () => Assert.exitFailure(failed, Cause.fail("other")),
        () => Assert.exitFailure(failed, Cause.die("boom")),
        () => Assert.exitFailure(ok, Cause.fail("boom"))
      ]
      failing.forEach(catchAssertion)
      Assert.equals(catchAssertion(() => Assert.exitFailure(ok, Cause.fail("boom"))).expected, Exit.fail("boom"))
    })

    it.effect("Exit: a traced failure equals the bare cause", () =>
      Effect.gen(function*() {
        const traced = Effect.fn("traced")(function*() {
          return yield* Effect.fail(new CustomError("boom", 404))
        })
        const exit = yield* Effect.exit(traced())
        Assert.isExitFailure(exit)
        Assert.isTrue(Cause.reasonAnnotations(exit.cause.reasons[0]).mapUnsafe.has(Cause.StackTrace.key))
        const found = Cause.findError(exit.cause)
        Assert.isSuccess(found)
        Assert.exitFailure(exit, Cause.fail(found.success))
        Assert.exitFail(exit, found.success)
        Assert.causeFail(exit.cause, found.success)
        Assert.causeEquals(exit.cause, Cause.fail(found.success))
        catchAssertion(() => Assert.exitFailure(exit, Cause.fail(new CustomError("other", 500))))
      }))

    it("Exit: compares the reasons of a cause in order and every annotation but the traces", () => {
      class RequestId extends Context.Service<RequestId, string>()("RequestId") {}
      const both = Cause.combine(Cause.fail("e1"), Cause.die("d1"))
      Assert.exitFailure(Exit.failCause(both), Cause.combine(Cause.fail("e1"), Cause.die("d1")))
      Assert.exitFailure(Exit.failCause(Cause.fail({ id: 1 })), Cause.fail({ id: 1 }))
      Assert.exitFailure(Exit.failCause(Cause.empty), Cause.empty)
      const annotated = Cause.annotate(Cause.fail("e1"), Context.make(RequestId, "req-1"))
      Assert.exitFailure(Exit.failCause(annotated), Cause.annotate(Cause.fail("e1"), Context.make(RequestId, "req-1")))
      const failing: ReadonlyArray<() => void> = [
        () => Assert.causeEquals(annotated, Cause.fail("e1")),
        () => Assert.causeFail(annotated, "e1"),
        () => Assert.exitFail(Exit.failCause(annotated), "e1"),
        () => Assert.exitFailure(Exit.failCause(both), Cause.combine(Cause.die("d1"), Cause.fail("e1"))),
        () => Assert.exitFailure(Exit.failCause(both), Cause.fail("e1")),
        () => Assert.exitFailure(Exit.failCause(Cause.fail("e1")), Cause.empty),
        () => Assert.exitFailure(Exit.failCause(Cause.interrupt(1)), Cause.interrupt(2)),
        () => Assert.exitFailure(Exit.failCause(annotated), Cause.fail("e1")),
        () => Assert.exitFailure(Exit.failCause(Cause.fail("e1")), annotated),
        () =>
          Assert.exitFailure(
            Exit.failCause(annotated),
            Cause.annotate(Cause.fail("e1"), Context.make(RequestId, "req-2"))
          )
      ]
      failing.forEach(catchAssertion)
    })

    it("fails, never passes or crashes, on a value of another kind", () => {
      const wrong: ReadonlyArray<() => void> = [
        () => (Assert.isSome as any)({}),
        () => (Assert.isSome as any)(null),
        () => (Assert.isSome as any)(Result.succeed(1)),
        () => (Assert.isNone as any)({}),
        () => (Assert.some as any)(Exit.succeed(1), 1),
        () => (Assert.isSuccess as any)(Option.some(1)),
        () => (Assert.success as any)({}, undefined),
        () => (Assert.failure as any)({}, undefined),
        () => (Assert.isExitSuccess as any)(Result.succeed(1)),
        () => (Assert.isExitFailure as any)(undefined),
        () => (Assert.exitSuccess as any)(Option.some(1), 1),
        () => (Assert.exitFailure as any)({}, Cause.empty)
      ]
      wrong.forEach(catchAssertion)
    })

    it("fails on null or undefined, as a lookup returns them", () => {
      const missing = (): undefined => undefined
      const absent: ReadonlyArray<() => unknown> = [
        () => Assert.isSome(missing()),
        () => Assert.isNone(null),
        () => Assert.some(missing(), 1),
        () => Assert.isSuccess(missing()),
        () => Assert.success(null, 1),
        () => Assert.isExitFailure(missing()),
        () => Assert.exitSuccess(missing(), 1),
        () => Assert.hasTag(missing() as Option.Option<number> | undefined, "Some")
      ]
      for (const assertion of absent) {
        Assert.match(catchAssertion(() => void assertion()).message, /got (undefined|null)$/)
      }
    })

    it.effect("Exit: an interrupted fiber's exit equals the bare interrupt", () =>
      Effect.gen(function*() {
        const fiber = yield* Effect.forkChild(Effect.never)
        yield* Fiber.interrupt(fiber)
        const exit = yield* Fiber.await(fiber)
        Assert.isExitFailure(exit)
        Assert.isTrue(Cause.hasInterruptsOnly(exit.cause))
        const reason = exit.cause.reasons[0]
        Assert.hasTag(reason, "Interrupt")
        Assert.exitFailure(exit, Cause.interrupt(reason.fiberId))
      }))
  })

  // ---------------------------------------------------------------------------
  // Schema
  // ---------------------------------------------------------------------------

  describe("Schema", () => {
    const User = Schema.Struct({ id: Schema.Int, name: Schema.String, tags: Schema.Array(Schema.String) })

    it("schema passes a value the schema describes and narrows it", () => {
      const value: unknown = { id: 1, name: "Ada", tags: ["a"] }
      Assert.schema(User, value)
      Assert.equals(value.name, "Ada")
      // The decoded side is checked, as `Schema.is` checks it: nothing is decoded
      Assert.schema(Schema.NumberFromString, 1)
      catchAssertion(() => Assert.schema(Schema.NumberFromString, "1"))
    })

    it("keeps issue paths outside redacted inputs without exposing their fields", () => {
      const schema = Schema.Struct({ box: Schema.Struct({ raw: Schema.Number }), other: Schema.String })
      const value = { box: new SecretBox("hidden-field"), other: 1 }
      const error = catchAssertion(() => Assert.schema(schema, value))
      assert.strictEqual(error.actual, value)
      assert.include(error.message, "at [\"box\"]")
      assert.include(error.message, "at [\"other\"]")
      assert.notInclude(error.message, "hidden-field")
      assert.notInclude(JSON.stringify(error), "hidden-field")
      assert.notInclude(JSON.stringify(Schema.encodeSync(Assert.AssertionError)(error)), "hidden-field")
    })

    it("schema fails with the whole SchemaIssue tree as its cause", () => {
      const value = { id: 1.5, tags: ["a", 2] }
      const err = catchAssertion(() => Assert.schema(User, value, "user"))
      Assert.equals(err.operator, "schema")
      Assert.strictEquals(err.actual, value)
      Assert.isFalse(Object.hasOwn(err, "expected"))

      const cause = err.cause
      Assert.instanceOf(cause, Schema.SchemaError)
      Assert.isTrue(SchemaIssue.isIssue(cause.issue))
      const issue = cause.issue
      Assert.hasTag(issue, "Composite")
      const paths = issue.issues.map((child) => child._tag === "Pointer" ? child.path.join(".") : child._tag)
      Assert.equals(paths, ["id", "name", "tags"])

      Assert.equals(
        err.message,
        [
          "user: Expected an integer, got 1.5",
          `  at ["id"]`,
          "Missing key",
          `  at ["name"]`,
          "Expected string, got 2",
          `  at ["tags"][1]`
        ].join("\n")
      )
      assert.strictEqual(
        catchAssertion(() => Assert.schema(Schema.String, 1)).message,
        "schema: Expected string, got 1"
      )
      Assert.notIncludes(
        catchAssertion(() => Assert.schema(Schema.Number, Redacted.make("top-secret"))).message,
        "top-secret"
      )
    })
  })

  // ---------------------------------------------------------------------------
  // General JS / TS assertions
  // ---------------------------------------------------------------------------

  describe("general JS/TS assertions", () => {
    it("checks booleans, nullability, instances, tags, properties, and strings", () => {
      Assert.isTrue(true)
      Assert.isFalse(false)
      Assert.ok("non-empty")
      Assert.truthy(1)
      Assert.falsy(0)
      Assert.falsy("")
      Assert.defined(null)
      Assert.isUndefined(undefined)
      Assert.isNull(null)
      Assert.notNull(undefined)
      Assert.notNullish(0)
      Assert.nullish(null)
      Assert.nullish(undefined)
      const failing: ReadonlyArray<() => void> = [
        () => Assert.isTrue(false),
        () => Assert.isTrue(undefined),
        () => Assert.isFalse(true),
        () => Assert.isFalse(null),
        () => Assert.ok(0),
        () => Assert.falsy(1),
        () => Assert.defined(undefined),
        () => Assert.isUndefined(null),
        () => Assert.isNull(undefined),
        () => Assert.notNull(null),
        () => Assert.notNullish(undefined),
        () => Assert.nullish(0)
      ]
      failing.forEach(catchAssertion)

      Assert.instanceOf(new CustomError("e"), CustomError)
      Assert.notInstanceOf(new Error("e"), CustomError)
      catchAssertion(() => Assert.instanceOf(new Error("e"), CustomError))
      catchAssertion(() => Assert.notInstanceOf(new CustomError("e"), Error))

      // `_tag` narrows any sum type
      const option: Option.Option<number> = Option.some(1)
      Assert.hasTag(option, "Some")
      Assert.equals(option.value, 1)
      const exit: Exit.Exit<number, string> = Exit.succeed(1)
      Assert.hasTag(exit, "Success")
      Assert.equals(exit.value, 1)
      const wrongTag = catchAssertion(() => Assert.hasTag(Option.none<number>(), "Some"))
      assert.strictEqual(wrongTag.message, `hasTag: expected "Some", got "None"`)
      Assert.equals(wrongTag.actual, "None")
      Assert.equals(wrongTag.expected, "Some")

      const rec: { readonly a?: number | undefined; readonly b: string; readonly c?: Chunk.Chunk<number> } = {
        a: 5,
        b: "ok",
        c: Chunk.make(1)
      }
      Assert.hasProperty(rec, "a")
      Assert.propertyEquals(rec, "a", 5)
      Assert.propertyEquals(rec, "c", Chunk.make(1))
      Assert.propertyEquals({ a: undefined } as { readonly a?: number | undefined }, "a", undefined)
      Assert.notHasProperty(rec, "missing")
      // Any value, `unknown` and JSON included
      const encoded: unknown = JSON.parse(`{"timeout":"5 seconds"}`)
      Assert.propertyEquals(encoded, "timeout", "5 seconds")
      Assert.hasProperty(encoded, "timeout")
      Assert.strictEquals(encoded.timeout, "5 seconds")
      // checks of one `unknown` value chain, each naming its own key
      const message: unknown = JSON.parse(`{"jsonrpc":"2.0","id":1,"result":{"ok":true}}`)
      Assert.propertyEquals(message, "id", 1)
      Assert.propertyEquals(message, "result", { ok: true })
      Assert.hasProperty(message, "jsonrpc")
      Assert.propertyEquals(message, "jsonrpc", "2.0")
      catchAssertion(() => Assert.hasProperty(rec, "missing"))
      catchAssertion(() => Assert.hasProperty({ a: undefined }, "a"))
      catchAssertion(() => Assert.propertyEquals(rec, "a", 6))
      catchAssertion(() => Assert.propertyEquals({} as { readonly a?: number }, "a", 5))
      // a message for the presence check
      Assert.startsWith(catchAssertion(() => Assert.hasProperty(rec, "missing", "rec")).message, "rec: ")
      catchAssertion(() => Assert.notHasProperty(rec, "a"))

      // Redactable secrets never leak via hasProperty or notHasProperty
      const secretObj = new SecretBox("ultra-secret-xyz")
      for (
        const secretErr of [
          catchAssertion(() => Assert.propertyEquals(secretObj, "raw", "wrong")),
          catchAssertion(() => Assert.notHasProperty(secretObj, "raw"))
        ]
      ) {
        assert.notInclude(secretErr.message, "ultra-secret-xyz")
        // The object is the value of the failure, never the property alone
        Assert.strictEquals(secretErr.actual, secretObj)
      }

      const globalRe = /foo/g
      globalRe.lastIndex = 5
      Assert.equals(Assert.match("foo bar", globalRe)[0], "foo")
      Assert.equals(globalRe.lastIndex, 5)
      Assert.notMatch("bar baz", globalRe)
      Assert.equals(globalRe.lastIndex, 5)
      // Sticky /y flag semantics are preserved from index 0
      catchAssertion(() => Assert.match("ab", /b/y))
      Assert.equals(Assert.match("ba", /b/y)[0], "b")
      catchAssertion(() => Assert.notMatch("foo", /foo/))

      Assert.includes("effect-testing", "ct-te")
      Assert.notIncludes("effect-testing", "vitest")
      Assert.startsWith("effect-testing", "effect")
      Assert.endsWith("effect-testing", "testing")
      catchAssertion(() => Assert.includes("effect", "vitest"))
      catchAssertion(() => Assert.notIncludes("effect", "ff"))
      catchAssertion(() => Assert.startsWith("effect-testing", "testing"))
      catchAssertion(() => Assert.endsWith("effect-testing", "effect"))
    })

    it("propertyEquals compares a property by Equal", () => {
      Assert.propertyEquals({ type: "text" }, "type", "text")
      const failed = catchAssertion(() => Assert.propertyEquals({ type: "image" }, "type", "text", "part"))
      assert.strictEqual(failed.message, `part: expected property "type" to equal "text", got "image"`)
      Assert.equals(failed.operator, "propertyEquals")
    })

    it("notHasTag fails on the excluded tag or a missing value", () => {
      const exit = Exit.succeed(1) as Exit.Exit<number, string>
      Assert.notHasTag(exit, "Failure")
      const failed = catchAssertion(() => Assert.notHasTag(Option.none() as Option.Option<number>, "None"))
      assert.strictEqual(failed.message, `notHasTag: expected a tag other than "None", got "None"`)
      catchAssertion(() => Assert.notHasTag(undefined as Option.Option<number> | undefined, "None"))
    })

    it("checks the current contents of mutable values without populating Equal's caches", () => {
      const log = ["a"]
      const expected = ["a"]
      Assert.equals(log, expected)
      Assert.sameHash(log, expected)
      log.push("b")
      catchAssertion(() => Assert.equals(log, expected))
      catchAssertion(() => Assert.sameHash(log, expected))
      assert.isFalse(Equal.equals(log, expected))
      expected.push("b")
      Assert.equals(log, expected)
      Assert.sameHash(log, expected)
      catchAssertion(() => Assert.notEquals(log, expected))
    })

    it("isolates pair and hash caches across nested comparisons and exceptions", () => {
      const left = { item: 1 }
      const right = { item: 1 }
      const a = new Set([left])
      const b = new Set([right])
      assert.isTrue(Equal.equals(a, b))
      const hash = Hash.hash(left)
      left.item = 2
      catchAssertion(() => Assert.equals(a, b))
      right.item = 2
      Assert.equals(a, b)
      const broken = {
        get value(): number {
          Assert.equals(left, right)
          throw new Error("getter failed")
        }
      }
      assert.throws(() => Assert.equals(broken, { value: 1 }), "getter failed")
      assert.strictEqual(Hash.hash(left), hash)
      assert.isTrue(Equal.equals(a, b))
    })

    it("requires literal booleans even when the input is unknown", () => {
      catchAssertion(() => Assert.isTrue(1))
      catchAssertion(() => Assert.isFalse(0))
      catchAssertion(() => Assert.isTrue("true"))
      catchAssertion(() => Assert.isFalse(""))
    })

    it("present returns a value that is neither null nor undefined", () => {
      const scores = new Map([["ada", 3]])
      Assert.strictEquals(Assert.present(scores.get("ada")) + 1, 4)
      Assert.strictEquals(Assert.present(0), 0)
      Assert.strictEquals(Assert.present(""), "")
      const missing = catchAssertion(() => Assert.present(scores.get("grace")))
      assert.strictEqual(missing.message, "present: expected a value other than null or undefined, got undefined")
      catchAssertion(() => Assert.present(null))
    })

    it("isString, isNumber, isBoolean, isArray, isObject and isNaN check the kind of a value", () => {
      Assert.isString("a")
      Assert.isNumber(1)
      Assert.isNumber(Number.NaN)
      Assert.isBoolean(false)
      Assert.isArray([])
      Assert.isObject({ a: 1 })
      Assert.isObject(new Map())
      Assert.isNaN(Number.NaN)
      assert.strictEqual(catchAssertion(() => Assert.isString(1)).message, "isString: expected a string, got 1")
      catchAssertion(() => Assert.isNumber("1"))
      catchAssertion(() => Assert.isBoolean(0))
      catchAssertion(() => Assert.isArray({ length: 0 }))
      for (const value of [null, [], () => 1, "a"]) catchAssertion(() => Assert.isObject(value))
      for (const value of [1, "NaN", undefined]) catchAssertion(() => Assert.isNaN(value))

      // narrows, so what follows reads the value
      const body: unknown = JSON.parse(`{"result":"ok","items":[1]}`)
      Assert.isObject(body)
      Assert.isArray(body.items)
      Assert.lengthOf(body.items, 1)
    })

    it("lengthOf, isEmpty and isNotEmpty read a length, a size, or count an iterable", () => {
      Assert.lengthOf([1, 2], 2)
      Assert.lengthOf("abc", 3)
      Assert.lengthOf(new Map([["a", 1]]), 1)
      Assert.lengthOf(new Set([1, 2, 3]), 3)
      Assert.lengthOf(
        (function*() {
          yield 1
        })(),
        1
      )
      assert.strictEqual(
        catchAssertion(() => Assert.lengthOf([1, 2], 3)).message,
        "lengthOf: expected a length of 3, got [1,2] (its length is 2)"
      )
      Assert.isEmpty([])
      Assert.isEmpty("")
      Assert.isEmpty(new Set())
      catchAssertion(() => Assert.isEmpty([0]))
      Assert.isNotEmpty("a")
      Assert.isNotEmpty(new Map([["a", 1]]))
      catchAssertion(() => Assert.isNotEmpty([]))
      catchAssertion(() => Assert.isEmpty(1 as unknown as Array<number>))
    })

    it("validates collection inputs and reports consumed iterators", () => {
      catchAssertion(() => Assert.sameMembers([1], 5 as any))
      catchAssertion(() => (Assert.lengthOf as any)((a: number, b: number) => a + b, 2))
      const error = catchAssertion(() => Assert.sameMembers([1].values(), [2].values()))
      assert.deepStrictEqual(error.actual, [1])
      assert.deepStrictEqual(error.expected, [2])
      assert.include(catchAssertion(() => Assert.lengthOf([1].values(), 2)).message, "expected a length of 2, got 1")
    })

    it("sameMembers compares elements by Equal, in any order, as often as they occur", () => {
      Assert.sameMembers([3, 1, 2], [1, 2, 3])
      Assert.sameMembers([{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 1 }])
      Assert.sameMembers(new Set(["a", "b"]), ["b", "a"])
      Assert.sameMembers([], [])
      Assert.endsWith(
        catchAssertion(() => Assert.sameMembers([1, 1, 2], [1, 2, 2])).message,
        "(missing [2], not expected [1])"
      )
      catchAssertion(() => Assert.sameMembers([1, 2], [1, 2, 3]))
    })

    it("tracks pairs across cycles and still checks siblings", () => {
      const one: Record<string, unknown> = {}
      const two: Record<string, unknown> = {}
      one.next = one
      two.next = { next: two }
      Assert.matchesObject(one, { next: { next: {} } })
      two.next = two
      Assert.matchesObject(one, two)
      two.value = 1
      catchAssertion(() => Assert.matchesObject(one, two))
    })

    it("hides exceptions thrown by getters inside a redactable object", () => {
      const box = Object.defineProperty(new SecretBox("hidden"), "value", {
        get() {
          throw new Error("hidden-field")
        }
      })
      let caught: unknown
      try {
        Assert.matchesObject(box, { value: 1 })
      } catch (error) {
        caught = error
      }
      assert.instanceOf(caught, Error)
      assert.strictEqual(caught.message, "Unable to compare redacted values")
      assert.isUndefined(caught.cause)
    })

    it("matchesObject matches the fields a pattern names, deeply, and ignores the others", () => {
      const error = Object.assign(new CustomError("not found", 404), { path: "/a" })
      Assert.matchesObject(error, { message: "not found", code: 404 })
      Assert.matchesObject(error, { name: "CustomError" })
      Assert.matchesObject({ a: { b: [1, { c: 2, d: 3 }] }, e: 4 }, { a: { b: [1, { c: 2 }] } })
      Assert.matchesObject([{ id: 1, name: "a" }], [{ id: 1 }])
      // anything but a plain object or array compares whole, by Equal
      Assert.matchesObject({ o: Option.some(1), when: new Date(0) }, { o: Option.some(1), when: new Date(0) })

      // an Error's fields deep inside an Exit
      const exit = Exit.die(new TypeError("boom"))
      Assert.matchesObject(exit, {
        cause: { reasons: [{ _tag: "Die", defect: { name: "TypeError", message: "boom" } }] }
      })

      const mismatch = (actual: unknown, expected: { readonly [key: string]: unknown }, note: string) =>
        Assert.endsWith(catchAssertion(() => Assert.matchesObject(actual, expected)).message, `(${note})`)
      mismatch(error, { code: 500 }, "at .code: expected 500, got 404")
      mismatch({ a: { b: 1 } }, { a: { c: 1 } }, "at .a.c: missing")
      mismatch({ a: [1] }, { a: [1, 2] }, "at .a: expected 2 elements, got 1")
      mismatch({ a: 1 }, { a: { b: 1 } }, "at .a: expected an object, got 1")
      mismatch(
        exit,
        { cause: { reasons: [{ defect: { message: "bang" } }] } },
        `at .cause.reasons[0].defect.message: expected "bang", got "boom"`
      )
      Assert.throws(() => Assert.matchesObject({}, new Map() as never), TypeError)
    })

    it("satisfies accepts predicates and refinements and propagates thrown errors", () => {
      const value: unknown = "effect"
      Assert.satisfies(value, Predicate.isString)
      Assert.satisfies(value, (s) => s.length > 0)
      const error = catchAssertion(() => Assert.satisfies(1, (n) => n > 2, "count"))
      assert.strictEqual(error.operator, "satisfies")
      assert.strictEqual(error.actual, 1)
      assert.include(error.message, "count:")
      assert.throws(() =>
        Assert.satisfies(1, () => {
          throw new RangeError("invalid")
        }), RangeError)
    })

    it("containsAll checks membership in one pass and stops once every value is found", () => {
      function* items() {
        yield { id: 2 }
        yield { id: 1 }
        throw new Error("read past the last required element")
      }
      Assert.containsAll(items(), [])
      Assert.containsAll(items(), [{ id: 1 }, { id: 2 }, { id: 1 }])
      Assert.containsAll(new Set([1, 2, 3]), Chunk.make(3, 1))
      const actual = [1, 2]
      const expected = [2, 3]
      const error = catchAssertion(() => Assert.containsAll(actual, expected, "ids"))
      assert.strictEqual(error.operator, "containsAll")
      assert.strictEqual(error.actual, actual)
      assert.strictEqual(error.expected, expected)
      assert.strictEqual(error.message, "ids: missing [3]")
      catchAssertion(() => Assert.containsAll([], [1]))
    })

    it("contains finds an element of any iterable by Equal", () => {
      Assert.contains([1, 2, 3], 2)
      Assert.contains([{ id: 1 }, { id: 2 }], { id: 2 })
      Assert.contains(new Set([Option.some(1)]), Option.some(1))
      Assert.contains(new Map([["a", 1]]), ["a", 1])
      Assert.contains(Chunk.make(1, 2), 2)
      Assert.notContains([1, 2, 3], 4)

      const missing = catchAssertion(() => Assert.contains([1, 2], 3))
      assert.strictEqual(missing.message, "contains: expected an iterable containing 3, got [1,2]")
      Assert.equals(missing.actual, [1, 2])
      Assert.equals(missing.expected, 3)
      catchAssertion(() => Assert.notContains([{ id: 1 }], { id: 1 }))
      catchAssertion(() => (Assert.contains as any)(1, 1))
    })

    it("checks all, some or none of the elements of an iterable", () => {
      Assert.allSatisfy(Chunk.make(1, 2), (n) => n > 0)
      Assert.someSatisfy([{ tag: "a" }, { tag: "b" }], (element) => element.tag === "b")
      Assert.noneSatisfy(new Set([1, 3]), (n) => n % 2 === 0)

      const empty: Array<number> = []
      const unexpected = () => assert.fail("called the predicate for an empty iterable")
      Assert.allSatisfy(empty, unexpected)
      Assert.noneSatisfy(empty, unexpected)
      const error = catchAssertion(() => Assert.someSatisfy(empty, unexpected, "items"))
      assert.strictEqual(error.operator, "someSatisfy")
      assert.strictEqual(error.actual, empty)
      assert.strictEqual(error.message, "items: expected at least one element to satisfy the predicate")
    })

    it("stops at the deciding element without iterating again to report a failure", () => {
      const items = {
        *[Symbol.iterator]() {
          yield 1
          throw new Error("read past the deciding element")
        }
      }
      Assert.someSatisfy(items, (n) => n === 1)
      const all = catchAssertion(() => Assert.allSatisfy(items, (n) => n > 1))
      const none = catchAssertion(() => Assert.noneSatisfy(items, (n) => n === 1))
      assert.strictEqual(all.operator, "allSatisfy")
      assert.strictEqual(none.operator, "noneSatisfy")
      assert.strictEqual(all.actual, items)
      assert.strictEqual(none.actual, items)
    })

    it("fails on a value that is no object or no string", () => {
      const wrong: ReadonlyArray<() => void> = [
        () => (Assert.hasProperty as any)(null, "a"),
        () => (Assert.hasProperty as any)(1, "a", 1),
        () => (Assert.hasTag as any)(null, "Some"),
        () => (Assert.match as any)(null, /null/),
        () => (Assert.notMatch as any)(undefined, /x/),
        () => (Assert.includes as any)(undefined, "x"),
        () => (Assert.notIncludes as any)(1, "x"),
        () => (Assert.startsWith as any)(null, "n"),
        () => (Assert.endsWith as any)({}, "x")
      ]
      wrong.forEach(catchAssertion)
      ;(Assert.notHasProperty as any)(null, "a")
      Assert.isFalse(Object.hasOwn(catchAssertion(() => Assert.unreachable()), "actual"))
    })

    it.effect("checks throws, doesNotThrow, rejects, doesNotReject, and Promise/Effect misuse hints", () =>
      Effect.gen(function*() {
        const err = Assert.throws(() => {
          throw new CustomError("boom", 404)
        }, CustomError)
        Assert.equals(err.code, 404)

        Assert.throws(() => {
          throw new Error("invalid token")
        }, /invalid/)
        catchAssertion(() =>
          Assert.throws(() => {
            throw new Error("invalid token")
          }, /expired/)
        )
        catchAssertion(() =>
          Assert.throws(() => {
            throw new Error("plain")
          }, CustomError)
        )
        catchAssertion(() => Assert.throws(() => 1))

        Assert.throws(() => {
          throw new CustomError("cb", 401)
        }, (e) => {
          Assert.instanceOf(e, CustomError)
          Assert.equals(e.code, 401)
        })

        // Misuse detection: Promise & Effect returned from sync thunk
        assert.include(catchAssertion(() => Assert.throws(() => Promise.resolve(1))).message, "Assert.rejects")
        assert.include(catchAssertion(() => Assert.throws(() => Effect.fail("x"))).message, "never ran")

        Assert.equals(Assert.doesNotThrow(() => 99), 99)
        catchAssertion(() =>
          Assert.doesNotThrow(() => {
            throw new Error("boom")
          })
        )

        const rejErr = yield* Effect.promise(() =>
          Assert.rejects(Promise.reject(new CustomError("async-boom", 503)), CustomError)
        )
        Assert.equals(rejErr.code, 503)
        yield* Effect.promise(() => Assert.rejects(Assert.rejects(Promise.resolve(1)), Assert.AssertionError))

        const resVal = yield* Effect.promise(() => Assert.doesNotReject(() => Promise.resolve("ok")))
        Assert.equals(resVal, "ok")
        yield* Effect.promise(() =>
          Assert.rejects(Assert.doesNotReject(Promise.reject(new Error("no"))), Assert.AssertionError)
        )
      }))

    it("fails Assert.rejects when the thunk throws a matching error synchronously", async () => {
      const error = new Error("sync")
      const result = await Assert.rejects(() => {
        throw error
      }, Error).then(() => undefined, (e) => e)
      assert.instanceOf(result, Assert.AssertionError)
    })

    it.effect("rejects failed Exits returned by validators", () =>
      Effect.gen(function*() {
        const raise = () => {
          throw new Error("boom")
        }
        Assert.throws(raise, () => Exit.succeed(1))
        for (const result of [Effect.fail("invalid"), Effect.die("invalid"), Exit.interrupt()]) {
          const sync = catchAssertion(() => Assert.throws(raise, () => result))
          assert.include(sync.message, "failed Exit")
          const rejection = yield* Effect.promise(() =>
            Assert.rejects(Promise.reject("boom"), async () => result).catch((e) => e)
          )
          assert.instanceOf(rejection, Assert.AssertionError)
          assert.include(rejection.message, "failed Exit")
        }
      }))

    it.effect("fails when a validator returns false, including after awaiting", () =>
      Effect.gen(function*() {
        const error = new Error("boom")
        const raise = () => {
          throw error
        }
        Assert.throws(raise, (e) => e === error)
        const sync = catchAssertion(() => Assert.throws(raise, (e) => e instanceof TypeError, "sync"))
        assert.strictEqual(sync.actual, error)
        assert.include(sync.message, "the validator returned false")
        const rejection = yield* Effect.promise(() =>
          Assert.rejects(Promise.reject(error), async (e) => e instanceof TypeError, "async").catch((e) => e)
        )
        assert.instanceOf(rejection, Assert.AssertionError)
        assert.strictEqual(rejection.actual, error)
        assert.include(rejection.message, "the validator returned false")
      }))

    it.effect("rejects async validators in throws, awaits them in rejects, and flags Promises in doesNotThrow", () =>
      Effect.gen(function*() {
        const asyncValidator = catchAssertion(() =>
          Assert.throws(() => {
            throw new Error("boom")
          }, async () => {})
        )
        assert.include(asyncValidator.message, "Assert.rejects")

        const notThrowPromise = catchAssertion(() => Assert.doesNotThrow(() => Promise.reject(new Error("later"))))
        assert.include(notThrowPromise.message, "Assert.doesNotReject")

        // A value that is an Effect only to be yielded is no un-run Effect: a cli Command, a Config
        const command = Command.make("cli")
        Assert.strictEquals(Assert.doesNotThrow(() => command), command)
        const config = Config.String("HOST")
        Assert.strictEquals(Assert.doesNotThrow(() => config), config)
        Assert.endsWith(
          catchAssertion(() => Assert.doesNotThrow(() => Effect.map(Effect.sync(() => 1), (n) => n))).message,
          "(the function returned an Effect, which never ran)"
        )
        // An Exit is data, not an un-run Effect: doesNotThrow returns it unchanged
        const exit = Exit.succeed(1)
        assert.strictEqual(Assert.doesNotThrow(() => exit), exit)
        const failedExit = Effect.fail("boom")
        assert.strictEqual(Assert.doesNotThrow(() => failedExit), failedExit)

        const passed = yield* Effect.promise(() =>
          Assert.rejects(Promise.reject(new CustomError("x", 418)), async (e) => {
            await Promise.resolve()
            Assert.instanceOf(e, CustomError)
            Assert.equals(e.code, 418)
          })
        )
        Assert.instanceOf(passed, CustomError)

        const failed = yield* Effect.promise(() =>
          Assert.rejects(Promise.reject(new CustomError("x", 418)), async (e) => {
            await Promise.resolve()
            Assert.equals((e as CustomError).code, 500)
          }, "async-validator").then(
            () => undefined,
            (err: unknown) => err
          )
        )
        Assert.instanceOf(failed, Assert.AssertionError)
        Assert.startsWith(failed.message, "async-validator: equals: expected 500, got 418")
      }))

    it.effect("matches a rejection by RegExp, runs a thunk, and flags an Effect that never ran", () =>
      Effect.gen(function*() {
        yield* Effect.promise(() => Assert.rejects(() => Promise.reject(new Error("invalid token")), /invalid/))
        const noMatch = yield* Effect.promise(() =>
          Assert.rejects(() => Promise.reject(new Error("invalid token")), /expired/).then(() => undefined, (e) => e)
        )
        Assert.instanceOf(noMatch, Assert.AssertionError)
        // An async validator may return whatever its last assertion returns
        yield* Effect.promise(() =>
          Assert.rejects(Promise.reject(new Error("x")), async (e) => Assert.match(String(e), /x/))
        )

        const neverRan: ReadonlyArray<() => void> = [
          () =>
            Assert.throws(() => {
              throw new Error("a")
            }, () => Effect.sync(() => {})),
          () => Assert.doesNotThrow(() => Effect.sync(() => {}))
        ]
        for (const call of neverRan) {
          assert.include(catchAssertion(call).message, "Effect")
        }
        const asyncNeverRan = yield* Effect.promise(() =>
          Assert.rejects(Promise.reject(new Error("a")), () => Effect.sync(() => {})).then(() => undefined, (e) => e)
        )
        Assert.instanceOf(asyncNeverRan, Assert.AssertionError)

        // The thrown value stays reachable as the cause of the failure
        const thrown = new Error("invalid token")
        const failed = catchAssertion(() =>
          Assert.throws(() => {
            throw thrown
          }, /expired/)
        )
        Assert.strictEquals(failed.cause, thrown)
      }))

    it.effect("throws and rejects check an error's class and its exact message or a pattern", () =>
      Effect.gen(function*() {
        const boom = () => {
          throw new CustomError("boom: 42", 404)
        }
        const error = Assert.throws(boom, CustomError, "boom: 42")
        Assert.strictEquals(error.code, 404)
        Assert.strictEquals(Assert.throws(boom, CustomError, /boom: \d+/).code, 404)
        Assert.throws(boom, CustomError, undefined, "label")

        // a string is the whole message, not a part of it
        const partial = catchAssertion(() => Assert.throws(boom, CustomError, "boom"))
        assert.strictEqual(partial.message, `throws: expected the error message "boom", got "boom: 42"`)
        Assert.instanceOf(partial.cause, CustomError)
        assert.include(
          catchAssertion(() => Assert.throws(boom, CustomError, /bang/)).message,
          "an error message matching /bang/"
        )
        // the class is checked first, and the label comes fourth
        assert.include(
          catchAssertion(() => Assert.throws(boom, TypeError, "boom: 42")).message,
          "an instance of TypeError"
        )
        Assert.startsWith(catchAssertion(() => Assert.throws(boom, CustomError, "x", "my label")).message, "my label: ")

        const rejected = yield* Effect.promise(() =>
          Assert.rejects(Promise.reject(new CustomError("nope", 1)), CustomError, "nope")
        )
        Assert.strictEquals(rejected.code, 1)
        const failed = yield* Effect.promise(() =>
          Assert.rejects(Promise.reject(new CustomError("nope", 1)), CustomError, /^yes$/, "label").then(
            () => undefined,
            (e: unknown) => e
          )
        )
        Assert.instanceOf(failed, Assert.AssertionError)
        Assert.startsWith(failed.message, "label: expected an error message matching /^yes$/")
      }))

    it("never shows the message of a redactable error", () => {
      class SecretError extends Error {
        [Redactable.symbolRedactable]() {
          return "<redacted-error>"
        }
      }
      const byPattern = catchAssertion(() =>
        Assert.throws(() => {
          throw new SecretError("TOP-SECRET-TOKEN")
        }, /nonmatching/)
      )
      assert.notInclude(byPattern.message, "TOP-SECRET-TOKEN")
      // The error is the value of the failure, never its message alone
      assert.instanceOf(byPattern.actual, SecretError)
      assert.notInclude(JSON.stringify(byPattern), "TOP-SECRET-TOKEN")
      assert.notInclude(JSON.stringify(Schema.encodeSync(Assert.AssertionError)(byPattern)), "TOP-SECRET-TOKEN")
    })

    it.effect("checks error instances using Effect equality and returns the original error", () =>
      Effect.gen(function*() {
        const error = new CustomError("bad input", 400)
        const raise = () => {
          throw error
        }
        assert.strictEqual(Assert.throws(raise, new CustomError("bad input", 400)), error)
        const expected = new CustomError("bad input", 401)
        const mismatch = catchAssertion(() => Assert.throws(raise, expected, "code"))
        assert.strictEqual(mismatch.actual, error)
        assert.strictEqual(mismatch.expected, expected)
        assert.include(mismatch.message, "code:")
        catchAssertion(() => Assert.throws(raise, new Error("bad input")))
        const reason = yield* Effect.promise(() =>
          Assert.rejects(Promise.reject(error), new CustomError("bad input", 400))
        )
        assert.strictEqual(reason, error)
        const failure = yield* Effect.promise(() => Assert.rejects(Promise.reject(error), expected).catch((e) => e))
        assert.instanceOf(failure, Assert.AssertionError)
        assert.strictEqual(failure.actual, error)
      }))

    it.effect("rejects invalid exception expectations", () =>
      Effect.gen(function*() {
        Assert.throws(
          () =>
            Assert.throws(() => {
              throw new Error("a")
            }, "wrong" as any),
          TypeError,
          /Assert\.throws/
        )
        const wrongAsync = yield* Effect.promise(() =>
          Assert.rejects(Promise.reject(new Error("a")), {} as any).then(() => undefined, (e: unknown) => e)
        )
        Assert.instanceOf(wrongAsync, TypeError)
      }))
  })
})
