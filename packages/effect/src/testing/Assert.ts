/**
 * Assertions for Effect values and plain JavaScript data. Use them in any
 * test framework or directly in application code.
 *
 * `equals` uses `Equal.equals` by default and accepts a custom `Equivalence`.
 * Use `strictEquals` for identity or supply an `Equivalence` to compare
 * specific fields by your own rules.
 *
 * Assertions such as `isSome`, `isSuccess`, and `isExitSuccess` narrow an
 * `Option`, `Result`, or `Exit` respectively. Their counterparts `some`,
 * `success`, and `exitSuccess` also check the contents. Use `schema` to
 * validate a value and see the full `SchemaIssue` tree on failure.
 *
 * A failed assertion throws an {@link AssertionError}. Its `operator` names
 * the assertion, `actual` and `expected` retain the original values, and
 * `message` describes the mismatch.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Cause from "../Cause.ts"
import * as Effect from "../Effect.ts"
import * as Equal from "../Equal.ts"
import type * as Equivalence from "../Equivalence.ts"
import * as Exit from "../Exit.ts"
import * as Fiber from "../Fiber.ts"
import * as Formatter from "../Formatter.ts"
import * as Hash from "../Hash.ts"
import { withFreshCaches } from "../internal/equal.ts"
import { ownEnumerableKeys } from "../internal/record.ts"
import { type CallSite as Site, capture as captureSite, frames, setStack, stackHeader } from "../internal/stackTrace.ts"
import * as Iterable from "../Iterable.ts"
import * as Option from "../Option.ts"
import * as Order from "../Order.ts"
import * as Predicate from "../Predicate.ts"
import * as Result from "../Result.ts"
import * as Schema from "../Schema.ts"
import * as SchemaAST from "../SchemaAST.ts"
import * as SchemaIssue from "../SchemaIssue.ts"
import * as SchemaParser from "../SchemaParser.ts"
import * as SchemaTransformation from "../SchemaTransformation.ts"
import type * as Types from "../Types.ts"
import * as Internal from "./internal/assert.ts"

// Defect encodes Error.message and Error.stack directly. Check the cause chain
// first, since either can contain text hidden by a Redactable error.
const diagnosticValue = (value: unknown): unknown => {
  if (Fiber.isFiber(value)) return Internal.format(value)
  if (!Predicate.isError(value)) return value
  const seen = new Set<Error>()
  let current: unknown = value
  while (Predicate.isError(current) && !seen.has(current)) {
    if (Internal.isRedactable(current)) return "<redacted>"
    seen.add(current)
    current = current.cause
  }
  return value
}

const encodeValue = Schema.encodeSync(Schema.Defect())
const Value = Schema.Json.pipe(
  Schema.decodeTo(
    Schema.Unknown,
    SchemaTransformation.transform({
      decode: (json): unknown => json,
      encode: (input) => encodeValue(diagnosticValue(input))
    })
  )
)

/**
 * Error thrown by a failed assertion. It preserves the original compared
 * values, the assertion name, and the caller's stack.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class AssertionError extends Schema.TaggedError<AssertionError>(
  "effect/testing/Assert/AssertionError"
)("AssertionError", {
  message: Schema.String,
  actual: Schema.optionalKey(Value),
  expected: Schema.optionalKey(Value),
  operator: Schema.optionalKey(Schema.String),
  stack: Schema.optionalKey(Schema.String),
  cause: Schema.optional(
    Schema.Defect({ includeStack: true }).pipe(
      Schema.decodeTo(
        Schema.Unknown,
        SchemaTransformation.transform({
          decode: (cause) => cause,
          encode: diagnosticValue
        })
      )
    )
  )
}) {
  override toJSON() {
    return Schema.encodeSync(AssertionError)(this)
  }
}

// -----------------------------------------------------------------------------
// Failing
// -----------------------------------------------------------------------------

const restack = (
  fields: ConstructorParameters<typeof AssertionError>[0],
  trace: string
): AssertionError => {
  const error = new AssertionError(fields)
  setStack(error, stackHeader(error.name, fields.message) + trace)
  return error
}

// Keep the assertion on the stack when calling fatal. A tail call can discard
// the boundary before captureStackTrace sees it on JavaScriptCore.
function fatal(boundary: Function | Site, options: Internal.FailureOptions): never {
  const site = typeof boundary === "function" ? captureSite(boundary) : boundary
  throw restack({
    message: Internal.formatMessage(options),
    operator: options.assertion,
    ...("actual" in options ? { actual: options.actual } : {}),
    ...("expected" in options ? { expected: options.expected } : {}),
    ...(options.cause !== undefined ? { cause: options.cause } : {})
  }, frames(site))
}

const fieldsOf = (
  error: AssertionError
): Omit<ConstructorParameters<typeof AssertionError>[0], "message" | "stack"> => ({
  ...(Object.hasOwn(error, "actual") ? { actual: error.actual } : {}),
  ...(Object.hasOwn(error, "expected") ? { expected: error.expected } : {}),
  ...(error.operator !== undefined ? { operator: error.operator } : {}),
  ...(error.cause !== undefined ? { cause: error.cause } : {})
})

/**
 * `error` with `label` in front of its message, raised where it was.
 */
const withLabel = (error: AssertionError, label: string | undefined): AssertionError =>
  label === undefined || label.length === 0
    ? error
    : restack({ ...fieldsOf(error), message: `${label}: ${error.message}` }, frames(error, error.name, error.message))

/**
 * `error` as if it had been raised at `site`.
 */
const atSite = (error: AssertionError, site: Site): AssertionError => {
  const trace = frames(site)
  return trace ? restack({ ...fieldsOf(error), message: error.message }, trace) : error
}

const isAssertionError = (u: unknown): u is AssertionError => u instanceof AssertionError

// -----------------------------------------------------------------------------
// Equal, Equivalence & Hash
// -----------------------------------------------------------------------------

/**
 * `Equal.equals`, except for promises: two promises have no content to
 * compare, so `Equal.equals` calls any two of them equal. They are the same
 * only when they are the same promise.
 */
const equalByTrait = (actual: unknown, expected: unknown): boolean => {
  if (actual === expected) return true
  if (!Predicate.isObjectKeyword(actual) || !Predicate.isObjectKeyword(expected)) return Equal.equals(actual, expected)
  if (actual instanceof Promise && expected instanceof Promise) return false
  return withFreshCaches(() => Equal.equals(actual, expected))
}

const unequalNote = (actual: unknown, expected: unknown): string | undefined =>
  actual instanceof Promise && expected instanceof Promise
    ? "promises are compared by reference — await them first"
    : Internal.detectNotRun(actual, expected)

/**
 * Asserts that `actual` equals `expected` by `Equal.equals`, or by a supplied
 * `Equivalence`.
 *
 * **Details**
 *
 * `Equal.equals` is the equality every Effect data type implements, and it
 * compares plain objects, arrays, `Map`s, `Set`s and `Date`s by structure, so
 * one assertion covers them all.
 *
 * Both arguments share an inferred type. Supply it explicitly when the
 * values have different views of the same data, for example
 * `equals<ReadonlyArray<number>>(actual, expected)`.
 *
 * **Gotchas**
 *
 * - The default comparison uses fresh equality and hash caches for each
 *   assertion, so it observes changes to ordinary arrays and objects.
 *   A supplied equivalence controls its own caching.
 * - A failure against an un-run `Effect`, a `Fiber`, or a `PromiseLike` says
 *   so. Promises passed directly are compared by reference. For nested
 *   promises, supply an equivalence or await the promises first, since
 *   `Equal.equals` can treat distinct promises as equal.
 *
 * **Example** (Comparing a field with signed zero)
 *
 * ```ts import.meta.vitest
 * import { Equivalence } from "effect"
 * import { Assert } from "effect/testing"
 *
 * const equivalence = Equivalence.Struct({ total: Object.is })
 * Assert.equals({ total: -0 }, { total: 0 })
 * Assert.notEquals({ total: -0 }, { total: 0 }, { equivalence })
 * ```
 *
 * @stability unstable
 * @category equality
 * @since 4.3.0
 */
export function equals<A>(
  actual: A,
  expected: A,
  options?: string | {
    readonly message?: string | undefined
    readonly equivalence?: Equivalence.Equivalence<A> | undefined
  }
): void {
  const label = Predicate.isString(options) ? options : options?.message
  const equivalence = Predicate.isObject(options) ? options.equivalence : undefined
  if (equivalence !== undefined) {
    if (!equivalence(actual, expected)) fatal(equals, { assertion: "equals", label, actual, expected })
    return
  }
  if (!equalByTrait(actual, expected)) {
    const note = unequalNote(actual, expected)
    fatal(equals, { assertion: "equals", label, actual, expected, ...(note !== undefined ? { note } : {}) })
  }
}

/**
 * Asserts that `actual` does not equal `expected` by `Equal.equals`, or by a
 * supplied `Equivalence`.
 *
 * **Gotchas**
 *
 * Fails with a hint if `actual` is an un-run `Effect`, a `Fiber`, or a
 * `PromiseLike` compared to an ordinary value other than `null` or
 * `undefined`: left alone, it would always pass.
 *
 * @stability unstable
 * @category equality
 * @since 4.3.0
 */
export function notEquals<A>(
  actual: A,
  expected: A,
  options?: string | {
    readonly message?: string | undefined
    readonly equivalence?: Equivalence.Equivalence<A> | undefined
  }
): void {
  const label = Predicate.isString(options) ? options : options?.message
  const equivalence = Predicate.isObject(options) ? options.equivalence : undefined
  // Without the hint, a value that was never run would pass as "not equal"
  const notRun = equivalence === undefined ? Internal.detectNotRun(actual, expected) : undefined
  const isEqual = equivalence !== undefined ? equivalence(actual, expected) : equalByTrait(actual, expected)
  if (isEqual || notRun !== undefined) {
    fatal(notEquals, {
      assertion: "notEquals",
      label,
      actual,
      expectation: `a value not equal to ${Internal.format(expected)}`,
      ...(notRun !== undefined ? { note: notRun } : {})
    })
  }
}

/**
 * Asserts that `actual` and `expected` have the same `Hash.hash`.
 *
 * **When to use**
 *
 * Use when testing an `Equal` implementation. `Equal.equals` compares
 * hashes before it asks `[Equal.symbol]`, so values whose hashes differ are
 * never equal; this assertion tells that cause apart from a real difference.
 *
 * @stability unstable
 * @category equality
 * @since 4.3.0
 */
export function sameHash<A>(actual: A, expected: A, message?: string): void {
  const [actualHash, expectedHash] = withFreshCaches(() => [Hash.hash(actual), Hash.hash(expected)])
  if (actualHash !== expectedHash) {
    fatal(sameHash, {
      assertion: "sameHash",
      label: message,
      actual,
      expected,
      note: `hash ${actualHash} is not ${expectedHash}`
    })
  }
}

// Only a hint for the message: an `Equal` that throws must not replace the failure.
const equalButDistinct = (actual: unknown, expected: unknown): boolean => {
  if (!Predicate.isObjectKeyword(actual) || !Predicate.isObjectKeyword(expected)) return false
  try {
    return equalByTrait(actual, expected)
  } catch {
    return false
  }
}

const strictNote = (actual: unknown, expected: unknown): { readonly note: string } | undefined =>
  // Only `-0` and `0` are `===` without being the same under `Object.is`
  actual === expected
    ? { note: "-0 and 0 are not the same under Object.is: use equals to compare numbers" }
    : equalButDistinct(actual, expected)
    ? { note: "the values are equal but not the same reference" }
    : undefined

/**
 * Asserts strict identity (`Object.is(actual, expected)`).
 *
 * **Details**
 *
 * The types are checked as for {@link equals}. It does not narrow `actual`:
 * a `let` that a closure changes keeps its type for the next check. To
 * narrow, use the assertion made for it ({@link isTrue}, {@link hasTag},
 * {@link defined}, …).
 *
 * **Gotchas**
 *
 * `Object.is` tells `-0` from `0`, as `===` does not: compare numbers that
 * may be either with {@link equals}.
 *
 * @stability unstable
 * @category equality
 * @since 4.3.0
 */
export function strictEquals<A>(actual: A, expected: A, message?: string): void {
  if (!Object.is(actual, expected)) {
    fatal(strictEquals, {
      assertion: "strictEquals",
      label: message,
      actual,
      expected,
      ...strictNote(actual, expected)
    })
  }
}

/**
 * Asserts that `actual` and `expected` are not strictly identical
 * (`!Object.is(actual, expected)`).
 *
 * @stability unstable
 * @category equality
 * @since 4.3.0
 */
export function notStrictEquals<A>(actual: A, expected: A, message?: string): void {
  if (Object.is(actual, expected)) {
    fatal(notStrictEquals, {
      assertion: "notStrictEquals",
      label: message,
      actual,
      expectation: "a value that is not the same reference"
    })
  }
}

/**
 * Unconditionally fails the current test with an optional message and raw
 * details, returning `never` to narrow control flow.
 *
 * @stability unstable
 * @category equality
 * @since 4.3.0
 */
export function fail(
  message?: string,
  details?: { readonly actual?: unknown; readonly expected?: unknown }
): never {
  fatal(fail, {
    assertion: "fail",
    label: message,
    ...(details !== undefined && Object.hasOwn(details, "actual") ? { actual: details.actual } : {}),
    ...(details !== undefined && Object.hasOwn(details, "expected") ? { expected: details.expected } : {})
  })
}

/**
 * Asserts that a code path is unreachable, failing with the unexpected runtime
 * value if executed.
 *
 * @stability unstable
 * @category equality
 * @since 4.3.0
 */
export function unreachable(value?: never, message?: string): never {
  fatal(unreachable, {
    assertion: "unreachable",
    label: message,
    expectation: "this code not to be reached",
    ...(arguments.length >= 1 ? { actual: value } : {})
  })
}

// -----------------------------------------------------------------------------
// Order
// -----------------------------------------------------------------------------

/**
 * The JavaScript primitives with exactly one natural order. Ordering
 * assertions compare them by `Order.Number`, `Order.BigInt`, `Order.String`
 * and `Order.Date`; every other type passes its own `Order`.
 *
 * **Details**
 *
 * In the natural order `NaN` and an invalid `Date` are never ordered, and
 * values of two kinds (a number and a string) are never compared: both fail
 * the assertion. An `Order` passed explicitly decides on its own.
 *
 * @stability unstable
 * @category utility types
 * @since 4.3.0
 */
export type NaturallyOrdered = number | bigint | string | Date

// One kind at a time: a union of kinds has no natural order, so it widens to `never`.
type WidenOrdered<A> = [A] extends [number] ? number
  : [A] extends [bigint] ? bigint
  : [A] extends [string] ? string
  : [A] extends [Date] ? Date
  : never

/**
 * The `Order` to compare `values` by, or the reason they have no order.
 */
const resolveOrder = (
  assertion: string,
  explicit: Order.Order<any> | undefined,
  values: ReadonlyArray<unknown>
): Order.Order<any> | string => {
  if (explicit !== undefined) return explicit
  const natural = Internal.naturalOrder(values)
  if (natural === undefined) {
    const without = values.find((value) => Internal.primitiveOrder(value) === undefined)
    throw new TypeError(`Assert.${assertion}: ${Internal.kindName(without)} has no natural order, pass { order }`)
  }
  return natural
}

const compareOrdered = (
  boundary: Function,
  assertion: string,
  phrase: string,
  check: (order: Order.Order<any>) => (a: any, b: any) => boolean,
  actual: unknown,
  bound: unknown,
  options?: string | { readonly order: Order.Order<any>; readonly message?: string | undefined }
): void => {
  const label = Predicate.isString(options) ? options : options?.message
  const order = resolveOrder(assertion, Predicate.isObject(options) ? options.order : undefined, [actual, bound])
  if (Predicate.isString(order) || !check(order)(actual, bound)) {
    fatal(boundary, {
      assertion,
      label,
      actual,
      expected: bound,
      expectation: `a value ${phrase} ${Internal.format(bound)}`,
      ...(Predicate.isString(order) ? { note: order } : {})
    })
  }
}

/**
 * Asserts that `actual` is strictly greater than `bound`, by the natural order
 * of a primitive or by a supplied `Order`.
 *
 * @stability unstable
 * @category ordering
 * @since 4.3.0
 */
export function greaterThan<A extends NaturallyOrdered>(
  actual: A,
  bound: WidenOrdered<NoInfer<A>>,
  message?: string
): void
export function greaterThan<A>(
  actual: NoInfer<A>,
  bound: NoInfer<A>,
  options: { readonly order: Order.Order<A>; readonly message?: string | undefined }
): void
export function greaterThan(
  actual: unknown,
  bound: unknown,
  options?: string | { readonly order: Order.Order<any>; readonly message?: string | undefined }
): void {
  compareOrdered(greaterThan, "greaterThan", "greater than", Order.isGreaterThan, actual, bound, options)
}

/**
 * Asserts that `actual` is greater than or equal to `bound`, by the natural
 * order of a primitive or by a supplied `Order`.
 *
 * @stability unstable
 * @category ordering
 * @since 4.3.0
 */
export function greaterThanOrEqualTo<A extends NaturallyOrdered>(
  actual: A,
  bound: WidenOrdered<NoInfer<A>>,
  message?: string
): void
export function greaterThanOrEqualTo<A>(
  actual: NoInfer<A>,
  bound: NoInfer<A>,
  options: { readonly order: Order.Order<A>; readonly message?: string | undefined }
): void
export function greaterThanOrEqualTo(
  actual: unknown,
  bound: unknown,
  options?: string | { readonly order: Order.Order<any>; readonly message?: string | undefined }
): void {
  compareOrdered(
    greaterThanOrEqualTo,
    "greaterThanOrEqualTo",
    "greater than or equal to",
    Order.isGreaterThanOrEqualTo,
    actual,
    bound,
    options
  )
}

/**
 * Alias for {@link greaterThanOrEqualTo}.
 *
 * @stability unstable
 * @category ordering
 * @since 4.3.0
 */
export const atLeast: typeof greaterThanOrEqualTo = greaterThanOrEqualTo

/**
 * Asserts that `actual` is strictly less than `bound`, by the natural order of
 * a primitive or by a supplied `Order`.
 *
 * @stability unstable
 * @category ordering
 * @since 4.3.0
 */
export function lessThan<A extends NaturallyOrdered>(
  actual: A,
  bound: WidenOrdered<NoInfer<A>>,
  message?: string
): void
export function lessThan<A>(
  actual: NoInfer<A>,
  bound: NoInfer<A>,
  options: { readonly order: Order.Order<A>; readonly message?: string | undefined }
): void
export function lessThan(
  actual: unknown,
  bound: unknown,
  options?: string | { readonly order: Order.Order<any>; readonly message?: string | undefined }
): void {
  compareOrdered(lessThan, "lessThan", "less than", Order.isLessThan, actual, bound, options)
}

/**
 * Asserts that `actual` is less than or equal to `bound`, by the natural order
 * of a primitive or by a supplied `Order`.
 *
 * @stability unstable
 * @category ordering
 * @since 4.3.0
 */
export function lessThanOrEqualTo<A extends NaturallyOrdered>(
  actual: A,
  bound: WidenOrdered<NoInfer<A>>,
  message?: string
): void
export function lessThanOrEqualTo<A>(
  actual: NoInfer<A>,
  bound: NoInfer<A>,
  options: { readonly order: Order.Order<A>; readonly message?: string | undefined }
): void
export function lessThanOrEqualTo(
  actual: unknown,
  bound: unknown,
  options?: string | { readonly order: Order.Order<any>; readonly message?: string | undefined }
): void {
  compareOrdered(
    lessThanOrEqualTo,
    "lessThanOrEqualTo",
    "less than or equal to",
    Order.isLessThanOrEqualTo,
    actual,
    bound,
    options
  )
}

/**
 * Alias for {@link lessThanOrEqualTo}.
 *
 * @stability unstable
 * @category ordering
 * @since 4.3.0
 */
export const atMost: typeof lessThanOrEqualTo = lessThanOrEqualTo

/**
 * Asserts that `actual` falls within `[minimum, maximum]` (inclusive by
 * default), by the natural order of a primitive or by a supplied `Order`.
 *
 * @stability unstable
 * @category ordering
 * @since 4.3.0
 */
export function between<A extends NaturallyOrdered>(
  actual: A,
  minimum: WidenOrdered<NoInfer<A>>,
  maximum: WidenOrdered<NoInfer<A>>,
  options?: {
    readonly exclusiveMinimum?: boolean | undefined
    readonly exclusiveMaximum?: boolean | undefined
    readonly message?: string | undefined
  }
): void
export function between<A>(
  actual: NoInfer<A>,
  minimum: NoInfer<A>,
  maximum: NoInfer<A>,
  options: {
    readonly order: Order.Order<A>
    readonly exclusiveMinimum?: boolean | undefined
    readonly exclusiveMaximum?: boolean | undefined
    readonly message?: string | undefined
  }
): void
export function between(
  actual: unknown,
  minimum: unknown,
  maximum: unknown,
  options?: {
    readonly order?: Order.Order<any> | undefined
    readonly exclusiveMinimum?: boolean | undefined
    readonly exclusiveMaximum?: boolean | undefined
    readonly message?: string | undefined
  }
): void {
  const label = options?.message
  const exclusiveMin = options?.exclusiveMinimum === true
  const exclusiveMax = options?.exclusiveMaximum === true
  const order = resolveOrder("between", options?.order, [actual, minimum, maximum])
  const inRange = !Predicate.isString(order) &&
    (exclusiveMin
      ? Order.isGreaterThan(order)(actual, minimum)
      : Order.isGreaterThanOrEqualTo(order)(actual, minimum)) &&
    (exclusiveMax ? Order.isLessThan(order)(actual, maximum) : Order.isLessThanOrEqualTo(order)(actual, maximum))
  if (!inRange) {
    fatal(between, {
      assertion: "between",
      label,
      actual,
      expectation: `a value in ${exclusiveMin ? "(" : "["}${Internal.format(minimum)}, ${Internal.format(maximum)}${
        exclusiveMax ? ")" : "]"
      }`,
      ...(Predicate.isString(order) ? { note: order } : {})
    })
  }
}

/**
 * Asserts that `values` are sorted, by the natural order of a primitive or by
 * a supplied `Order`.
 *
 * **Details**
 *
 * Equal neighbours pass unless `strict` is set, and `reverse` asserts a
 * descending order.
 *
 * @stability unstable
 * @category ordering
 * @since 4.3.0
 */
export function sorted<A extends NaturallyOrdered>(
  values: Iterable<A> & Iterable<WidenOrdered<A>>,
  options?: {
    readonly strict?: boolean | undefined
    readonly reverse?: boolean | undefined
    readonly message?: string | undefined
  }
): void
export function sorted<A>(
  values: Iterable<NoInfer<A>>,
  options: {
    readonly order: Order.Order<A>
    readonly strict?: boolean | undefined
    readonly reverse?: boolean | undefined
    readonly message?: string | undefined
  }
): void
export function sorted(
  values: Iterable<unknown>,
  options?: {
    readonly order?: Order.Order<any> | undefined
    readonly strict?: boolean | undefined
    readonly reverse?: boolean | undefined
    readonly message?: string | undefined
  }
): void {
  requireIterable(sorted, "sorted", values, options?.message)
  const items = Array.from(values)
  if (items.length === 0) return
  const label = options?.message
  const strict = options?.strict === true
  const reverse = options?.reverse === true
  function fail(note: string): never {
    fatal(sorted, {
      assertion: "sorted",
      label,
      actual: items,
      expectation: `values in ${strict ? "strictly " : ""}${reverse ? "descending" : "ascending"} order`,
      note
    })
  }

  const base = resolveOrder("sorted", options?.order, items)
  if (Predicate.isString(base)) fail(base)
  const order = reverse ? Order.flip(base) : base
  const inOrder = strict ? Order.isLessThan(order) : Order.isLessThanOrEqualTo(order)
  for (let i = 1; i < items.length; i++) {
    if (!inOrder(items[i - 1], items[i])) {
      fail(`index ${i - 1} is ${Internal.format(items[i - 1])}, index ${i} is ${Internal.format(items[i])}`)
    }
  }
}

/**
 * Asserts that the number `actual` is within `delta` of `expected`.
 *
 * **Details**
 *
 * `delta` is an absolute tolerance (default `1e-5`), or `{ relative }` for a
 * tolerance relative to the larger magnitude of the two numbers.
 *
 * @stability unstable
 * @category ordering
 * @since 4.3.0
 */
export function closeTo(
  actual: number,
  expected: number,
  delta?: number | { readonly absolute: number } | { readonly relative: number },
  message?: string
): void {
  const relative = Predicate.hasProperty(delta, "relative")
  const tolerance = relative ? delta.relative : Predicate.hasProperty(delta, "absolute") ?
    delta.absolute :
    delta === undefined
    ? 1e-5
    : delta
  if (!Predicate.isNumber(tolerance)) {
    throw new TypeError("Assert.closeTo: expected a number, { absolute: number } or { relative: number }")
  }
  const numeric = Predicate.isNumber(actual) && Predicate.isNumber(expected)
  // A difference that overflows to `Infinity` is within no tolerance
  const difference = numeric ? Math.abs(actual - expected) : Number.NaN
  const passed = numeric && Number.isFinite(tolerance) && tolerance >= 0 && (
    actual === expected || (
      Number.isFinite(difference) &&
      difference <= (relative ? tolerance * Math.max(Math.abs(actual), Math.abs(expected)) : tolerance)
    )
  )
  if (!passed) {
    fatal(closeTo, {
      assertion: "closeTo",
      label: message,
      actual,
      expected,
      expectation: `a number within ${tolerance}${relative ? " (relative)" : ""} of ${expected}`
    })
  }
}

// -----------------------------------------------------------------------------
// Option
// -----------------------------------------------------------------------------

// The assertions on a container (`Option`, `Result`, `Exit`) also
// take `null` and `undefined`, as a lookup returns them, and fail on them. Any
// other value that got past the types (out of `any`, say) fails as well: it
// never passes and never crashes.

/**
 * Asserts that an `Option` is `Some`, narrowing it to `Option.Some<A>`.
 *
 * @stability unstable
 * @category option
 * @since 4.3.0
 */
export function isSome<A>(self: Option.Option<A> | null | undefined, message?: string): asserts self is Option.Some<A> {
  if (!Option.isOption(self) || Option.isNone(self)) {
    fatal(isSome, { assertion: "isSome", label: message, actual: self, expectation: "a Some" })
  }
}

/**
 * Asserts that an `Option` is `None`, narrowing it to `Option.None<A>`.
 *
 * @stability unstable
 * @category option
 * @since 4.3.0
 */
export function isNone<A>(self: Option.Option<A> | null | undefined, message?: string): asserts self is Option.None<A> {
  if (!Option.isOption(self) || Option.isSome(self)) {
    fatal(isNone, { assertion: "isNone", label: message, actual: self, expected: Option.none() })
  }
}

/**
 * Asserts that an `Option` is `Some` and that its value equals `expected` by
 * `Equal.equals`, narrowing it to `Option.Some<A>`.
 *
 * @stability unstable
 * @category option
 * @since 4.3.0
 */
export function some<A>(
  self: Option.Option<A> | null | undefined,
  expected: A,
  message?: string
): asserts self is Option.Some<A> {
  if (!Option.isOption(self) || Option.isNone(self) || !equalByTrait(self.value, expected)) {
    fatal(some, { assertion: "some", label: message, actual: self, expected: Option.some(expected) })
  }
}

// -----------------------------------------------------------------------------
// Result
// -----------------------------------------------------------------------------

/**
 * Asserts that a `Result` is a `Success`, narrowing it to
 * `Result.Success<A, E>`.
 *
 * @stability unstable
 * @category result
 * @since 4.3.0
 */
export function isSuccess<A, E>(
  self: Result.Result<A, E> | null | undefined,
  message?: string
): asserts self is Result.Success<A, E> {
  if (!Result.isResult(self) || Result.isFailure(self)) {
    fatal(isSuccess, {
      assertion: "isSuccess",
      label: message,
      actual: self,
      expectation: "a successful Result"
    })
  }
}

/**
 * Asserts that a `Result` is a `Failure`, narrowing it to
 * `Result.Failure<A, E>`.
 *
 * @stability unstable
 * @category result
 * @since 4.3.0
 */
export function isFailure<A, E>(
  self: Result.Result<A, E> | null | undefined,
  message?: string
): asserts self is Result.Failure<A, E> {
  if (!Result.isResult(self) || Result.isSuccess(self)) {
    fatal(isFailure, { assertion: "isFailure", label: message, actual: self, expectation: "a failed Result" })
  }
}

/**
 * Asserts that a `Result` is a `Success` whose value equals `expected` by
 * `Equal.equals`, narrowing it to `Result.Success<A, E>`.
 *
 * @stability unstable
 * @category result
 * @since 4.3.0
 */
export function success<A, E>(
  self: Result.Result<A, E> | null | undefined,
  expected: A,
  message?: string
): asserts self is Result.Success<A, E> {
  if (!Result.isResult(self) || Result.isFailure(self) || !equalByTrait(self.success, expected)) {
    fatal(success, { assertion: "success", label: message, actual: self, expected: Result.succeed(expected) })
  }
}

/**
 * Asserts that a `Result` is a `Failure` whose error equals `expected` by
 * `Equal.equals`, narrowing it to `Result.Failure<A, E>`.
 *
 * @stability unstable
 * @category result
 * @since 4.3.0
 */
export function failure<A, E>(
  self: Result.Result<A, E> | null | undefined,
  expected: E,
  message?: string
): asserts self is Result.Failure<A, E> {
  if (!Result.isResult(self) || Result.isSuccess(self) || !equalByTrait(self.failure, expected)) {
    fatal(failure, { assertion: "failure", label: message, actual: self, expected: Result.fail(expected) })
  }
}

// -----------------------------------------------------------------------------
// Cause and Exit
// -----------------------------------------------------------------------------

const traceAnnotations: ReadonlySet<string> = new Set([Cause.StackTrace.key, Cause.InterruptorStackTrace.key])

const sameAnnotations = (actual: Cause.Reason<unknown>, expected: Cause.Reason<unknown>): boolean => {
  const actualMap = Cause.reasonAnnotations(actual).mapUnsafe
  const expectedMap = Cause.reasonAnnotations(expected).mapUnsafe
  let checked = 0
  for (const [key, value] of actualMap) {
    if (traceAnnotations.has(key)) continue
    if (!expectedMap.has(key) || !equalByTrait(value, expectedMap.get(key))) return false
    checked++
  }
  let expectedSize = 0
  for (const key of expectedMap.keys()) {
    if (!traceAnnotations.has(key)) expectedSize++
  }
  return checked === expectedSize
}

const sameReason = (actual: Cause.Reason<unknown>, expected: Cause.Reason<unknown>): boolean => {
  if (Cause.isFailReason(actual)) {
    if (!Cause.isFailReason(expected) || !equalByTrait(actual.error, expected.error)) return false
  } else if (Cause.isDieReason(actual)) {
    if (!Cause.isDieReason(expected) || !equalByTrait(actual.defect, expected.defect)) return false
  } else if (!Cause.isInterruptReason(expected) || actual.fiberId !== expected.fiberId) {
    return false
  }
  return sameAnnotations(actual, expected)
}

/**
 * `Cause` equality without the stack traces the runtime attaches to reasons,
 * which no test can reproduce in an expected value.
 */
const sameCause = (actual: Cause.Cause<unknown>, expected: Cause.Cause<unknown>): boolean =>
  actual.reasons.length === expected.reasons.length &&
  actual.reasons.every((reason, i) => sameReason(reason, expected.reasons[i]))

type CauseOrExit = Cause.Cause<unknown> | Exit.Exit<unknown, unknown>

const causeOf = (self: CauseOrExit): Cause.Cause<unknown> =>
  Cause.isCause(self) ? self : Exit.isExit(self) && Exit.isFailure(self) ? self.cause : Cause.empty

/**
 * Asserts that a `Cause` or `Exit` contains at least one typed failure.
 *
 * @stability unstable
 * @category cause
 * @since 4.3.0
 */
export function hasFails(self: CauseOrExit, message?: string): void {
  if (!Cause.hasFails(causeOf(self))) {
    fatal(hasFails, { assertion: "hasFails", label: message, actual: self, expectation: "at least one failure" })
  }
}

/**
 * Asserts that a `Cause` or `Exit` contains at least one defect.
 *
 * @stability unstable
 * @category cause
 * @since 4.3.0
 */
export function hasDies(self: CauseOrExit, message?: string): void {
  if (!Cause.hasDies(causeOf(self))) {
    fatal(hasDies, { assertion: "hasDies", label: message, actual: self, expectation: "at least one defect" })
  }
}

/**
 * Asserts that a `Cause` or `Exit` contains at least one interruption.
 *
 * @stability unstable
 * @category cause
 * @since 4.3.0
 */
export function hasInterrupts(self: CauseOrExit, message?: string): void {
  if (!Cause.hasInterrupts(causeOf(self))) {
    fatal(hasInterrupts, {
      assertion: "hasInterrupts",
      label: message,
      actual: self,
      expectation: "at least one interruption"
    })
  }
}

/**
 * Asserts that a `Cause` or `Exit` contains one or more interruptions
 * and no other reasons.
 *
 * @stability unstable
 * @category cause
 * @since 4.3.0
 */
export function hasInterruptsOnly(self: CauseOrExit, message?: string): void {
  if (!Cause.hasInterruptsOnly(causeOf(self))) {
    fatal(hasInterruptsOnly, {
      assertion: "hasInterruptsOnly",
      label: message,
      actual: self,
      expectation: "one or more interruptions and no other reasons"
    })
  }
}

const checkCause = (
  boundary: Function,
  assertion: string,
  actual: Cause.Cause<unknown>,
  expected: Cause.Cause<unknown>,
  label: string | undefined
): void => {
  if (!Cause.isCause(actual) || !Cause.isCause(expected) || !sameCause(actual, expected)) {
    fatal(boundary, { assertion, label, actual, expected })
  }
}

/**
 * Asserts that two causes have the same reasons in the same order. Compares
 * errors and defects with `Equal.equals` and ignores runtime stack trace
 * annotations, as in {@link exitFailure}.
 *
 * @stability unstable
 * @category cause
 * @since 4.3.0
 */
export function causeEquals<E>(actual: Cause.Cause<E>, expected: Cause.Cause<E>, message?: string): void {
  checkCause(causeEquals, "causeEquals", actual, expected, message)
}

/**
 * Asserts that `self` equals `Cause.fail(error)` under {@link causeEquals}.
 * Use {@link hasFails} when other reasons are allowed.
 *
 * @stability unstable
 * @category cause
 * @since 4.3.0
 */
export function causeFail<E>(self: Cause.Cause<E>, error: E, message?: string): void {
  checkCause(causeFail, "causeFail", self, Cause.fail(error), message)
}

/**
 * Asserts that `self` equals `Cause.die(defect)` under {@link causeEquals}.
 * Use {@link hasDies} when other reasons are allowed.
 *
 * @stability unstable
 * @category cause
 * @since 4.3.0
 */
export function causeDie(self: Cause.Cause<unknown>, defect: unknown, message?: string): void {
  checkCause(causeDie, "causeDie", self, Cause.die(defect), message)
}

/**
 * Asserts that an `Exit` is a `Success`, narrowing it to `Exit.Success<A, E>`.
 *
 * @stability unstable
 * @category exit
 * @since 4.3.0
 */
export function isExitSuccess<A, E>(
  self: Exit.Exit<A, E> | null | undefined,
  message?: string
): asserts self is Exit.Success<A, E> {
  if (!Exit.isExit(self) || Exit.isFailure(self)) {
    fatal(isExitSuccess, {
      assertion: "isExitSuccess",
      label: message,
      actual: self,
      expectation: "a successful Exit"
    })
  }
}

/**
 * Asserts that an `Exit` is a `Failure`, narrowing it to `Exit.Failure<A, E>`.
 *
 * @stability unstable
 * @category exit
 * @since 4.3.0
 */
export function isExitFailure<A, E>(
  self: Exit.Exit<A, E> | null | undefined,
  message?: string
): asserts self is Exit.Failure<A, E> {
  if (!Exit.isExit(self) || Exit.isSuccess(self)) {
    fatal(isExitFailure, {
      assertion: "isExitFailure",
      label: message,
      actual: self,
      expectation: "a failed Exit"
    })
  }
}

/**
 * Asserts that an `Exit` is a `Success` whose value equals `expected` by
 * `Equal.equals`, narrowing it to `Exit.Success<A, E>`.
 *
 * @stability unstable
 * @category exit
 * @since 4.3.0
 */
export function exitSuccess<A, E>(
  self: Exit.Exit<A, E> | null | undefined,
  expected: A,
  message?: string
): asserts self is Exit.Success<A, E> {
  if (!Exit.isExit(self) || Exit.isFailure(self) || !equalByTrait(self.value, expected)) {
    fatal(exitSuccess, {
      assertion: "exitSuccess",
      label: message,
      actual: self,
      expected: Exit.succeed(expected)
    })
  }
}

/**
 * Asserts that an `Exit` is a `Failure` whose cause equals `expected`,
 * narrowing it to `Exit.Failure<A, E>`.
 *
 * **Details**
 *
 * The causes have the same reasons in the same order, with errors and
 * defects compared by `Equal.equals`. The stack traces that the runtime
 * attaches to reasons (`Cause.StackTrace`, `Cause.InterruptorStackTrace`) are
 * ignored, so the exit of a traced effect matches a bare `Cause.fail(error)`;
 * every other annotation is compared.
 *
 * @stability unstable
 * @category exit
 * @since 4.3.0
 */
export function exitFailure<A, E>(
  self: Exit.Exit<A, E> | null | undefined,
  expected: Cause.Cause<E>,
  message?: string
): asserts self is Exit.Failure<A, E> {
  checkExitFailure(exitFailure, "exitFailure", self, expected, message)
}

/**
 * Asserts that `self` failed with exactly `Cause.fail(error)`, ignoring
 * runtime stack traces as in {@link exitFailure}.
 *
 * @stability unstable
 * @category exit
 * @since 4.3.0
 */
export function exitFail<A, E>(
  self: Exit.Exit<A, E> | null | undefined,
  error: E,
  message?: string
): asserts self is Exit.Failure<A, E> {
  checkExitFailure(exitFail, "exitFail", self, Cause.fail(error), message)
}

/**
 * Asserts that `self` failed with exactly `Cause.die(defect)`, ignoring
 * runtime stack traces as in {@link exitFailure}.
 *
 * @stability unstable
 * @category exit
 * @since 4.3.0
 */
export function exitDie<A, E>(
  self: Exit.Exit<A, E> | null | undefined,
  defect: unknown,
  message?: string
): asserts self is Exit.Failure<A, E> {
  checkExitFailure(exitDie, "exitDie", self, Cause.die(defect), message)
}

const checkExitFailure = (
  boundary: Function,
  assertion: string,
  actual: Exit.Exit<unknown, unknown> | null | undefined,
  expected: Cause.Cause<unknown>,
  label: string | undefined
): void => {
  if (!Exit.isExit(actual) || Exit.isSuccess(actual) || !sameCause(actual.cause, expected)) {
    fatal(boundary, { assertion, label, actual, expected: Exit.failCause(expected) })
  }
}

// -----------------------------------------------------------------------------
// Schema
// -----------------------------------------------------------------------------

// Every issue, not only the first, each with the input it rejected.
const schemaParseOptions: SchemaAST.ParseOptions = { errors: "all", reportInput: true }

// Issue formatters print a failing field independently of its parent. Stop at
// a redaction boundary while keeping paths and unrelated failures intact.
const redactIssue = (issue: SchemaIssue.Issue): SchemaIssue.Issue => {
  if (SchemaIssue.hasInput(issue) && Internal.isRedactable(issue.input)) {
    return new SchemaIssue.InvalidValue({ message: "Invalid redacted value" })
  }
  switch (issue._tag) {
    case "Pointer":
      return new SchemaIssue.Pointer(issue.path, redactIssue(issue.issue))
    case "Composite": {
      const [first, ...rest] = issue.issues
      return new SchemaIssue.Composite(
        issue.ast,
        [redactIssue(first), ...rest.map(redactIssue)],
        issue.input,
        schemaParseOptions
      )
    }
    case "AnyOf":
      return new SchemaIssue.AnyOf(issue.ast, issue.issues.map(redactIssue), issue.input, schemaParseOptions)
    case "Filter":
      return new SchemaIssue.Filter(issue.filter, redactIssue(issue.issue), issue.input, schemaParseOptions)
    case "Encoding":
      return new SchemaIssue.Encoding(issue.ast, redactIssue(issue.issue), issue.input, schemaParseOptions)
    default:
      return issue
  }
}

/**
 * Asserts that `value` is what `self` describes, narrowing it to the
 * schema's `Type`.
 *
 * **Details**
 *
 * The value is checked against the decoded side of the schema, as `Schema.is`
 * checks it, and nothing is decoded. On a mismatch the `cause` of the failure
 * is a `Schema.SchemaError` with the whole `SchemaIssue` tree as its `issue`:
 * every issue and not only the first, each with the input it rejected. The
 * message is that tree formatted. Redactable inputs are reported as a single
 * issue without their field values.
 *
 * @stability unstable
 * @category schema
 * @since 4.3.0
 */
export function schema<S extends Schema.Constraint>(
  self: S,
  value: unknown,
  message?: string
): asserts value is S["Type"] {
  const issue = SchemaParser._issue<S["Type"]>(SchemaAST.toType(self.ast))(value, schemaParseOptions)
  if (issue !== undefined) {
    const cause = new Schema.SchemaError(redactIssue(issue))
    fatal(schema, { assertion: "schema", label: message, actual: value, reason: cause.message, cause })
  }
}

// -----------------------------------------------------------------------------
// General JS / TS Assertions
// -----------------------------------------------------------------------------

/**
 * Asserts that a condition is `true`, narrowing through it as an `if` does.
 *
 * **Details**
 *
 * `Assert.isTrue(Option.isSome(x))` narrows `x` to `Some`, and
 * `Assert.isTrue(flag)` narrows `flag` to `true`. Only `true` passes: `null`
 * and `undefined` fail.
 *
 * @stability unstable
 * @category boolean
 * @since 4.3.0
 */
export function isTrue(self: boolean | null | undefined, message?: string): asserts self
export function isTrue(self: unknown, message?: string): asserts self is true
export function isTrue(self: unknown, message?: string): void {
  if (self !== true) {
    fatal(isTrue, { assertion: "isTrue", label: message, actual: self, expected: true })
  }
}

/**
 * Asserts that a boolean is `false`, narrowing it to literal `false`.
 *
 * **Details**
 *
 * Only `false` passes: `null` and `undefined` fail.
 *
 * @stability unstable
 * @category boolean
 * @since 4.3.0
 */
export function isFalse(self: unknown, message?: string): asserts self is false {
  if (self !== false) {
    fatal(isFalse, { assertion: "isFalse", label: message, actual: self, expected: false })
  }
}

/**
 * Asserts that `self` is truthy (`Boolean(self) === true`), narrowing out
 * falsy union members.
 *
 * @stability unstable
 * @category boolean
 * @since 4.3.0
 */
export function ok<A>(self: A, message?: string): asserts self {
  if (!self) {
    fatal(ok, { assertion: "ok", label: message, actual: self, expectation: "a truthy value" })
  }
}

/**
 * Alias for {@link ok}.
 *
 * @stability unstable
 * @category boolean
 * @since 4.3.0
 */
export const truthy: <A>(self: A, message?: string) => asserts self = ok

/**
 * Asserts that `self` is falsy (`Boolean(self) === false`).
 *
 * @stability unstable
 * @category boolean
 * @since 4.3.0
 */
export function falsy(self: unknown, message?: string): void {
  if (self) {
    fatal(falsy, { assertion: "falsy", label: message, actual: self, expectation: "a falsy value" })
  }
}

/**
 * Asserts that `self` is not `undefined`, narrowing it to
 * `Exclude<A, undefined>`.
 *
 * @stability unstable
 * @category nullability
 * @since 4.3.0
 */
export function defined<A>(self: A, message?: string): asserts self is Exclude<A, undefined> {
  if (Predicate.isUndefined(self)) {
    fatal(defined, { assertion: "defined", label: message, actual: self, expectation: "a defined value" })
  }
}

/**
 * Asserts that `self` is neither `null` nor `undefined`, and returns it.
 *
 * **When to use**
 *
 * Use when a lookup is passed straight on, inside an expression, where an
 * assertion that narrows cannot go.
 *
 * **Example** (Using a lookup inline)
 *
 * ```ts import.meta.vitest
 * import { Assert } from "effect/testing"
 *
 * const scores = new Map([["ada", 3]])
 * Assert.strictEquals(Assert.present(scores.get("ada")) + 1, 4)
 * ```
 *
 * @stability unstable
 * @category nullability
 * @since 4.3.0
 */
export function present<A>(self: A, message?: string): NonNullable<A> {
  if (self === null || self === undefined) {
    fatal(present, {
      assertion: "present",
      label: message,
      actual: self,
      expectation: "a value other than null or undefined"
    })
  }
  return self
}

/**
 * Asserts that `self` is `undefined`, narrowing it to `undefined`.
 *
 * @stability unstable
 * @category nullability
 * @since 4.3.0
 */
export function isUndefined(self: unknown, message?: string): asserts self is undefined {
  if (!Predicate.isUndefined(self)) {
    fatal(isUndefined, { assertion: "isUndefined", label: message, actual: self, expected: undefined })
  }
}

/**
 * Asserts that `self` is `null`, narrowing it to `null`.
 *
 * @stability unstable
 * @category nullability
 * @since 4.3.0
 */
export function isNull(self: unknown, message?: string): asserts self is null {
  if (!Predicate.isNull(self)) {
    fatal(isNull, { assertion: "isNull", label: message, actual: self, expected: null })
  }
}

/**
 * Asserts that `self` is not `null`, narrowing it to `Exclude<A, null>`.
 *
 * @stability unstable
 * @category nullability
 * @since 4.3.0
 */
export function notNull<A>(self: A, message?: string): asserts self is Exclude<A, null> {
  if (Predicate.isNull(self)) {
    fatal(notNull, {
      assertion: "notNull",
      label: message,
      actual: self,
      expectation: "a value other than null"
    })
  }
}

/**
 * Asserts that `self` is neither `null` nor `undefined`, narrowing it to
 * `NonNullable<A>`.
 *
 * @stability unstable
 * @category nullability
 * @since 4.3.0
 */
export function notNullish<A>(self: A, message?: string): asserts self is NonNullable<A> {
  if (Predicate.isNullish(self)) {
    fatal(notNullish, {
      assertion: "notNullish",
      label: message,
      actual: self,
      expectation: "a value other than null or undefined"
    })
  }
}

/**
 * Asserts that `self` is `null` or `undefined`, narrowing it to
 * `null | undefined`.
 *
 * @stability unstable
 * @category nullability
 * @since 4.3.0
 */
export function nullish(self: unknown, message?: string): asserts self is null | undefined {
  if (Predicate.isNotNullish(self)) {
    fatal(nullish, { assertion: "nullish", label: message, actual: self, expectation: "null or undefined" })
  }
}

/**
 * Asserts that `self` satisfies `predicate`. A refinement also narrows the
 * type of `self`.
 *
 * **Example** (Checking a decoded value)
 *
 * ```ts import.meta.vitest
 * import { Predicate } from "effect"
 * import { Assert } from "effect/testing"
 *
 * const value: unknown = "ok"
 * Assert.satisfies(value, Predicate.isString)
 * Assert.strictEquals(value.length, 2)
 * ```
 *
 * @stability unstable
 * @category guards
 * @since 4.3.0
 */
export function satisfies<A, B extends A>(
  self: A,
  predicate: Predicate.Refinement<A, B>,
  message?: string
): asserts self is B
export function satisfies<A>(self: A, predicate: Predicate.Predicate<A>, message?: string): void
export function satisfies<A>(self: A, predicate: Predicate.Predicate<A>, message?: string): void {
  if (!predicate(self)) {
    fatal(satisfies, {
      assertion: "satisfies",
      label: message,
      actual: self,
      expectation: "a value satisfying the predicate"
    })
  }
}

/**
 * Asserts that `self` is a string, narrowing it to `string`.
 *
 * @stability unstable
 * @category types
 * @since 4.3.0
 */
export function isString(self: unknown, message?: string): asserts self is string {
  if (!Predicate.isString(self)) {
    fatal(isString, { assertion: "isString", label: message, actual: self, expectation: "a string" })
  }
}

/**
 * Asserts that `self` is a number, narrowing it to `number`.
 *
 * **Gotchas**
 *
 * `NaN` is a number and passes: check for it with {@link isNaN}, or compare
 * with {@link equals}.
 *
 * @stability unstable
 * @category types
 * @since 4.3.0
 */
export function isNumber(self: unknown, message?: string): asserts self is number {
  if (!Predicate.isNumber(self)) {
    fatal(isNumber, { assertion: "isNumber", label: message, actual: self, expectation: "a number" })
  }
}

/**
 * Asserts that `self` is a boolean, narrowing it to `boolean`.
 *
 * @stability unstable
 * @category types
 * @since 4.3.0
 */
export function isBoolean(self: unknown, message?: string): asserts self is boolean {
  if (!Predicate.isBoolean(self)) {
    fatal(isBoolean, { assertion: "isBoolean", label: message, actual: self, expectation: "a boolean" })
  }
}

/**
 * Asserts that `self` is an array (`Array.isArray`), narrowing it to
 * `ReadonlyArray<unknown>`, or to the array members of its type.
 *
 * @stability unstable
 * @category types
 * @since 4.3.0
 */
export function isArray(self: unknown, message?: string): asserts self is ReadonlyArray<unknown> {
  if (!Array.isArray(self)) {
    fatal(isArray, { assertion: "isArray", label: message, actual: self, expectation: "an array" })
  }
}

/**
 * Asserts that `self` is an object other than an array or a function, as
 * `Predicate.isObject` checks, and makes its properties readable.
 *
 * **Example** (Reading a decoded body)
 *
 * ```ts import.meta.vitest
 * import { Assert } from "effect/testing"
 *
 * const body: unknown = JSON.parse(`{"result":"ok"}`)
 * Assert.isObject(body)
 * Assert.strictEquals(body.result, "ok")
 * ```
 *
 * @stability unstable
 * @category types
 * @since 4.3.0
 */
export function isObject(self: unknown, message?: string): asserts self is Record<PropertyKey, unknown> {
  if (!Predicate.isObject(self)) {
    fatal(isObject, {
      assertion: "isObject",
      label: message,
      actual: self,
      expectation: "an object other than an array or a function"
    })
  }
}

/**
 * Asserts that `self` is `NaN` (`Number.isNaN`).
 *
 * @stability unstable
 * @category types
 * @since 4.3.0
 */
export function isNaN(self: unknown, message?: string): void {
  if (!Number.isNaN(self)) {
    fatal(isNaN, { assertion: "isNaN", label: message, actual: self, expected: Number.NaN })
  }
}

/**
 * Asserts that `value` is an instance of `constructor`, narrowing it to
 * `InstanceType<C>`.
 *
 * @stability unstable
 * @category types
 * @since 4.3.0
 */
export function instanceOf<C extends abstract new(...args: ReadonlyArray<any>) => any>(
  value: unknown,
  constructor: C,
  message?: string
): asserts value is InstanceType<C> {
  if (!(value instanceof constructor)) {
    fatal(instanceOf, {
      assertion: "instanceOf",
      label: message,
      actual: value,
      expectation: `an instance of ${constructor.name || "the constructor"}`
    })
  }
}

/**
 * Asserts that `value` is not an instance of `constructor`. The type of
 * `value` stays unchanged because unrelated classes can share the same shape.
 *
 * @stability unstable
 * @category types
 * @since 4.3.0
 */
export function notInstanceOf(
  value: unknown,
  constructor: abstract new(...args: ReadonlyArray<any>) => unknown,
  message?: string
): void {
  if (value instanceof constructor) {
    fatal(notInstanceOf, {
      assertion: "notInstanceOf",
      label: message,
      actual: value,
      expectation: `a value that is not an instance of ${constructor.name || "the constructor"}`
    })
  }
}

// Only a single known key can establish that a particular property is defined.
type DefinedProperty<A, K extends PropertyKey> = K extends PropertyKey ? {} extends Record<K, unknown> ? object
  : { readonly [P in K]: P extends keyof A ? Exclude<A[P], undefined> : unknown }
  : never

/**
 * Asserts that `self` has property `key`, holding a value other than
 * `undefined`, and narrows `self[key]` to `Exclude<A[K], undefined>`
 * (distributing safely when `K` is a union of keys).
 *
 * **Details**
 *
 * `self` may be any value, `unknown` and JSON values included: one that is
 * not an object fails. To check what the property holds, use
 * {@link propertyEquals}.
 *
 * @stability unstable
 * @category objects
 * @since 4.3.0
 */
export function hasProperty<A, const K extends PropertyKey>(
  self: A,
  key: K,
  message?: string
): asserts self is A & DefinedProperty<A, K> {
  if (!Predicate.hasProperty(self, key)) {
    fatal(hasProperty, {
      assertion: "hasProperty",
      label: message,
      actual: self,
      expectation: `an object with property ${Formatter.formatPropertyKey(key)}`
    })
  }
  const value = self[key]
  if (value === undefined) {
    fatal(hasProperty, {
      assertion: "hasProperty",
      label: message,
      // A redactable object is reported whole, so its formatter decides what shows.
      actual: Internal.isRedactable(self) ? self : value,
      expectation: `property ${Formatter.formatPropertyKey(key)} to be defined`
    })
  }
}

/**
 * Asserts that `self` has property `key` and its value equals `expected` by
 * `Equal.equals`. A property holding `undefined` can match, but a missing
 * property always fails.
 *
 * **Example** (Checking a field in a decoded response)
 *
 * ```ts import.meta.vitest
 * import { Assert } from "effect/testing"
 *
 * const response: unknown = JSON.parse(`{"status":"ok"}`)
 * Assert.propertyEquals(response, "status", "ok")
 * ```
 *
 * @stability unstable
 * @category objects
 * @since 4.3.0
 */
export function propertyEquals(
  self: unknown,
  key: PropertyKey,
  expected: unknown,
  message?: string
): void {
  if (!Predicate.hasProperty(self, key)) {
    fatal(propertyEquals, {
      assertion: "propertyEquals",
      label: message,
      actual: self,
      expectation: `an object with property ${Formatter.formatPropertyKey(key)}`
    })
  }
  const value = self[key]
  if (!equalByTrait(value, expected)) {
    fatal(propertyEquals, {
      assertion: "propertyEquals",
      label: message,
      // A redactable object is reported whole, so its formatter decides what shows.
      actual: Internal.isRedactable(self) ? self : value,
      expected,
      expectation: `property ${Formatter.formatPropertyKey(key)} to equal ${Internal.format(expected)}`
    })
  }
}

/**
 * Asserts that `self` does not have property `key` (`!(key in self)`).
 *
 * @stability unstable
 * @category objects
 * @since 4.3.0
 */
export function notHasProperty(self: unknown, key: PropertyKey, message?: string): void {
  if (Predicate.hasProperty(self, key)) {
    fatal(notHasProperty, {
      assertion: "notHasProperty",
      label: message,
      actual: Internal.isRedactable(self) ? self : self[key],
      expectation: `no property ${Formatter.formatPropertyKey(key)}`
    })
  }
}

/**
 * Asserts that a tagged value has `_tag === expectedTag`, narrowing it to the
 * matching union member.
 *
 * **Details**
 *
 * `_tag` is the discriminant every Effect sum type and tagged class shares, so
 * this narrows an `Option`, a `Result`, an `Exit`, a `Data.TaggedEnum` member,
 * or a tagged error alike.
 *
 * @stability unstable
 * @category objects
 * @since 4.3.0
 */
export function hasTag<A extends { readonly _tag: string }, const T extends A["_tag"]>(
  self: A | null | undefined,
  expectedTag: T,
  message?: string
): asserts self is A & { readonly _tag: T } {
  if (!Predicate.isObjectKeyword(self)) {
    fatal(hasTag, {
      assertion: "hasTag",
      label: message,
      actual: self,
      expectation: `a value tagged ${expectedTag}`
    })
  }
  if (self._tag !== expectedTag) {
    fatal(hasTag, { assertion: "hasTag", label: message, actual: self._tag, expected: expectedTag })
  }
}

/**
 * Asserts that a tagged value has a tag other than `excludedTag` without
 * narrowing its type.
 *
 * **Details**
 *
 * `null` and `undefined` fail, as for {@link hasTag}.
 *
 * @stability unstable
 * @category objects
 * @since 4.3.0
 */
export function notHasTag<A extends { readonly _tag: string }>(
  self: A | null | undefined,
  excludedTag: A["_tag"],
  message?: string
): void {
  if (!Predicate.isObjectKeyword(self)) {
    fatal(notHasTag, {
      assertion: "notHasTag",
      label: message,
      actual: self,
      expectation: `a value not tagged ${excludedTag}`
    })
  }
  if (Predicate.isTagged(self, excludedTag)) {
    fatal(notHasTag, {
      assertion: "notHasTag",
      label: message,
      actual: self._tag,
      expectation: `a tag other than ${Internal.format(excludedTag)}`
    })
  }
}

const statelessRegExp = (pattern: RegExp): RegExp => new RegExp(pattern.source, pattern.flags)

/** Fails a string assertion given something else. */
const requireString = (boundary: Function, assertion: string, actual: unknown, message: string | undefined): void => {
  if (!Predicate.isString(actual)) fatal(boundary, { assertion, label: message, actual, expectation: "a string" })
}

/**
 * Asserts that `actual` matches `pattern` without mutating `pattern.lastIndex`
 * and returns the `RegExpExecArray`.
 *
 * @stability unstable
 * @category strings
 * @since 4.3.0
 */
export function match(actual: string, pattern: RegExp, message?: string): RegExpExecArray {
  const found = Predicate.isString(actual) ? statelessRegExp(pattern).exec(actual) : null
  if (found === null) {
    fatal(match, {
      assertion: "match",
      label: message,
      actual,
      expectation: `a string matching ${String(pattern)}`
    })
  }
  return found
}

/**
 * Asserts that `actual` does not match `pattern` without mutating
 * `pattern.lastIndex`.
 *
 * @stability unstable
 * @category strings
 * @since 4.3.0
 */
export function notMatch(actual: string, pattern: RegExp, message?: string): void {
  requireString(notMatch, "notMatch", actual, message)
  const found = statelessRegExp(pattern).exec(actual)
  if (found !== null) {
    fatal(notMatch, {
      assertion: "notMatch",
      label: message,
      actual,
      expectation: `a string not matching ${String(pattern)}`,
      note: `matched ${Internal.format(found[0])}`
    })
  }
}

/**
 * Asserts that the string `actual` contains `substring`.
 *
 * @stability unstable
 * @category strings
 * @since 4.3.0
 */
export function includes(actual: string, substring: string, message?: string): void {
  requireString(includes, "includes", actual, message)
  if (!actual.includes(substring)) {
    fatal(includes, {
      assertion: "includes",
      label: message,
      actual,
      expected: substring,
      expectation: `a string including ${Internal.format(substring)}`
    })
  }
}

/**
 * Asserts that the string `actual` does not contain `substring`.
 *
 * @stability unstable
 * @category strings
 * @since 4.3.0
 */
export function notIncludes(actual: string, substring: string, message?: string): void {
  requireString(notIncludes, "notIncludes", actual, message)
  if (actual.includes(substring)) {
    fatal(notIncludes, {
      assertion: "notIncludes",
      label: message,
      actual,
      expectation: `a string not including ${Internal.format(substring)}`
    })
  }
}

/**
 * Asserts that `actual` starts with `prefix`.
 *
 * @stability unstable
 * @category strings
 * @since 4.3.0
 */
export function startsWith(actual: string, prefix: string, message?: string): void {
  requireString(startsWith, "startsWith", actual, message)
  if (!actual.startsWith(prefix)) {
    fatal(startsWith, {
      assertion: "startsWith",
      label: message,
      actual,
      expected: prefix,
      expectation: `a string starting with ${Internal.format(prefix)}`
    })
  }
}

/**
 * Asserts that `actual` ends with `suffix`.
 *
 * @stability unstable
 * @category strings
 * @since 4.3.0
 */
export function endsWith(actual: string, suffix: string, message?: string): void {
  requireString(endsWith, "endsWith", actual, message)
  if (!actual.endsWith(suffix)) {
    fatal(endsWith, {
      assertion: "endsWith",
      label: message,
      actual,
      expected: suffix,
      expectation: `a string ending with ${Internal.format(suffix)}`
    })
  }
}

// -----------------------------------------------------------------------------
// Collections
// -----------------------------------------------------------------------------

/** Fails a collection assertion given something that is not iterable. */
const requireIterable = (boundary: Function, assertion: string, actual: unknown, message: string | undefined): void => {
  if (!Predicate.isIterable(actual)) fatal(boundary, { assertion, label: message, actual, expectation: "an iterable" })
}

/**
 * Asserts that an iterable (an array, a `Set`, a `Map`'s entries, any
 * `Iterable`) has an element equal to `element` by `Equal.equals`.
 *
 * @stability unstable
 * @category collections
 * @since 4.3.0
 */
export function contains<A>(self: Iterable<A>, element: A, message?: string): void {
  requireIterable(contains, "contains", self, message)
  if (!Iterable.some(self, (a) => equalByTrait(a, element))) {
    fatal(contains, {
      assertion: "contains",
      label: message,
      actual: self,
      expected: element,
      expectation: `an iterable containing ${Internal.format(element)}`
    })
  }
}

/**
 * Asserts that `actual` contains every element of `expected` by `Equal.equals`,
 * in any order. A single match covers repeated expectations. Use
 * {@link sameMembers} to compare counts and reject extra elements.
 *
 * @stability unstable
 * @category collections
 * @since 4.3.0
 */
export function containsAll<A>(actual: Iterable<A>, expected: Iterable<A>, message?: string): void {
  requireIterable(containsAll, "containsAll", actual, message)
  requireIterable(containsAll, "containsAll", expected, message)
  let missing = Array.from(expected)
  if (missing.length === 0) return
  for (const element of actual) {
    missing = missing.filter((value) => !equalByTrait(element, value))
    if (missing.length === 0) return
  }
  fatal(containsAll, {
    assertion: "containsAll",
    label: message,
    actual,
    expected,
    reason: `missing ${Internal.format(missing)}`
  })
}

/**
 * Asserts that an iterable has no element equal to `element` by
 * `Equal.equals`.
 *
 * @stability unstable
 * @category collections
 * @since 4.3.0
 */
export function notContains<A>(self: Iterable<A>, element: A, message?: string): void {
  requireIterable(notContains, "notContains", self, message)
  if (Iterable.some(self, (a) => equalByTrait(a, element))) {
    fatal(notContains, {
      assertion: "notContains",
      label: message,
      actual: self,
      expectation: `an iterable not containing ${Internal.format(element)}`
    })
  }
}

/**
 * Asserts that every element of `self` satisfies `predicate`. Stops at the
 * first element that fails. An empty iterable passes.
 *
 * @see {@link someSatisfy}
 * @see {@link noneSatisfy}
 * @stability unstable
 * @category collections
 * @since 4.3.0
 */
export function allSatisfy<A>(self: Iterable<A>, predicate: Predicate.Predicate<A>, message?: string): void {
  requireIterable(allSatisfy, "allSatisfy", self, message)
  if (Iterable.some(self, Predicate.not(predicate))) {
    fatal(allSatisfy, {
      assertion: "allSatisfy",
      label: message,
      actual: self,
      reason: "expected every element to satisfy the predicate"
    })
  }
}

/**
 * Asserts that at least one element of `self` satisfies `predicate`. Stops
 * at the first match. An empty iterable fails.
 *
 * @see {@link allSatisfy}
 * @see {@link noneSatisfy}
 * @stability unstable
 * @category collections
 * @since 4.3.0
 */
export function someSatisfy<A>(self: Iterable<A>, predicate: Predicate.Predicate<A>, message?: string): void {
  requireIterable(someSatisfy, "someSatisfy", self, message)
  if (!Iterable.some(self, predicate)) {
    fatal(someSatisfy, {
      assertion: "someSatisfy",
      label: message,
      actual: self,
      reason: "expected at least one element to satisfy the predicate"
    })
  }
}

/**
 * Asserts that no element of `self` satisfies `predicate`. Stops at the
 * first match. An empty iterable passes.
 *
 * @see {@link allSatisfy}
 * @see {@link someSatisfy}
 * @stability unstable
 * @category collections
 * @since 4.3.0
 */
export function noneSatisfy<A>(self: Iterable<A>, predicate: Predicate.Predicate<A>, message?: string): void {
  requireIterable(noneSatisfy, "noneSatisfy", self, message)
  if (Iterable.some(self, predicate)) {
    fatal(noneSatisfy, {
      assertion: "noneSatisfy",
      label: message,
      actual: self,
      reason: "expected no element to satisfy the predicate"
    })
  }
}

/**
 * A collection whose size the collection assertions read: a string or an
 * array-like value by its `length`, a `Map` or `Set` (anything with a numeric
 * `size`) by its `size`, and any other iterable by counting its elements.
 *
 * @stability unstable
 * @category utility types
 * @since 4.3.0
 */
export type Sized = string | ArrayLike<unknown> | { readonly size: number } | Iterable<unknown>

// The size of `self`, or `undefined` when it is no collection
const sizeOf = (self: unknown): number | undefined => {
  if (Predicate.isString(self)) return self.length
  if (!Predicate.isObjectKeyword(self) || Predicate.isFunction(self)) return undefined
  const { length, size } = self as { readonly length?: unknown; readonly size?: unknown }
  if (Predicate.isNumber(length)) return length
  if (Predicate.isNumber(size)) return size
  return Predicate.isIterable(self) ? Iterable.size(self) : undefined
}

const requireSized = (boundary: Function, assertion: string, self: unknown, message: string | undefined): number => {
  const size = sizeOf(self)
  if (size === undefined) {
    fatal(boundary, {
      assertion,
      label: message,
      actual: self,
      expectation: "a string, array, Map, Set or iterable"
    })
  }
  return size
}

/**
 * Asserts that a string, array, `Map`, `Set` or other iterable has `length`
 * elements ({@link Sized}).
 *
 * @stability unstable
 * @category collections
 * @since 4.3.0
 */
export function lengthOf(self: Sized, length: number, message?: string): void {
  const size = requireSized(lengthOf, "lengthOf", self, message)
  if (size !== length) {
    const iterator = Predicate.isIterator(self)
    fatal(lengthOf, {
      assertion: "lengthOf",
      label: message,
      actual: self,
      reason: iterator ? `expected a length of ${length}, got ${size}` : undefined,
      expectation: `a length of ${length}`,
      note: iterator ? undefined : `its length is ${size}`
    })
  }
}

/**
 * Asserts that a string, array, `Map`, `Set` or other iterable is empty
 * ({@link Sized}).
 *
 * @stability unstable
 * @category collections
 * @since 4.3.0
 */
export function isEmpty(self: Sized, message?: string): void {
  if (requireSized(isEmpty, "isEmpty", self, message) !== 0) {
    fatal(isEmpty, { assertion: "isEmpty", label: message, actual: self, expectation: "an empty value" })
  }
}

/**
 * Asserts that a string, array, `Map`, `Set` or other iterable is not empty
 * ({@link Sized}).
 *
 * @stability unstable
 * @category collections
 * @since 4.3.0
 */
export function isNotEmpty(self: Sized, message?: string): void {
  if (requireSized(isNotEmpty, "isNotEmpty", self, message) === 0) {
    fatal(isNotEmpty, {
      assertion: "isNotEmpty",
      label: message,
      actual: self,
      expectation: "a value that is not empty"
    })
  }
}

/**
 * Asserts that two iterables have the same elements, in any order, each as
 * often in one as in the other, compared by `Equal.equals`.
 *
 * **Details**
 *
 * The element types are checked as for {@link equals}. The failure lists
 * the elements missing from `actual` and those it has in excess.
 *
 * **Example** (Comparing without order)
 *
 * ```ts import.meta.vitest
 * import { Assert } from "effect/testing"
 *
 * Assert.sameMembers([3, 1, 2], [1, 2, 3])
 * Assert.sameMembers([{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 1 }])
 * ```
 *
 * @stability unstable
 * @category collections
 * @since 4.3.0
 */
export function sameMembers<A>(actual: Iterable<A>, expected: Iterable<A>, message?: string): void {
  requireIterable(sameMembers, "sameMembers", actual, message)
  requireIterable(sameMembers, "sameMembers", expected, message)
  if (Predicate.isIterator(actual)) actual = Array.from(actual)
  if (Predicate.isIterator(expected)) expected = Array.from(expected)
  const excess = Array.from(actual)
  const missing: Array<unknown> = []
  for (const element of expected) {
    const index = excess.findIndex((candidate) => equalByTrait(candidate, element))
    if (index === -1) missing.push(element)
    else excess.splice(index, 1)
  }
  if (missing.length > 0 || excess.length > 0) {
    fatal(sameMembers, {
      assertion: "sameMembers",
      label: message,
      actual,
      expected,
      note: [
        ...(missing.length > 0 ? [`missing ${Internal.format(missing)}`] : []),
        ...(excess.length > 0 ? [`not expected ${Internal.format(excess)}`] : [])
      ].join(", ")
    })
  }
}

// A plain object or array of the pattern recurses; anything else compares whole
const isPattern = (u: unknown): u is object => {
  if (Array.isArray(u)) return true
  if (!Predicate.isObject(u)) return false
  const proto = Object.getPrototypeOf(u)
  return proto === Object.prototype || proto === null
}

// Where `actual` first does not match `pattern`, or `undefined`
const mismatch = (actual: unknown, pattern: unknown): string | undefined => {
  // A recursive pattern may revisit the same pair, or follow a cycle in the
  // actual value through several different parts of the pattern.
  const seen = new WeakMap<object, WeakSet<object>>()
  const recur = (value: unknown, expected: unknown, path: string): string | undefined => {
    if (Predicate.isObjectKeyword(value) && isPattern(expected)) {
      const patterns = seen.get(value)
      if (patterns?.has(expected)) return undefined
      if (patterns) patterns.add(expected)
      else seen.set(value, new WeakSet([expected]))
    }
    if (!Internal.isRedactable(value) && !Internal.isRedactable(expected)) return compare(value, expected, path)
    try {
      if (compare(value, expected, path) === undefined) return undefined
      return path === "" ? "the values differ" : `at ${path}: the values differ`
    } catch {
      // A getter can throw a secret. Even the cause must stay private.
      throw new Error("Unable to compare redacted values")
    }
  }
  const compare = (actual: unknown, pattern: unknown, path: string): string | undefined => {
    const at = path === "" ? "" : `at ${path}: `
    if (!isPattern(pattern)) {
      return equalByTrait(actual, pattern)
        ? undefined
        : `${at}expected ${Internal.format(pattern)}, got ${Internal.format(actual)}`
    }
    if (Array.isArray(pattern)) {
      if (!Array.isArray(actual)) return `${at}expected an array, got ${Internal.format(actual)}`
      if (actual.length !== pattern.length) return `${at}expected ${pattern.length} elements, got ${actual.length}`
      for (let i = 0; i < pattern.length; i++) {
        const found = recur(actual[i], pattern[i], `${path}[${i}]`)
        if (found !== undefined) return found
      }
      return undefined
    }
    if (!Predicate.isObjectKeyword(actual)) return `${at}expected an object, got ${Internal.format(actual)}`
    for (const key of ownEnumerableKeys(pattern)) {
      const keyPath = `${path}${Internal.keyPath(key)}`
      if (!(key in actual)) return `at ${keyPath}: missing`
      const found = recur(
        (actual as Record<PropertyKey, unknown>)[key],
        (pattern as Record<PropertyKey, unknown>)[key],
        keyPath
      )
      if (found !== undefined) return found
    }
    return undefined
  }
  return recur(actual, pattern, "")
}

/**
 * Asserts that `actual` has every field of `expected`, holding what it
 * holds there, and possibly more fields: a partial match, as vitest's
 * `toMatchObject`.
 *
 * **Details**
 *
 * `expected` is a pattern. Where it holds a plain object, `actual` must be
 * an object with each of its keys, read as a property (so an `Error`'s
 * `message` and a getter count), matching what the pattern holds there;
 * other keys of `actual` are ignored. Where it holds an array, `actual` must
 * be an array of the same length, each element matching. Anything else
 * (primitives, data types, `Date`s, `Map`s, class instances) is compared
 * whole by `Equal.equals`. The failure says where the first mismatch is.
 *
 * An error pattern can check selected fields, including inside an `Exit`.
 *
 * **Example** (Checking an error's fields, and a defect inside an Exit)
 *
 * ```ts import.meta.vitest
 * import { Exit } from "effect"
 * import { Assert } from "effect/testing"
 *
 * const error = Object.assign(new Error("not found"), { code: 404 })
 * Assert.matchesObject(error, { message: "not found", code: 404 })
 *
 * const exit = Exit.die(new TypeError("boom"))
 * Assert.matchesObject(exit, { cause: { reasons: [{ _tag: "Die", defect: { name: "TypeError", message: "boom" } }] } })
 * ```
 *
 * @stability unstable
 * @category objects
 * @since 4.3.0
 */
export function matchesObject(
  actual: unknown,
  expected: { readonly [key: PropertyKey]: unknown } | ReadonlyArray<unknown>,
  message?: string
): void {
  if (!isPattern(expected)) {
    throw new TypeError(
      `Assert.matchesObject: expected must be a plain object or an array, got ${Internal.kindName(expected)}`
    )
  }
  const found = mismatch(actual, expected)
  if (found !== undefined) {
    fatal(matchesObject, {
      assertion: "matchesObject",
      label: message,
      actual,
      expected,
      reason: `expected a value matching ${Internal.format(expected)}`,
      note: found
    })
  }
}

// -----------------------------------------------------------------------------
// Thrown & Rejected Errors
// -----------------------------------------------------------------------------

const hasErrorInPrototypeChain = (proto: unknown): boolean => {
  let current = proto
  while (Predicate.isObject(current)) {
    const ctor = (current as { readonly constructor?: unknown }).constructor
    if (Predicate.isFunction(ctor) && (ctor === Error || ctor.name === "Error" || ctor.name === "DOMException")) {
      return true
    }
    current = Object.getPrototypeOf(current)
  }
  return false
}

const isConstructorExpectation = (u: unknown): u is abstract new(...args: ReadonlyArray<any>) => any => {
  if (!Predicate.isFunction(u)) return false
  if (
    u === Error ||
    (Predicate.isObject(u.prototype) && (u.prototype instanceof Error || hasErrorInPrototypeChain(u.prototype)))
  ) {
    return true
  }
  try {
    return /^class[\s{]/.test(Function.prototype.toString.call(u))
  } catch {
    return false
  }
}

const suppressUnhandledRejection = (promise: PromiseLike<unknown>): void => {
  try {
    promise.then(undefined, () => {})
  } catch {
    // ignore broken thenable
  }
}

// A failure of the validator is a failure of the assertion that ran it
const enrichValidatorError = (err: unknown, message: string | undefined): never => {
  throw isAssertionError(err) ? withLabel(err, message) : err
}

const validateThrownNonCallback = (
  assertion: string,
  thrown: unknown,
  expected: unknown,
  message: string | undefined,
  site: Site | Function = throws
): boolean => {
  if (expected === undefined) return true
  if (isConstructorExpectation(expected)) {
    if (!(thrown instanceof expected)) {
      fatal(site, {
        assertion,
        label: message,
        actual: thrown,
        expectation: `an instance of ${expected.name || "Error"}`,
        cause: thrown
      })
    }
    return true
  }
  if (Predicate.isError(expected)) {
    if (!Predicate.isError(thrown) || !equalByTrait(thrown, expected)) {
      fatal(site, { assertion, label: message, actual: thrown, expected, cause: thrown })
    }
    return true
  }
  if (Predicate.isRegExp(expected)) {
    const text = Predicate.isError(thrown)
      ? thrown.message
      : Predicate.isString(thrown)
      ? thrown
      : Internal.format(thrown)
    if (statelessRegExp(expected).exec(text) === null) {
      fatal(site, {
        assertion,
        label: message,
        // A redactable error is reported whole, so its own formatter decides what shows
        actual: Internal.isRedactable(thrown) ? thrown : text,
        expectation: `an error message matching ${String(expected)}`,
        cause: thrown
      })
    }
    return true
  }
  if (!Predicate.isFunction(expected)) {
    throw new TypeError(
      `Assert.${assertion}: expected must be an error class or instance, a RegExp, or a validator function, got ${
        Internal.kindName(expected)
      }`
    )
  }
  return false
}

function notRunFailure(
  assertion: string,
  message: string | undefined,
  actual: unknown,
  note: string,
  site: Site | Function = throws
): never {
  fatal(site, { assertion, label: message, actual, note })
}

const checkValidatorResult = (
  assertion: string,
  thrown: unknown,
  result: unknown,
  message: string | undefined,
  site: Site | Function
): void => {
  if (result === false) {
    fatal(site, { assertion, label: message, actual: thrown, note: "the validator returned false" })
  }
  if (Exit.isExit(result) && Exit.isFailure(result)) {
    fatal(site, {
      assertion,
      label: message,
      actual: thrown,
      note: "the validator returned a failed Exit",
      cause: result.cause
    })
  }
  if (Internal.isUnrunEffect(result)) {
    notRunFailure(assertion, message, result, "the validator returned an un-run Effect", site)
  }
}

const validateThrownSync = (
  assertion: string,
  thrown: unknown,
  expected: unknown,
  message: string | undefined
): void => {
  if (validateThrownNonCallback(assertion, thrown, expected, message)) return
  let validatorOut: unknown
  try {
    validatorOut = (expected as (error: unknown) => unknown)(thrown)
  } catch (err) {
    enrichValidatorError(err, message)
  }
  if (Predicate.isPromiseLike(validatorOut)) {
    suppressUnhandledRejection(validatorOut)
    notRunFailure(
      assertion,
      message,
      validatorOut,
      "the validator returned a Promise — use Assert.rejects for async validation"
    )
  }
  checkValidatorResult(assertion, thrown, validatorOut, message, throws)
}

const validateThrownAsync = async (
  assertion: string,
  thrown: unknown,
  expected: unknown,
  message: string | undefined,
  site: Site
): Promise<void> => {
  if (validateThrownNonCallback(assertion, thrown, expected, message, site)) return
  let validatorOut: unknown
  try {
    validatorOut = await (expected as (error: unknown) => unknown)(thrown)
  } catch (err) {
    enrichValidatorError(err, message)
  }
  checkValidatorResult(assertion, thrown, validatorOut, message, site)
}

// The class form takes the error's message, then the label: any other form
// takes the label third
const throwsArguments = (
  expected: unknown,
  third: unknown,
  fourth: unknown
): { readonly errorMessage: string | RegExp | undefined; readonly label: string | undefined } =>
  isConstructorExpectation(expected)
    ? { errorMessage: third as string | RegExp | undefined, label: fourth as string | undefined }
    : { errorMessage: undefined, label: third as string | undefined }

// Fails unless the message of `thrown` is `errorMessage`, or matches it
const validateErrorMessage = (
  assertion: string,
  thrown: unknown,
  errorMessage: string | RegExp | undefined,
  label: string | undefined,
  site: Site | Function = throws
): void => {
  if (errorMessage === undefined) return
  const text = Predicate.isError(thrown) ? thrown.message : Internal.format(thrown)
  const matches = Predicate.isString(errorMessage)
    ? text === errorMessage
    : statelessRegExp(errorMessage).exec(text) !== null
  if (!matches) {
    fatal(site, {
      assertion,
      label,
      // A redactable error is reported whole, so its own formatter decides what shows
      actual: Internal.isRedactable(thrown) ? thrown : text,
      expectation: Predicate.isString(errorMessage)
        ? `the error message ${Internal.format(errorMessage)}`
        : `an error message matching ${String(errorMessage)}`,
      cause: thrown
    })
  }
}

/**
 * Runs `thunk`, asserts that it throws synchronously, and returns the thrown
 * value.
 *
 * **Details**
 *
 * What it throws may be checked by:
 *
 * - an error class, and then optionally its `message`: a string is the exact
 *   message and a `RegExp` a pattern; it returns the error as an instance of
 *   the class;
 * - an error instance, compared with the thrown error as in {@link equals};
 * - a `RegExp` that the message matches;
 * - a validator function, which can assert on the error. Returning `false`
 *   or a failed `Exit` fails validation.
 *
 * The assertion's own message comes last: the fourth argument after an error
 * class, else the third.
 *
 * **Gotchas**
 *
 * Fails with a hint if `thunk` returns a `Promise` (use {@link rejects}) or an
 * `Effect`, which is never run.
 *
 * **Example** (Checking the class and the message in one call)
 *
 * ```ts import.meta.vitest
 * import { Assert } from "effect/testing"
 *
 * const error = Assert.throws(() => {
 *   throw new RangeError("out of range: 5")
 * }, RangeError, "out of range: 5")
 * Assert.strictEquals(error.name, "RangeError")
 *
 * Assert.throws(() => {
 *   throw new RangeError("out of range: 5")
 * }, RangeError, /out of range/)
 * ```
 *
 * @stability unstable
 * @category exceptions
 * @since 4.3.0
 */
export function throws(
  thunk: () => unknown,
  validator: (error: unknown) => void,
  message?: string
): unknown
export function throws<C extends abstract new(...args: ReadonlyArray<any>) => Error>(
  thunk: () => unknown,
  errorClass: C,
  errorMessage?: string | RegExp | undefined,
  message?: string
): InstanceType<C>
export function throws(thunk: () => unknown, expected: Error | RegExp, message?: string): unknown
export function throws(thunk: () => unknown, expected?: undefined, message?: string): unknown
export function throws(thunk: () => unknown, expected?: unknown, third?: unknown, fourth?: unknown): unknown {
  const { errorMessage, label: message } = throwsArguments(expected, third, fourth)
  let returned: unknown
  let didThrow = false
  let thrown: unknown
  try {
    returned = thunk()
  } catch (err) {
    didThrow = true
    thrown = err
  }
  if (!didThrow) {
    if (Predicate.isPromiseLike(returned)) {
      suppressUnhandledRejection(returned)
      notRunFailure("throws", message, returned, "the function returned a Promise — use Assert.rejects")
    }
    // Any Effect (including an Exit such as `Effect.fail(e)`) deserves the hint here:
    // `throws` fails on every returned value, so only the message changes.
    if (Effect.isEffect(returned) && !Predicate.isError(returned)) {
      notRunFailure("throws", message, returned, "the function returned an Effect, which never ran")
    }
    fatal(throws, {
      assertion: "throws",
      label: message,
      actual: returned,
      expectation: "the function to throw"
    })
  }
  validateThrownSync("throws", thrown, expected, message)
  validateErrorMessage("throws", thrown, errorMessage, message)
  return thrown
}

/**
 * Runs `thunk`, asserts that it does not throw synchronously, and returns its
 * result.
 *
 * **Gotchas**
 *
 * Fails with a hint if `thunk` returns a `Promise` (use {@link doesNotReject})
 * or an unevaluated `Effect`. Yieldable values such as an `Exit` pass through,
 * including the Exits returned by `Effect.succeed` and `Effect.fail`.
 *
 * @stability unstable
 * @category exceptions
 * @since 4.3.0
 */
export function doesNotThrow<A>(thunk: () => A, message?: string): A {
  let returned: A
  try {
    returned = thunk()
  } catch (err) {
    fatal(doesNotThrow, {
      assertion: "doesNotThrow",
      label: message,
      actual: err,
      expectation: "the function not to throw",
      cause: err
    })
  }
  if (Predicate.isPromiseLike(returned)) {
    suppressUnhandledRejection(returned)
    notRunFailure(
      "doesNotThrow",
      message,
      returned,
      "the function returned a Promise — use Assert.doesNotReject",
      doesNotThrow
    )
  }
  if (Internal.isUnrunEffect(returned)) {
    notRunFailure(
      "doesNotThrow",
      message,
      returned,
      "the function returned an Effect, which never ran",
      doesNotThrow
    )
  }
  return returned
}

/**
 * Awaits a promise (or promise-returning thunk), asserts that it rejects, and
 * returns the rejection reason.
 *
 * **Details**
 *
 * The reason is checked as {@link throws} checks what it throws: by an error
 * class and optionally its exact message (a string) or a pattern (a
 * `RegExp`), by an error instance, by a `RegExp`, or by a validator, which may be `async`. A
 * validator fails if it throws, rejects or returns `false` or a failed `Exit`
 * after awaiting.
 * The assertion's own message comes last: the fourth argument after an error
 * class, else the third.
 *
 * **Gotchas**
 *
 * A thunk that throws synchronously fails this assertion. Use {@link throws}
 * to check a synchronous exception.
 *
 * If the rejection reason is itself a promise or thenable, the returned
 * promise adopts its state. Inspect the original reason in a validator.
 *
 * **Example** (Checking the class and the message of a rejection)
 *
 * ```ts import.meta.vitest
 * import { Assert } from "effect/testing"
 *
 * const error = await Assert.rejects(Promise.reject(new TypeError("not a number")), TypeError, "not a number")
 * Assert.strictEquals(error.name, "TypeError")
 * ```
 *
 * @stability unstable
 * @category exceptions
 * @since 4.3.0
 */
export function rejects(
  thunkOrPromise: PromiseLike<unknown> | (() => PromiseLike<unknown>),
  validator: (error: unknown) => unknown,
  message?: string
): Promise<unknown>
export function rejects<C extends abstract new(...args: ReadonlyArray<any>) => Error>(
  thunkOrPromise: PromiseLike<unknown> | (() => PromiseLike<unknown>),
  errorClass: C,
  errorMessage?: string | RegExp | undefined,
  message?: string
): Promise<InstanceType<C>>
export function rejects(
  thunkOrPromise: PromiseLike<unknown> | (() => PromiseLike<unknown>),
  expected: Error | RegExp,
  message?: string
): Promise<unknown>
export function rejects(
  thunkOrPromise: PromiseLike<unknown> | (() => PromiseLike<unknown>),
  expected?: undefined,
  message?: string
): Promise<unknown>
export async function rejects(
  thunkOrPromise: PromiseLike<unknown> | (() => PromiseLike<unknown>),
  expected?: unknown,
  third?: unknown,
  fourth?: unknown
): Promise<unknown> {
  const site = captureSite(rejects)
  const { errorMessage, label: message } = throwsArguments(expected, third, fourth)
  let promise: PromiseLike<unknown>
  try {
    promise = Predicate.isFunction(thunkOrPromise) ? thunkOrPromise() : thunkOrPromise
  } catch (cause) {
    fatal(site, {
      assertion: "rejects",
      label: message,
      actual: cause,
      expectation: "a rejected promise",
      note: "the function threw synchronously — use Assert.throws",
      cause
    })
  }
  let resolved: unknown
  try {
    resolved = await promise
  } catch (rejected) {
    await validateThrownAsync("rejects", rejected, expected, message, site)
    validateErrorMessage("rejects", rejected, errorMessage, message, site)
    return rejected
  }
  fatal(site, {
    assertion: "rejects",
    label: message,
    actual: resolved,
    expectation: "the promise to reject"
  })
}

/**
 * Awaits a promise (or promise-returning thunk), asserts that it resolves
 * without rejecting, and returns the resolved value.
 *
 * @stability unstable
 * @category exceptions
 * @since 4.3.0
 */
export async function doesNotReject<A>(
  thunkOrPromise: PromiseLike<A> | (() => PromiseLike<A>),
  message?: string
): Promise<A> {
  const site = captureSite(doesNotReject)
  try {
    const promise = Predicate.isFunction(thunkOrPromise) ? thunkOrPromise() : thunkOrPromise
    return await promise
  } catch (err) {
    fatal(site, {
      assertion: "doesNotReject",
      label: message,
      actual: err,
      expectation: "the promise not to reject",
      cause: err
    })
  }
}

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

/**
 * What a type check reports when the type of the value is not the expected
 * one: an argument of this type is required, so the call is a compile error
 * that names both types.
 *
 * @stability unstable
 * @category utility types
 * @since 4.3.0
 */
export interface TypeMismatch<Expected, Actual> {
  readonly "~expected type": Expected
  readonly "~actual type": Actual
}

/**
 * The check {@link type} returns: it takes a value, or a type argument, whose
 * type must be exactly `Expected`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface TypeCheck<Expected> {
  <Actual>(
    ...value: [Types.Equals<Actual, Expected>] extends [true] ? [value?: Actual]
      // `any` is assignable to every type but `never`
      : 0 extends 1 & Actual ? [value: never]
      : [value: TypeMismatch<Expected, Actual>]
  ): void
}

const typeCheck: TypeCheck<any> = () => {}

/**
 * Asserts at compile time that the type of a value is exactly `Expected`, as
 * `expectTypeOf(value).toEqualTypeOf<Expected>()` does: a type that differs,
 * wider, narrower or `any` included, is a compile error that names both
 * types. It does nothing when it runs.
 *
 * **Details**
 *
 * `Assert.type<Expected>()(value)` checks the type of `value`, and
 * `Assert.type<Expected>()<Actual>()` checks a type without a value. Types
 * are equal when each is assignable to the other in every context
 * (`Types.Equals`), so `readonly` and optional modifiers count, and `any`
 * equals only `any`.
 *
 * **Example** (Checking inferred types)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { Assert } from "effect/testing"
 *
 * Assert.type<Option.Option<number>>()(Option.some(1))
 * Assert.type<Effect.Effect<number>>()(Effect.succeed(1))
 * Assert.type<string>()<ReturnType<typeof String>>()
 * ```
 *
 * @stability unstable
 * @category types
 * @since 4.3.0
 */
export function type<Expected>(): TypeCheck<Expected> {
  return typeCheck
}

// -----------------------------------------------------------------------------
// Custom Helpers
// -----------------------------------------------------------------------------

const relocateCause = (cause: Cause.Cause<unknown>, site: Site): Cause.Cause<unknown> => {
  const reasons = cause.reasons.map((reason) => {
    if (Cause.isDieReason(reason) && isAssertionError(reason.defect)) {
      return Cause.makeDieReason(atSite(reason.defect, site)).annotate(Cause.reasonAnnotations(reason))
    }
    if (Cause.isFailReason(reason) && isAssertionError(reason.error)) {
      return Cause.makeFailReason(atSite(reason.error, site)).annotate(Cause.reasonAnnotations(reason))
    }
    return reason
  })
  return reasons.some((reason, i) => reason !== cause.reasons[i]) ? Cause.fromReasons(reasons) : cause
}

/**
 * Wraps a custom assertion helper so that the `stack` of an assertion that
 * fails inside it starts at the test that called the helper, for synchronous,
 * `async` and `Effect`-returning helpers alike.
 *
 * **Details**
 *
 * Only assertion failures move: any other error thrown inside the helper keeps
 * the stack it was thrown with.
 *
 * **Gotchas**
 *
 * Runtimes without `Error.captureStackTrace` may include internal frames
 * before the helper's caller.
 *
 * @stability unstable
 * @category combinators
 * @since 4.3.0
 */
export function helper<F extends (...args: Array<any>) => any>(fn: F): F {
  function wrapped(this: unknown, ...args: Array<unknown>): unknown {
    let out: unknown
    try {
      out = fn.apply(this, args)
    } catch (err) {
      throw isAssertionError(err) ? atSite(err, captureSite(wrapped)) : err
    }
    // Capture before the wrapper returns and the async work loses this frame.
    if (Predicate.isPromiseLike(out)) {
      const site = captureSite(wrapped)
      return Promise.resolve(out).then(undefined, (err) => {
        throw isAssertionError(err) ? atSite(err, site) : err
      })
    }
    if (Exit.isExit(out) && Exit.isFailure(out)) {
      const cause = relocateCause(out.cause, captureSite(wrapped))
      return cause === out.cause ? out : Exit.failCause(cause)
    }
    if (Internal.isUnrunEffect(out)) {
      const site = captureSite(wrapped)
      return Effect.catchCause(out, (cause) => Effect.failCause(relocateCause(cause, site)))
    }
    return out
  }
  for (const key of Reflect.ownKeys(fn)) {
    if (key === "prototype" || key === "caller" || key === "arguments") continue
    Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(fn, key)!)
  }
  return wrapped as F
}
