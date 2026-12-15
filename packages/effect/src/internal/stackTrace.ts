import { getStackTraceLimit } from "./stackTraceLimit.ts"

/** @internal */
export type CallSite = Pick<Error, "stack">

// Capture without a message and skip through the boundary by function identity.
/** @internal */
export const capture = (boundary: Function): CallSite => {
  if (getStackTraceLimit() === 0) return {}
  try {
    const { captureStackTrace } = Error as ErrorConstructor & {
      captureStackTrace?: (target: object, boundary: Function) => void
    }
    if (captureStackTrace !== undefined) {
      const site: CallSite = Object.create(Error.prototype)
      captureStackTrace(site, boundary)
      return site
    }
  } catch {
    // Native capture is optional.
  }
  return new Error()
}

// Custom formatters can throw or return values other than strings.
const read = (site: CallSite): string | undefined => {
  try {
    const stack = site.stack
    return typeof stack === "string" ? stack : undefined
  } catch {
    return undefined
  }
}

/** @internal */
export const stackHeader = (name: string, message: string): string => `${name}: ${message.replace(/[\r\n]+/g, " ")}`

// Strip only a known header. Headerless stacks start with a real frame.
/** @internal */
const stripHeader = (stack: string, header: string): string | undefined => {
  if (!stack.startsWith(header)) return undefined
  const end = header.length
  if (stack.length === end) return ""
  if (stack[end] === "\n") return stack.slice(end)
  if (stack.startsWith("\r\n", end)) return stack.slice(end + 1)
  return undefined
}

/** @internal */
export const frames = (site: CallSite, name = "Error", message = ""): string => {
  const stack = read(site)
  if (!stack) return ""
  const header = message ? `${name}: ${message}` : name
  return stripHeader(stack, header) ?? stripHeader(stack, stackHeader(name, message)) ?? "\n" + stack
}

/** @internal */
export const setStack = (error: Error, stack: string): void => {
  try {
    error.stack = stack
  } catch {
    // A frozen error or a formatter invoked by the setter must not mask the failure.
  }
}
