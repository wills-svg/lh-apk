import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dockHeightBudget } from "../components/dock-height.ts";

/**
 * The dock's height budget must leave the conversation reachable. At phone
 * width the dock overlays the entire column, so a quiz with four options and
 * a composer used to consume 765 of 830px and leave 5px of transcript. The
 * caller now reserves a transcript floor; these pin the arithmetic and the
 * desktop no-op.
 */
const base = {
	columnHeight: 830,
	outsideHeight: 44,
	beforeShellHeight: 0,
	shellBorderHeight: 2,
	contentHeight: 700,
	questionHeight: 620,
	questionPaddingHeight: 24,
	questionMinContentHeight: 60,
	questionNaturalHeight: 620,
};

describe("dockHeightBudget — transcript floor", () => {
	it("leaves the desktop budget untouched when no floor is given", () => {
		const none = dockHeightBudget(base);
		const zero = dockHeightBudget({ ...base, minTranscriptHeight: 0 });
		assert.deepEqual(none, zero);
	});

	it("takes the floor off the dock's room", () => {
		const full = dockHeightBudget(base);
		const floored = dockHeightBudget({ ...base, minTranscriptHeight: 280 });
		assert.ok(floored.viewportMaxHeight < full.viewportMaxHeight);
		assert.equal(full.viewportMaxHeight - floored.viewportMaxHeight, 280);
	});

	it("never goes negative when the floor exceeds the column", () => {
		const b = dockHeightBudget({ ...base, columnHeight: 200, minTranscriptHeight: 400 });
		assert.ok(b.viewportMaxHeight >= 0);
		assert.ok(b.shellMaxHeight >= 0);
	});

	it("a floored question area still reports a scrollable cap", () => {
		const b = dockHeightBudget({ ...base, minTranscriptHeight: 280 });
		assert.notEqual(b.questionMaxHeight, null);
		assert.ok((b.questionMaxHeight ?? 0) >= 0);
	});
});
