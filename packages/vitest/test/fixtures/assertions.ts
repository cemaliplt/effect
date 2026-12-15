import { Assert, beforeEach, describe, it, test } from "@effect/vitest"
import { deepStrictEqual } from "@effect/vitest/utils"
import { Effect, Redactable, Schema } from "effect"

class Secret {
  [Redactable.symbolRedactable]() {
    return "masked"
  }
  readonly value = process.env.ASSERT_FIXTURE_VALUE
}

class SecretError extends Error {
  [Redactable.symbolRedactable]() {
    return "masked"
  }
}

const mismatch = () => {
  Assert.equals({ count: 1, secret: new Secret() }, { count: 2, secret: new Secret() })
}

it("plain mismatch", () => {
  deepStrictEqual({ count: 1, secret: new Secret() }, { count: 2, secret: new Secret() })
})
test.runIf(true).each([1])("async mismatch %s", async () => {
  await Promise.resolve()
  mismatch()
})
it.effect("Effect mismatch", () => Effect.sync(mismatch))
it.live("typed assertion", () =>
  Effect.fail(new Assert.AssertionError({ message: "typed failure", actual: new Secret(), expected: "expected" })))
it("redactable cause", () => {
  Assert.doesNotThrow(() => {
    throw new SecretError(process.env.ASSERT_FIXTURE_VALUE)
  })
})
it.effect.prop("property mismatch", [Schema.Boolean], () => Effect.sync(mismatch))

it("non-JSON values", () => {
  deepStrictEqual(
    { map: new Map([["key", 1]]), set: new Set([1]), number: NaN, missing: undefined, big: 1n, zero: -0 },
    { map: new Map([["key", 2]]), set: new Set([2]), number: null, big: 2n, zero: 0 }
  )
})

describe("hook failure", () => {
  beforeEach(async () => {
    await Promise.resolve()
    mismatch()
  })
  it("reports a hook diff", () => {})
})

it("fiber mismatch", () => {
  const fiber = Effect.runFork(Effect.void)
  Object.defineProperty(fiber, "reportingMarker", { value: process.env.ASSERT_FIXTURE_VALUE, enumerable: true })
  Assert.equals(fiber as unknown, 1)
})

describe("fixture hook failure", () => {
  const extended = test.extend("item", () => ({ count: 1, secret: new Secret() }))
  extended.beforeEach(({ item }) => {
    Assert.equals(item, { count: 2, secret: new Secret() })
  })
  extended("reports a fixture hook diff", () => {})
})
