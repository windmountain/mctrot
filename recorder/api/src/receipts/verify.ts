// Is this email really from McDonald's? The receipt address is public (it's
// on the McDonald's account, and anyone can guess mcd-<slug>@mctrot.nyc), so
// without this anyone could mail a made-up receipt onto /live.
//
// A receipt counts only if it has a passing DKIM signature from McDonald's
// own domain, and its From is that domain too. Apple's Hide My Email relay
// drops McDonald's signature and signs as itself, so a receipt that came
// through it is refused: McDonald's accounts must use the mctrot.nyc
// address directly.
import { dkimVerify } from "mailauth";

export const MCDONALDS_DOMAIN = "us.mcdonalds.com";

// mailauth's DNS lookup; tests pass one that answers with a test key.
export type Resolver = (name: string, rrtype: string) => Promise<string[][] | string[]>;

// retry: DNS failed for now (temperror), so the sender should try again later
// rather than the receipt being refused for good.
export type Verdict = { ok: true; selector: string } | { ok: false; reason: string; retry?: true };

export async function verifyFromMcDonalds(raw: Buffer | string, resolver?: Resolver): Promise<Verdict> {
  const result = await dkimVerify(raw, resolver ? { resolver } : {});
  const [from, ...others] = result.headerFrom;
  if (result.fromFields !== 1 || !from || others.length > 0) {
    return { ok: false, reason: "needs exactly one From address" };
  }
  const fromDomain = from.slice(from.lastIndexOf("@") + 1).toLowerCase();
  if (fromDomain !== MCDONALDS_DOMAIN) return { ok: false, reason: `From is ${fromDomain}` };

  const ours = result.results.filter((r) => r.signingDomain?.toLowerCase() === MCDONALDS_DOMAIN);
  // l= signs only the first part of the body, so more could be added after
  // it without breaking the signature. Not worth allowing.
  const good = ours.find((r) => r.status.result === "pass" && !r.canonBodyLengthLimited);
  if (good) return { ok: true, selector: good.selector ?? "" };
  if (ours.length === 0) return { ok: false, reason: `no ${MCDONALDS_DOMAIN} signature` };
  const reason = `${MCDONALDS_DOMAIN} signature: ${ours.map((r) => r.status.result).join(", ")}`;
  if (ours.some((r) => r.status.result === "temperror")) return { ok: false, reason, retry: true };
  return { ok: false, reason };
}
