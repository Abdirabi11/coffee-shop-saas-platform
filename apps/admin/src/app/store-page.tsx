import type { ReactNode } from "react";
import type { schemas } from "@coffee-shop/api-client";
import { useParams } from "react-router";
import { canManageStore, officeStores } from "@/app/access";
import { useMembership } from "@/app/shell";
import { Content } from "@/components/page";
import { NoAccess } from "@/components/query-view";

export type Store = schemas.Membership["stores"][number] & { managed: boolean };

// A page about the store in the address, for whoever works in its office
export function StoreContent({ title, managersOnly = false, children }: { title: string; managersOnly?: boolean; children: (store: Store) => ReactNode }) {
    const { storeUuid = "" } = useParams();
    const membership = useMembership();
    const store = membership && officeStores(membership).find(({ uuid }) => uuid === storeUuid);
    const managed = !!membership && canManageStore(membership, storeUuid);
    if (!store || (managersOnly && !managed)) return <Content title={title}><NoAccess /></Content>;
    // Keyed: another store is another page
    return <Content key={store.uuid} title={title}>{children({ ...store, managed })}</Content>;
}
