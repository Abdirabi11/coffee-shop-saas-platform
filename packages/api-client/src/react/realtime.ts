import { useEffect, useRef, useSyncExternalStore } from "react";
import { type ServerEventName, type ServerEventPayload } from "@coffee-shop/shared-types";
import { useQueryClient } from "@tanstack/react-query";
import type { Realtime, RealtimeStatus } from "../realtime/realtime.ts";
import { tenantKeys } from "./keys.ts";
import { useApi, useTenantUuid } from "./provider.ts";

function useRealtimeClient(): Realtime {
    const { realtime } = useApi();
    if (!realtime) throw new Error("ApiProvider has no realtime client");
    return realtime;
}

// Listens to a room while mounted; null for none. Whenever events may have
// been missed, what is on screen of the business is fetched again.
export function useRealtime(room: string | null) {
    const realtime = useRealtimeClient();
    const tenantUuid = useTenantUuid();
    const queries = useQueryClient();
    useEffect(() => {
        if (!room || !tenantUuid) return;
        return realtime.join(room, () => void queries.invalidateQueries({ queryKey: tenantKeys(tenantUuid).all }));
    }, [realtime, room, tenantUuid, queries]);
}

// For an event of a room that is being listened to. A tenant room's quota and
// subscription events don't name their business: take them as a reason to refetch.
export function useRealtimeEvent<E extends ServerEventName>(event: E, handler: (payload: ServerEventPayload<E>) => void) {
    const realtime = useRealtimeClient();
    const latest = useRef(handler);
    useEffect(() => void (latest.current = handler));
    useEffect(() => realtime.on(event, (payload) => latest.current(payload)), [realtime, event]);
}

export function useRealtimeStatus(): RealtimeStatus {
    const { status } = useRealtimeClient();
    return useSyncExternalStore(status.subscribe, status.get, status.get);
}
