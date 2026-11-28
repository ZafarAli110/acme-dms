import { describe, expect, it } from "bun:test";

import { classify, createSeededRandom, workloadPath } from "./load-test";

const sample = (seed: number) => Array.from({ length: 1000 }, createSeededRandom(seed));

describe("repeatable read workloads", () => {
  it("repeats choices for the same seed, varies different seeds and stays in the random range", () => {
    expect(sample(0)).toEqual(sample(0));
    expect(sample(42)).not.toEqual(sample(43));
    expect(sample(0xffffffff).every((value) => value >= 0 && value < 1)).toBe(true);
  });

  it("ignores only cursor signatures, preserving all other request choices", () => {
    expect(workloadPath("/customers?pageSize=25&after=payload.signatureA")).toBe(
      workloadPath("/customers?pageSize=25&after=payload.signatureB"),
    );
    expect(workloadPath("/customers?after=payload.signatureA")).not.toBe(
      workloadPath("/customers?after=other.signatureA"),
    );
    expect(workloadPath("/customers?page=1")).not.toBe(workloadPath("/customers?page=2"));
  });
});

describe("classify", () => {
  it("counts the system saying busy apart from failures (ACME-121)", () => {
    expect(classify(503, JSON.stringify({ type: "urn:acme:error:busy", status: 503 }))).toBe("busy");
  });

  it("keeps every other status as its number: a database that is down, a plain 503, an error", () => {
    expect(classify(503, JSON.stringify({ type: "urn:acme:error:service-unavailable" }))).toBe("503");
    expect(classify(503, "Service Unavailable")).toBe("503");
    expect(classify(500, JSON.stringify({ type: "urn:acme:error:busy" }))).toBe("500");
    expect(classify(200, "[]")).toBe("200");
  });
});
