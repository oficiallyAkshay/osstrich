import assert from "node:assert/strict";
import { test } from "node:test";
import { holesOf, newHoles } from "../scripts/osv-new-holes.mjs";

const report = (...found) => ({
	results: [
		{
			packages: found.map(([name, version, id]) => ({
				package: { name, version },
				vulnerabilities: [{ id }],
			})),
		},
	],
});

test("a hole the base already has is not new", () => {
	const both = report(["left-pad", "1.0.0", "GHSA-aaaa"]);
	assert.deepEqual(newHoles(both, both), []);
});

test("a hole only the head has is new", () => {
	const base = report(["left-pad", "1.0.0", "GHSA-aaaa"]);
	const head = report(["left-pad", "1.0.0", "GHSA-aaaa"], ["right-pad", "2.0.0", "GHSA-bbbb"]);
	assert.deepEqual(newHoles(base, head), ["right-pad@2.0.0 GHSA-bbbb"]);
});

test("an empty report has no holes", () => {
	assert.equal(holesOf({}).size, 0);
	assert.deepEqual(newHoles({}, report(["a", "1", "X-1"])), ["a@1 X-1"]);
});
