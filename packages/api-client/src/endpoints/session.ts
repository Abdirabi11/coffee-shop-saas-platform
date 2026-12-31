import type { z } from "zod";
import type { ApiClient } from "../http/client.ts";
import type { Tokens } from "../http/refresh.ts";
import type { loginResult, SignedInUser } from "../schemas/auth.ts";
import { auth } from "./auth.ts";

type Input<K extends keyof typeof auth> = (typeof auth)[K] extends { body: infer B extends z.ZodType } ? z.input<B> : never;
export type LoginOutcome =
    | { requires2FA: true; tempToken: string; user: { uuid: string; name: string | null } }
    | { requires2FA: false; user: SignedInUser };

// Every way in or out. The tokens go to the client and nowhere else.
export function createSessionApi(client: ApiClient) {
    const keep = async <T extends Tokens & { user: SignedInUser }>({ accessToken, refreshToken, ...rest }: T) => {
        await client.signIn({ accessToken, refreshToken });
        return rest;
    };
    const outcome = async (result: z.output<typeof loginResult>): Promise<LoginOutcome> => {
        if (result.requires2FA) return result;
        const { user } = await keep(result);
        return { requires2FA: false, user };
    };

    return {
        signUp: async (body: Input<"signUp">) => keep(await client.request(auth.signUp, { body })),
        loginWithPassword: async (body: Input<"loginWithPassword">) => outcome(await client.request(auth.loginWithPassword, { body })),
        loginWithCode: async (body: Input<"loginWithCode">) => outcome(await client.request(auth.loginWithCode, { body })),
        verifySecondFactor: async (body: Input<"verifySecondFactor">) => keep(await client.request(auth.verifySecondFactor, { body })),
        loginWithGoogle: async (body: Input<"loginWithGoogle">) => keep(await client.request(auth.loginWithGoogle, { body })),
        loginWithApple: async (body: Input<"loginWithApple">) => keep(await client.request(auth.loginWithApple, { body })),
        loginWithBiometric: async (body: Input<"loginWithBiometric">) => keep(await client.request(auth.loginWithBiometric, { body })),
        // Ends every session, this one included, and answers with a new one
        changePassword: async (body: Input<"changePassword">) => client.signIn(await client.request(auth.changePassword, { body })),
        signOut: () => client.signOut(),
        // Throws, still signed in, if the other sessions could not be ended
        signOutEverywhere: async () => {
            await client.request(auth.signOutEverywhere);
            await client.signOut();
        },
    };
}
