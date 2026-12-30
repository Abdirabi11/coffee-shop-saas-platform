import bcrypt from "bcryptjs";
import validator from "validator";

// Until 2026-12-29 the input sanitizer HTML-escaped every body string, so
// passwords containing & < > " ' / \ or ` were hashed in escaped form. A match
// on that form is still accepted; needsRehash tells the caller to store a hash
// of the password as typed.
//
// REMOVE the legacy branch after 2027-03-29 (90 days). Anyone who hasn't
// signed in or changed their password by then uses "forgot password".
export async function verifyPassword(
    plain: string,
    hash: string
): Promise<{ valid: boolean; needsRehash: boolean }> {
    if (await bcrypt.compare(plain, hash)) return { valid: true, needsRehash: false };

    const legacy = validator.escape(plain).trim();
    if (legacy !== plain && (await bcrypt.compare(legacy, hash))) return { valid: true, needsRehash: true };

    return { valid: false, needsRehash: false };
}
