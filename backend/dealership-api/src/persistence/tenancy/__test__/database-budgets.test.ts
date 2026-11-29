import { expect, it } from "vitest";
import { allocateDealerConnections } from "../database-budgets";

it("retains the business budget and reserves capacity for the second dealer", () => {
  const budgets = allocateDealerConnections(["northwind", "city"], 14, { northwind: 9, city: 1 });
  expect([...budgets.business]).toEqual([
    ["northwind", 11],
    ["city", 3],
  ]);
  expect(budgets.slots).toBe(2);
});

it("cannot exceed the business budget for any active pair as profiles rotate", () => {
  const profiles = ["large", "second", "small", "tiny"];
  const cases: Readonly<Record<string, number>>[] = [{ large: 1000, second: 1 }, { large: 1000, second: 1000 }, {}];
  for (const weights of cases) {
    const budgets = allocateDealerConnections(profiles, 12, weights);
    for (const first of profiles) {
      for (const second of profiles) {
        if (first !== second) {
          expect(budgets.business.get(first)! + budgets.business.get(second)!).toBeLessThanOrEqual(12);
        }
      }
    }
  }
  expect(() => allocateDealerConnections(profiles, 3, {})).toThrow();
  expect(() => allocateDealerConnections(profiles, 12, { unknown: 1 })).toThrow();
});
