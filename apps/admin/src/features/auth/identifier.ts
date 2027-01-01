import { schemas } from "@coffee-shop/api-client";
import { z } from "zod";

// As people write it: "+252 61-234 5678"
const compact = (phone: string) => phone.replace(/[\s().-]/g, "");

export const phoneField = z.string().transform(compact).pipe(schemas.phoneNumber);

// For a new account. Sign-in compares phone numbers as text, so all are stored
// in the one form with a "+".
export const newPhoneField = z.string().transform(compact)
    .refine((phone) => phone.startsWith("+"), "Start with + and your country code")
    .pipe(schemas.phoneNumber);

// One box for either, sent as whichever it is
export const identifierField = z.string().trim().min(1, "Enter your email or phone number").transform((value, ctx) => {
    if (value.includes("@")) {
        if (z.email().safeParse(value).success) return { email: value };
        ctx.addIssue({ code: "custom", message: "That doesn't look like an email address" });
        return z.NEVER;
    }
    const phone = phoneField.safeParse(value);
    if (phone.success) return { phoneNumber: phone.data };
    ctx.addIssue({ code: "custom", message: "Enter an email address, or a phone number with its country code" });
    return z.NEVER;
});

export const codeField = z.string().trim().regex(/^\d{6}$/, "The code has 6 digits");
