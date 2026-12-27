// What the passkey pages say when passkeys can't work (src/passkeys.ts): `bun test` in web/.
import { expect, test } from "bun:test";
import { friendly, passkeyProblem } from "../src/passkeys";

test("a page without https is told to use a secure address, not to change browsers", () => {
  // Browsers hide the passkey API there, so `supported` is false too.
  expect(passkeyProblem(false, false, "9337")).toContain("HTTPS");
  expect(passkeyProblem(false, true, "9337")).toContain("http://localhost:9337 ");
  expect(passkeyProblem(false, false, "")).toContain("http://localhost on");
});

test("on a secure page it's the browser, or nothing", () => {
  expect(passkeyProblem(true, false, "")).toBe("This browser does not support passkeys.");
  expect(passkeyProblem(true, true, "")).toBeNull();
});

test("an address FarmSlicer isn't set up for names the setting", () => {
  const refused = Object.assign(new Error('The RP ID "localhost" is invalid for this domain'), { name: "SecurityError" });
  expect(friendly(refused).message).toContain("FARMSLICER_ORIGINS");
});
