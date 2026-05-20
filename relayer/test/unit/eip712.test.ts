import { describe, expect, it } from "vitest";

import { verifyIntent, verifyRFQRequest } from "../../src/chain/eip712.js";
import { accounts, fixtures, makeMakerQuote, makeRFQRequest } from "../helpers.js";

describe("eip712 verification", () => {
  it("verifies a signed RFQ request against the active agent", async () => {
    const request = await makeRFQRequest();
    await expect(verifyRFQRequest(request, accounts.agentSigner.address)).resolves.toBe(true);
    await expect(verifyRFQRequest(request, accounts.mmSigner.address)).resolves.toBe(false);
  });

  it("verifies a signed settlement intent against the expected signer", async () => {
    const request = await makeRFQRequest();
    const { firmQuote } = await makeMakerQuote(request);
    await expect(verifyIntent(firmQuote.mmSignedIntent, accounts.mmSigner.address)).resolves.toBe(true);
    await expect(verifyIntent(firmQuote.mmSignedIntent, accounts.agentSigner.address)).resolves.toBe(false);
    expect(firmQuote.mmOwner).toBe(fixtures.mmOwner);
  });
});
