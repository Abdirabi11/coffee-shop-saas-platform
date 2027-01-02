import { useState } from "react";
import { formatInStoreTz, type schemas } from "@coffee-shop/api-client";
import { useInvitations, useMembers, useRevokeInvitation, useStaffAt } from "@coffee-shop/api-client/react";
import { Link } from "react-router";
import { isBusinessAdmin } from "@/app/access";
import { useReadOnly } from "@/app/session";
import { useMembership } from "@/app/shell";
import { StoreContent } from "@/app/store-page";
import { FormError } from "@/components/form-error";
import { Content } from "@/components/page";
import { NoAccess, QueryView } from "@/components/query-view";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { roleLabel, statusLabel } from "./labels";

type StoreRef = schemas.Membership["stores"][number];
type AtStores = NonNullable<ReturnType<typeof useStaffAt>["data"]>;

export function StoreStaffPage() {
    const membership = useMembership();
    const readOnly = useReadOnly();
    return (
        <StoreContent title="Staff">
            {(store) => (
                <>
                    {store.managed && !readOnly && <div><Button asChild><Link to="add">Add someone</Link></Button></div>}
                    <StaffTable stores={[store]} />
                    {membership && isBusinessAdmin(membership) && <Invitations stores={membership.stores} at={store.uuid} />}
                </>
            )}
        </StoreContent>
    );
}

export function AllStaffPage() {
    const membership = useMembership();
    const readOnly = useReadOnly();
    if (!membership || !isBusinessAdmin(membership)) return <Content title="All staff"><NoAccess /></Content>;
    const { stores } = membership;
    return (
        <Content title="All staff">
            {stores.length === 0
                ? <p>Add a store first, then the people who work there.</p>
                : <>{!readOnly && <div><Button asChild><Link to="/staff/add">Add someone</Link></Button></div>}<StaffTable stores={stores} /></>}
            <BusinessWide />
            <Invitations stores={stores} />
        </Content>
    );
}

// One row per person, whichever of the stores they work at
export function byPerson(atStores: AtStores) {
    const everyone = new Map<string, { person: AtStores[number]["people"][number]; places: Array<{ storeUuid: string; role: string; isActive: boolean }>; now?: { storeUuid: string; clockInAt: string; onBreak: boolean } }>();
    for (const { storeUuid, people, clockedIn } of atStores) {
        for (const person of people) {
            const row = everyone.get(person.userUuid) ?? { person, places: [] };
            row.places.push({ storeUuid, role: person.role, isActive: person.isActive });
            const entry = clockedIn.find(({ userUuid }) => userUuid === person.userUuid);
            if (entry) row.now = { storeUuid, ...entry };
            everyone.set(person.userUuid, row);
        }
    }
    return [...everyone.values()].sort((a, b) => a.person.firstName.localeCompare(b.person.firstName));
}

function StaffTable({ stores }: { stores: StoreRef[] }) {
    const [former, setFormer] = useState(false);
    const query = useStaffAt(stores.map(({ uuid }) => uuid), former);
    const storeOf = (uuid: string) => stores.find((store) => store.uuid === uuid);
    return (
        <section aria-label="People" className="grid gap-3">
            <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={former} onChange={(event) => setFormer(event.target.checked)} /> Also show who no longer works here
            </label>
            <QueryView query={query}>
                {(atStores) => {
                    const rows = byPerson(atStores);
                    if (rows.length === 0) return <p>Nobody works here yet.</p>;
                    return (
                        <div className="overflow-x-auto">
                            <table className="w-full text-left text-sm">
                                <thead><tr className="border-b">{["Name", "Role", "Status", "On shift now"].map((name) => <th key={name} scope="col" className="p-2 font-medium">{name}</th>)}</tr></thead>
                                <tbody>
                                    {rows.map(({ person, places, now }) => {
                                        const working = places.some(({ isActive }) => isActive);
                                        const home = places.find(({ isActive }) => isActive) ?? places[0]!;
                                        return (
                                            <tr key={person.userUuid} className="border-b align-top">
                                                <td className="p-2"><Link to={`/s/${home.storeUuid}/staff/${person.userUuid}`} className="underline">{person.firstName} {person.lastName}</Link></td>
                                                <td className="p-2">
                                                    <ul>{places.map(({ storeUuid, role, isActive }) => (
                                                        <li key={storeUuid}>{roleLabel(role)}{stores.length > 1 && ` at ${storeOf(storeUuid)?.name}`}{!isActive && working && " (before)"}</li>
                                                    ))}</ul>
                                                </td>
                                                <td className="p-2">
                                                    {working ? statusLabel(person.employmentStatus) : "No longer works here"}
                                                    {working && !person.hasPin && <strong className="ml-2 rounded border px-1.5 py-0.5 text-xs">Needs PIN</strong>}
                                                </td>
                                                <td className="p-2">{now ? `${now.onBreak ? "On break" : "Yes"}, since ${formatInStoreTz(now.clockInAt, storeOf(now.storeUuid)?.timezone ?? "UTC")}${stores.length > 1 ? ` at ${storeOf(now.storeUuid)?.name}` : ""}` : "No"}</td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    );
                }}
            </QueryView>
        </section>
    );
}

// The server lists customers as members too: only these two roles are staff
// for certain without a store
function BusinessWide() {
    return (
        <section aria-label="For the whole business" className="grid gap-3">
            <h2 className="font-medium">For the whole business</h2>
            <QueryView query={useMembers()}>
                {(members) => (
                    <ul className="grid gap-1 text-sm">
                        {members.filter(({ role }) => role !== "STAFF").map(({ uuid, role, user }) => <li key={uuid}>{user.name ?? user.email ?? user.phoneNumber}: {roleLabel(role)}</li>)}
                    </ul>
                )}
            </QueryView>
        </section>
    );
}

function Invitations({ stores, at }: { stores: StoreRef[]; at?: string }) {
    const readOnly = useReadOnly();
    const revoke = useRevokeInvitation();
    const { submit, error, blocked } = useSubmit();
    const [now] = useState(() => Date.now());
    return (
        <section aria-label="Invitations" className="grid gap-3">
            <h2 className="font-medium">Invitations not accepted yet</h2>
            <FormError error={error} />
            <QueryView query={useInvitations()}>
                {(all) => {
                    const waiting = all.filter(({ storeUuids }) => !at || storeUuids.includes(at));
                    if (waiting.length === 0) return <p>None.</p>;
                    return (
                        <ul className="grid gap-2 text-sm">
                            {waiting.map(({ uuid, email, role, storeRole, storeUuids, expiresAt }) => (
                                <li key={uuid} className="flex flex-wrap items-center gap-3">
                                    <span>
                                        {email}, {roleLabel(storeRole ?? role).toLowerCase()}
                                        {storeUuids.length > 0 && ` at ${storeUuids.map((id) => stores.find((store) => store.uuid === id)?.name ?? "another store").join(", ")}`}
                                        {" · "}{Date.parse(expiresAt) < now ? "expired, invite them again" : `open until ${new Date(expiresAt).toLocaleDateString()}`}
                                    </span>
                                    {!readOnly && <Button variant="link" aria-label={`Withdraw the invitation to ${email}`} disabled={blocked} onClick={() => void submit(() => revoke.mutateAsync(uuid))}>Withdraw</Button>}
                                </li>
                            ))}
                        </ul>
                    );
                }}
            </QueryView>
        </section>
    );
}
