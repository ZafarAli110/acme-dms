export interface DealerConnectionBudgets {
  slots: number;
  business: ReadonlyMap<string, number>;
}

/** Bound the sum for any active pair, including when the registry evicts and opens a different dealer. */
export function allocateDealerConnections(
  profiles: readonly string[],
  budget: number,
  weights: Readonly<Record<string, number>>,
  minimum = 3,
): DealerConnectionBudgets {
  const slots = Math.min(profiles.length, 2);
  if (!slots || !Number.isSafeInteger(budget) || budget < slots * minimum) {
    throw new Error("Dedicated databases need enough business connections for every active slot.");
  }
  const configured = new Set(profiles);
  if (Object.keys(weights).some((profile) => !configured.has(profile))) {
    throw new Error("Database weights must reference configured dedicated profiles.");
  }
  const weightOf = (profile: string): number => (Object.hasOwn(weights, profile) ? weights[profile]! : 1);
  const largest = profiles
    .map(weightOf)
    .toSorted((left, right) => right - left)
    .slice(0, slots);
  const total = largest.reduce((sum, weight) => sum + weight, 0);
  const business = new Map(
    profiles.map((profile) => [
      profile,
      Math.max(minimum, Math.min(budget - minimum * (slots - 1), Math.floor((budget * weightOf(profile)) / total))),
    ]),
  );
  return { slots, business };
}
