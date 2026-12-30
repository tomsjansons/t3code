import { describe, expect, it } from "vite-plus/test";

import { hintLabels, separateLabels } from "./keyboardHints.logic";

describe("hintLabels", () => {
  // A label that starts another could never be finished: the shorter one fires first.
  it.each([1, 24, 25, 200, 700])("gives %i distinct labels, none starting another", (count) => {
    const labels = hintLabels(count);
    expect(new Set(labels).size).toBe(count);
    expect(
      labels.filter((label) => labels.some((other) => other !== label && other.startsWith(label))),
    ).toEqual([]);
    expect(labels.join("")).not.toMatch(/[jk]/);
  });
});

describe("separateLabels", () => {
  it("moves a covered label to a free spot without moving the ones that fit", () => {
    const size = { width: 22, height: 16 };
    // A chip inside a control, both twice in a list, and a pair in the far corner.
    const labels = [
      { left: 40, top: 39, ...size },
      { left: 43, top: 45, ...size },
      { left: 40, top: 67, ...size },
      { left: 40, top: 67, ...size },
      { left: 395, top: 295, ...size },
      { left: 395, top: 295, ...size },
    ];
    const bounds = { width: 400, height: 300 };
    const placed = separateLabels(labels, bounds);
    expect(placed[0]).toMatchObject({ left: 40, top: 39 });
    expect(placed[2]).toMatchObject({ left: 40, top: 67 });
    placed.forEach((a, index) => {
      expect(a.left).toBeGreaterThanOrEqual(0);
      expect(a.left + size.width).toBeLessThanOrEqual(bounds.width);
      expect(a.top + size.height).toBeLessThanOrEqual(bounds.height);
      for (const b of placed.slice(index + 1)) {
        expect(
          Math.abs(a.left - b.left) >= size.width || Math.abs(a.top - b.top) >= size.height,
        ).toBe(true);
      }
    });
  });
});
