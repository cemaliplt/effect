/** @internal */
import * as Effect from "../../Effect.ts"
import * as Fiber from "../../Fiber.ts"
import * as Formatter from "../../Formatter.ts"
import * as Order from "../../Order.ts"
import * as Predicate from "../../Predicate.ts"
import * as Redactable from "../../Redactable.ts"
import * as Redacted from "../../Redacted.ts"

// -----------------------------------------------------------------------------
// Guards
// -----------------------------------------------------------------------------

// Whether `u` carries the type id of a kind of value other than an `Effect`
// (`~effect/Exit`, `~effect/Config`, `~effect/cli/Command`, `~effect/Equal`, …)
const isOtherKind = (u: object): boolean => {
  for (let o: object | null = u; o !== null && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const key of Object.getOwnPropertyNames(o)) {
      if (key.startsWith("~effect/") && !key.startsWith(Effect.TypeId)) return true
    }
  }
  return false
}

/**
 * Whether `u` is an `Effect` that was not run: an `Effect` and nothing else.
 * A value that is also an `Effect` so that it can be yielded (an `Exit`, an
 * error, a context key, a `Config`, a cli `Command`, …) is a value.
 *
 * @internal
 */
export const isUnrunEffect = (u: unknown): u is Effect.Effect<unknown, unknown, unknown> =>
  Effect.isEffect(u) && !Predicate.isError(u) && !isOtherKind(u)

/**
 * Explains a comparison against a value that was never run or awaited.
 *
 * @internal
 */
export const detectNotRun = (actual: unknown, expected: unknown): string | undefined => {
  // Comparing with `null` or `undefined` asks whether there is a value at all
  if (expected === null || expected === undefined) return undefined
  if (isUnrunEffect(actual) && !isUnrunEffect(expected)) {
    return "received an un-run Effect — did you forget yield* / Effect.runPromise?"
  }
  if (Fiber.isFiber(actual) && !Fiber.isFiber(expected)) {
    return "received a Fiber — did you forget yield* Fiber.join / Fiber.await?"
  }
  if (Predicate.isPromiseLike(actual) && !Predicate.isPromiseLike(expected)) {
    return "received a Promise — did you forget await?"
  }
  return undefined
}

/** @internal */
export const isRedactable = (u: unknown): boolean => Redactable.isRedactable(u) || Redacted.isRedacted(u)

/** @internal */
export const kindName = (u: unknown): string => {
  if (u === null) return "null"
  if (Array.isArray(u)) return "Array"
  if (!Predicate.isObject(u)) return typeof u
  const ctor = (u as { readonly constructor?: unknown }).constructor
  return Predicate.isFunction(ctor) && ctor.name.length > 0 ? ctor.name : "Object"
}

// -----------------------------------------------------------------------------
// Ordering
// -----------------------------------------------------------------------------

const isInvalidOrderValue = (u: unknown): boolean =>
  (Predicate.isNumber(u) && Number.isNaN(u)) ||
  (Predicate.isDate(u) && Number.isNaN(u.getTime()))

/**
 * The `Order` of the JavaScript primitives that have exactly one natural
 * order. Every other type passes its own `Order` to the assertion.
 *
 * @internal
 */
export const primitiveOrder = (u: unknown): Order.Order<any> | undefined => {
  if (Predicate.isNumber(u)) return Order.Number
  if (Predicate.isBigInt(u)) return Order.BigInt
  if (Predicate.isString(u)) return Order.String
  if (Predicate.isDate(u)) return Order.Date
  return undefined
}

/**
 * The natural `Order` shared by `values`; a sentence saying why they cannot
 * be ordered (`NaN`, an invalid date, two kinds of primitive); or `undefined`
 * when one of them has no natural order at all.
 *
 * @internal
 */
export const naturalOrder = (values: ReadonlyArray<unknown>): Order.Order<any> | string | undefined => {
  let shared: Order.Order<any> | undefined
  let mixed = false
  for (const value of values) {
    const order = primitiveOrder(value)
    if (order === undefined) return undefined
    if (shared === undefined) shared = order
    else if (shared !== order) mixed = true
  }
  if (mixed) return "values of different kinds cannot be ordered"
  if (values.some(isInvalidOrderValue)) return "NaN and invalid dates cannot be ordered"
  return shared
}

// -----------------------------------------------------------------------------
// Formatting
// -----------------------------------------------------------------------------

// A fiber reaches its context and potentially every fiber tracked by a supervisor.
export const format = (u: unknown): string => Fiber.isFiber(u) ? `Fiber(${u.id})` : Formatter.format(u)

/**
 * A key as a step of a path: `.name`, `[0]`, `["a b"]`, `[Symbol(s)]`.
 *
 * @internal
 */
export const keyPath = (key: PropertyKey): string =>
  typeof key === "string" && /^[A-Za-z_$][\w$]*$/.test(key)
    ? `.${key}`
    : typeof key === "string" && /^(?:0|[1-9]\d*)$/.test(key)
    ? `[${key}]`
    : Formatter.formatPath([key])

// -----------------------------------------------------------------------------
// Failures
// -----------------------------------------------------------------------------

/**
 * What an assertion reports. `actual` and `expected` count as present when
 * the key is, so `undefined` is a reportable value.
 *
 * The message reads `<label or assertion>: <body> (<note>)`. The body is
 * `reason` when given, else "expected `expectation`, got `actual`", else
 * "expected `expected`, got `actual`".
 *
 * @internal
 */
export interface FailureOptions {
  readonly assertion: string
  readonly label: string | undefined
  readonly reason?: string | undefined
  readonly expectation?: string | undefined
  readonly note?: string | undefined
  readonly expected?: unknown
  readonly actual?: unknown
  readonly cause?: unknown
}

/** @internal */
export const formatMessage = (options: FailureOptions): string => {
  const hasActual = "actual" in options
  const hasExpected = "expected" in options
  const body = options.reason !== undefined
    ? options.reason
    : options.expectation !== undefined
    ? hasActual
      ? `expected ${options.expectation}, got ${format(options.actual)}`
      : `expected ${options.expectation}`
    : hasExpected && hasActual
    ? `expected ${format(options.expected)}, got ${format(options.actual)}`
    : hasActual
    ? `got ${format(options.actual)}`
    : hasExpected
    ? `expected ${format(options.expected)}`
    : undefined
  const hasLabel = options.label !== undefined && options.label.length > 0
  const head = hasLabel ? options.label : body === undefined ? `${options.assertion} failed` : options.assertion
  const text = body === undefined ? head : `${head}: ${body}`
  return options.note !== undefined ? `${text} (${options.note})` : `${text}`
}
