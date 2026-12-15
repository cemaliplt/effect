import { Assert, assert, expect, it, test } from "@effect/vitest"
import { Option } from "effect"
import * as Standalone from "effect/testing/Assert"
import { execFile } from "node:child_process"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

it("shares standalone assertions and preserves caught errors", () => {
  expect.assertions(1)
  assert.strictEqual(Assert.AssertionError, Standalone.AssertionError)
  const actual = { id: 1 }
  const error = Assert.throws(() => Assert.equals(actual, { id: 2 }), Assert.AssertionError)
  expect(error.actual).toBe(actual)
})

const fixture = test.extend("answer", () => Option.some(42))

fixture.for([42])("preserves parameterized test fixtures", (expected, { answer }) => {
  Assert.isSome(answer)
  assert.strictEqual(answer.value, expected)
})

it("reports sanitized assertion diffs, caller frames and property replays", async () => {
  const secret = "private-assertion-fixture-value"
  const output = await new Promise<string>((resolve, reject) => {
    execFile("node", [
      join(dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs"),
      "run",
      "--config",
      "vitest.config.ts",
      "--no-color",
      "assertions.ts"
    ], {
      cwd: new URL("./fixtures/", import.meta.url),
      env: { ...process.env, ASSERT_FIXTURE_VALUE: secret },
      encoding: "utf8",
      timeout: 30_000
    }, (error, stdout, stderr) => {
      if (error?.code === 1) resolve(`${stdout}\n${stderr}`)
      else reject(error ?? new Error("Expected the assertion fixture to fail"))
    })
  })
  assert.notInclude(output, secret)
  assert.include(output, "10 failed")
  assert.match(output, /Received: "Fiber\(\d+\)"/)
  assert.include(output, "typed failure")
  assert.include(output, "Caused by: <redacted>")
  assert.include(output, "Shrunk input:")
  assert.include(output, "Replay:")
  assert.match(output, /mismatch assertions\.ts:\d+:\d+/)
  assert.lengthOf(output.match(/-\s+"count": 2/g) ?? [], 5)
  assert.lengthOf(output.match(/\+\s+"count": 1/g) ?? [], 5)
  assert.match(output, /\+\s+"set": Set\(\[1\]\)/)
  assert.match(output, /\+\s+"number": NaN/)
  assert.match(output, /\+\s+"missing": undefined/)
  assert.match(output, /\+\s+"big": 1n/)
  assert.match(output, /\+\s+"zero": -0/)
  assert.include(output, "\"map\": Map(")
}, 40_000)
