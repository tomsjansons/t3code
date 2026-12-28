import { describe, expect, it } from "vite-plus/test";

import { hintLabels } from "./keyboardHints.logic";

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
