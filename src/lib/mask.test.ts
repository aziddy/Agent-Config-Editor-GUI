import { describe, expect, it } from "vitest";
import { isSecretKey, maskTextSecrets, maskValue } from "./mask";

describe("mask", () => {
  it("flags secret-looking keys", () => {
    expect(isSecretKey("GITHUB_PERSONAL_ACCESS_TOKEN")).toBe(true);
    expect(isSecretKey("Authorization")).toBe(true);
    expect(isSecretKey("CODEX_HOME")).toBe(false);
    expect(isSecretKey("allowed-tools")).toBe(false);
  });
  it("keeps env interpolations visible", () => {
    const interp = ["$", "{GITHUB_PERSONAL_ACCESS_TOKEN}"].join("");
    expect(maskValue(interp)).toBe(interp);
    expect(maskValue("ghp_abcdef")).toBe("••••••••••");
    expect(maskValue("")).toBe("");
  });
});

it("masks credential assignments in memory text without masking unrelated notes", () => {
  const masked = maskTextSecrets(
    'Environment: API_TOKEN=private\n{"password": "two words"}\nAuthorization: Basic abc\nBearer xyz\nkeymap=vim\nRun pnpm test.',
  );
  expect(masked).toBe(
    'Environment: API_TOKEN=••••••\n{"password": ••••••}\nAuthorization: ••••••\nBearer ••••••\nkeymap=vim\nRun pnpm test.',
  );
});
