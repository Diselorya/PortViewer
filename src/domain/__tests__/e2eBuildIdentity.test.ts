import { describe, expect, it } from "vitest";
import {
  assertBuildIdentity,
  type BuildIdentity,
} from "../../../e2e/build-identity";

const expected: BuildIdentity = {
  productId: "com.portviewer.desktop",
  productVersion: "1.5.0",
  frontendContractVersion: 1,
  sourceHash: "a".repeat(64),
};
const actual: BuildIdentity = {
  productId: expected.productId,
  productVersion: expected.productVersion,
  frontendContractVersion: expected.frontendContractVersion,
  frontendSourceHash: expected.sourceHash,
};

describe("browser acceptance exact build identity", () => {
  it("should accept the exact frontend and backend build identity", () => {
    expect(() => assertBuildIdentity(expected, actual)).not.toThrow();
  });

  it.each([
    ["productId", "another-product"],
    ["productVersion", "1.4.0"],
    ["frontendContractVersion", 2],
    ["frontendSourceHash", "b".repeat(64)],
  ] as const)(
    "should reject a healthy server with a different %s",
    (field, value) => {
      expect(() =>
        assertBuildIdentity(expected, { ...actual, [field]: value }),
      ).toThrow(field);
    },
  );

  it("should reject a backend response without the frontend source hash", () => {
    expect(() =>
      assertBuildIdentity(expected, {
        ...actual,
        frontendSourceHash: undefined,
      }),
    ).toThrow("frontendSourceHash");
  });

  it("should reject an expected identity without a source hash", () => {
    expect(() =>
      assertBuildIdentity({ ...expected, sourceHash: undefined }, actual),
    ).toThrow("frontendSourceHash");
  });
});
