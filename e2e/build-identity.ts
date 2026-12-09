export interface BuildIdentity {
  productId: string;
  productVersion: string;
  frontendContractVersion: number;
  sourceHash?: string;
  frontendSourceHash?: string;
}

export function assertBuildIdentity(expected: BuildIdentity, actual: unknown) {
  if (!actual || typeof actual !== "object")
    throw new Error("E2E 服务构建身份不符：无效响应");
  const received = actual as Partial<BuildIdentity>;
  for (const field of [
    "productId",
    "productVersion",
    "frontendContractVersion",
  ] as const) {
    if (received[field] !== expected[field])
      throw new Error(`E2E 服务构建身份不符：${field}`);
  }
  if (
    !expected.sourceHash ||
    received.frontendSourceHash !== expected.sourceHash
  )
    throw new Error("E2E 服务构建身份不符：frontendSourceHash");
}
