import { describe, expect, test } from "bun:test";
import { DEPLOY_CONTRACT, SITE_SURFACE, deploySite } from "./deploy.mjs";

describe("deploy contract", () => {
  test("declares valid takos.deploy-contract@v2 shape for takoform-site", () => {
    expect(DEPLOY_CONTRACT.kind).toBe("takos.deploy-contract@v2");
    expect(DEPLOY_CONTRACT.surfaces.length).toBe(1);
    expect(DEPLOY_CONTRACT.surfaces[0].surface).toBe(SITE_SURFACE);
    expect(DEPLOY_CONTRACT.surfaces[0].obligations.provenance).toContain("spec/v1.freeze.json");
  });

  test("rejects empty or non-origin --verify-origin values before mutating target", async () => {
    expect(await deploySite({ env: "production", origin: "" })).toBe(1);
    expect(await deploySite({ env: "production", origin: "http://127.0.0.1:8788" })).toBe(1);
    expect(await deploySite({ env: "production", origin: "https://other.example" })).toBe(1);
    expect(await deploySite({ env: "integration", origin: "https://user@takoform.com" })).toBe(1);
    expect(await deploySite({ env: "integration", origin: "https://takoform.com/extra" })).toBe(1);
    expect(await deploySite({ env: "integration", origin: "https://takoform.com?q=1" })).toBe(1);
  });
});
