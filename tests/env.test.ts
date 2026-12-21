import { afterEach, describe, expect, it } from "vitest";
import { pemFromEnv } from "../lib/server/env";

const pem = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAOO50u+UcDtgvNG5bCovl253IaP8//LgwyUCkE/F6GvM=\n-----END PUBLIC KEY-----";

describe("reading keys from env vars", () => {
  afterEach(() => delete process.env.TEST_KEY);

  it("accepts the one-line form with \\n", () => {
    process.env.TEST_KEY = pem.replace(/\n/g, "\\n");
    expect(pemFromEnv("TEST_KEY")).toBe(pem);
  });

  it("forgives quotes pasted along with the value", () => {
    process.env.TEST_KEY = `"${pem.replace(/\n/g, "\\n")}"`;
    expect(pemFromEnv("TEST_KEY")).toBe(pem);
    process.env.TEST_KEY = `  '${pem}'  `;
    expect(pemFromEnv("TEST_KEY")).toBe(pem);
  });

  it("returns null when missing or empty", () => {
    expect(pemFromEnv("TEST_KEY")).toBeNull();
    process.env.TEST_KEY = "   ";
    expect(pemFromEnv("TEST_KEY")).toBeNull();
  });
});
