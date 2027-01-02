import { schemas } from "@coffee-shop/api-client";
import type { UseFormRegisterReturn } from "react-hook-form";
import { z } from "zod";
import { Field } from "@/components/field";

export const pinForm = { pin: schemas.pin, pinAgain: z.string() };
export const samePin = ({ pin, pinAgain }: { pin: string; pinAgain: string }) => pin === pinAgain;
export const notSame = { path: ["pinAgain"], message: "The two PINs aren't the same" };

// Twice, since it isn't shown. Forms empty both on sending, whatever comes of it.
export function PinFields({ pin, pinAgain, errors }: { pin: UseFormRegisterReturn; pinAgain: UseFormRegisterReturn; errors: { pin?: { message?: string }; pinAgain?: { message?: string } } }) {
    return (
        <>
            <Field label="PIN" type="password" inputMode="numeric" autoComplete="new-password" hint="4 to 6 digits. Tell them yourself: it can't be looked up later." error={errors.pin?.message} {...pin} />
            <Field label="PIN again" type="password" inputMode="numeric" autoComplete="new-password" error={errors.pinAgain?.message} {...pinAgain} />
        </>
    );
}
