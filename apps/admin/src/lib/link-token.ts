// The token an emailed link brings in its address. Taken out of the address
// bar before anything is drawn, so it isn't left in the history, and kept in
// memory only: it survives a detour through the login page, not a reload.
const PATHS = ["/reset-password", "/accept-invite", "/verify-email"];
let held: { path: string; token: string } | undefined;

export function captureLinkToken() {
    const { pathname, search } = window.location;
    const token = new URLSearchParams(search).get("token");
    if (!token || !PATHS.includes(pathname)) return;
    held = { path: pathname, token };
    window.history.replaceState(window.history.state, "", pathname);
}

export const linkToken = (path: string) => (held?.path === path ? held.token : undefined);
export const forgetLinkToken = () => void (held = undefined);
