import { expect, it } from "vitest";
import { textBlockSourcesSteps } from "../../../src/domain/text/markdown-blocks";

function parse(source: string) {
  const steps = textBlockSourcesSteps(source);
  let step = steps.next();
  while (!step.done) {
    step = steps.next();
  }
  return step.value;
}

function table(columns: number, rows: number): string {
  return `${"|x".repeat(columns)}|\n${"|---".repeat(columns)}|\n${"|x|\n".repeat(rows)}`;
}

it("rejects amplified clipboard tables before padding exhausts memory", () => {
  expect(() => parse(table(4_000, 15_000))).toThrow(RangeError);
  const individuallySupported = table(100, 100);
  expect(parse(individuallySupported)[0]?.table?.rows).toHaveLength(101);
  expect(() => parse(`${individuallySupported}\n${individuallySupported}`)).toThrow(RangeError);
  const normal = parse("| A | B |\n| --- | --- |\n| one |\n")[0]?.table;
  expect(normal?.rows[1]?.cells).toHaveLength(2);
  expect(normal?.rows[1]?.cells[1]).toMatchObject({
    contentStart: normal?.rows[1]?.end,
    contentEnd: normal?.rows[1]?.end,
  });
});
