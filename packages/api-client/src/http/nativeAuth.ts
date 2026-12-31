import { signedOutError } from "./errors.ts";
import { type ClientAuth, createSession, moduleMutex } from "./refresh.ts";

// expo-secure-store has these three
export type SecureStorage = {
    getItemAsync(key: string): Promise<string | null>;
    setItemAsync(key: string, value: string): Promise<void>;
    deleteItemAsync(key: string): Promise<void>;
};

const REFRESH_TOKEN_KEY = "cs.refreshToken";

// A person signed in on their own phone or tablet
export function nativeAuth(storage: SecureStorage): ClientAuth {
    return createSession({
        exclusive: moduleMutex,
        store: {
            get: () => storage.getItemAsync(REFRESH_TOKEN_KEY),
            set: (token) => (token === null ? storage.deleteItemAsync(REFRESH_TOKEN_KEY) : storage.setItemAsync(REFRESH_TOKEN_KEY, token)),
        },
    }).auth;
}

// A cashier unlocked by PIN. There is nothing to refresh with: when the server
// stops taking the token, the till goes back to the PIN screen. Keeping the
// token across restarts is up to the app. The client's onSignedOut isn't used.
export function posAuth({ onPosSessionEnded }: { onPosSessionEnded: () => void }): ClientAuth {
    let token: string | null = null;
    const end = () => {
        if (token === null) return;
        token = null;
        onPosSessionEnded();
    };
    return {
        getAccessToken: () => token,
        refresh: null,
        signIn: async (tokens) => void (token = tokens.accessToken),
        // Locking is its own endpoint (POST /api/pos/lock)
        signOut: async () => {
            if (token === null) throw signedOutError();
            end();
            return true;
        },
        refused: async (used) => {
            if (used === token) end();
        },
        onEnded: () => {},
    };
}
