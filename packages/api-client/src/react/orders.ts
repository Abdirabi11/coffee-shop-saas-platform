import { OrderStatus } from "@coffee-shop/shared-types";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { drawers, orders, refunds } from "../endpoints/index.ts";
import type { ApiClient } from "../http/client.ts";
import type { BoardOrder } from "../schemas/order.ts";
import { tenantKeys } from "./keys.ts";
import { useApi, useTenantQuery, useTenantUuid } from "./provider.ts";
import { useRealtimeEvent, useRealtimeStatus } from "./realtime.ts";

const POLL_MS = 30_000;
// Nothing announces a refund, or a payment on an order already on screen
const REFUND_POLL_MS = 60_000;

const ON_BOARD: readonly string[] = [OrderStatus.PAID, OrderStatus.PREPARING, OrderStatus.READY];

const useStoreKeys = (storeUuid: string) => {
    const keys = tenantKeys(useTenantUuid() ?? "");
    return { board: keys.orderBoard(storeUuid), all: keys.orders(storeUuid) };
};

// Instead of the events, while there are none
const usePolling = () => (useRealtimeStatus() === "live" ? false : POLL_MS);

// The orders being worked on. Events of the store's room, which the page has
// to be listening to, change it in place; whatever they can't say is asked.
export function useOrderBoard(storeUuid: string) {
    const queries = useQueryClient();
    const { board, all } = useStoreKeys(storeUuid);
    const refetchInterval = usePolling();

    const change = (patch: (orders: BoardOrder[]) => BoardOrder[] | null) => {
        const current = queries.getQueryData<BoardOrder[]>(board);
        // An answer on its way may be older than this event, and would undo it
        const next = current && queries.isFetching({ queryKey: board }) === 0 ? patch(current) : null;
        if (next) queries.setQueryData(board, next);
        else void queries.cancelQueries({ queryKey: board }).then(() => queries.invalidateQueries({ queryKey: board }));
        // Lists and details not on screen are only marked as old
        void queries.invalidateQueries({ queryKey: all, predicate: ({ queryKey }) => queryKey[5] !== board[5] });
    };
    useRealtimeEvent("order:new", ({ order }) => change((current) => {
        const known = current.some(({ uuid }) => uuid === order.uuid);
        return known ? current.map((other) => (other.uuid === order.uuid ? order : other)) : [...current, order];
    }));
    useRealtimeEvent("order:status-changed", ({ orderUuid, to }) => change((current) => {
        if (!ON_BOARD.includes(to)) return current.filter(({ uuid }) => uuid !== orderUuid);
        if (!current.some(({ uuid }) => uuid === orderUuid)) return null;
        return current.map((order) => (order.uuid === orderUuid ? { ...order, status: to } : order));
    }));

    return useTenantQuery((keys) => keys.orderBoard(storeUuid), (api, signal) => api.request(orders.active, { query: { storeUuid }, signal }), { refetchInterval });
}

// For lists and details, where an event is only a reason to ask again
function useRefetchOnOrderEvents(storeUuid: string) {
    const queries = useQueryClient();
    const { all } = useStoreKeys(storeUuid);
    const refetch = () => void queries.invalidateQueries({ queryKey: all });
    useRealtimeEvent("order:new", refetch);
    useRealtimeEvent("order:status-changed", refetch);
    return usePolling();
}

export type OrderFilters = Omit<z.input<typeof orders.list.query>, "storeUuid">;
export function useOrders(storeUuid: string, filters: OrderFilters) {
    const refetchInterval = useRefetchOnOrderEvents(storeUuid);
    return useTenantQuery((keys) => keys.orderList(storeUuid, filters), (api, signal) => api.request(orders.list, { query: { storeUuid, ...filters }, signal }), { refetchInterval });
}
export function useOrder(storeUuid: string, orderUuid: string) {
    const refetchInterval = useRefetchOnOrderEvents(storeUuid);
    return useTenantQuery((keys) => keys.orderDetail(storeUuid, orderUuid), (api, signal) => api.request(orders.get, { params: { orderUuid }, signal }), { refetchInterval });
}
export const useReceipt = (storeUuid: string, paymentUuid: string, options?: { enabled?: boolean }) =>
    useTenantQuery((keys) => keys.receipt(storeUuid, paymentUuid), (api, signal) => api.request(orders.receipt, { params: { paymentUuid }, signal }), options);

export type RefundFilters = Omit<z.input<typeof refunds.list.query>, "storeUuid">;
export const useRefunds = (storeUuid: string, filters: RefundFilters, { enabled = true } = {}) =>
    useTenantQuery((keys) => keys.refunds(storeUuid, filters), (api, signal) => api.request(refunds.list, { query: { storeUuid, ...filters }, signal }), { enabled, refetchInterval: REFUND_POLL_MS });
export const useOpenDrawers = (storeUuid: string) =>
    useTenantQuery((keys) => keys.openDrawers(storeUuid), (api, signal) => api.request(drawers.open, { params: { storeUuid }, query: { limit: 100 }, signal }));

// Also after a failure: being refused usually means that someone else was
// first, and without an answer it may have happened anyway
function useOrderMutation<V, T>(storeUuid: string, run: (client: ApiClient, variables: V) => Promise<T>) {
    const { client } = useApi();
    const queries = useQueryClient();
    const { all } = useStoreKeys(storeUuid);
    return useMutation({ mutationFn: (variables: V) => run(client, variables), onSettled: () => void queries.invalidateQueries({ queryKey: all }) });
}

export const useSetOrderStatus = (storeUuid: string, orderUuid: string) =>
    useOrderMutation(storeUuid, (api, body: z.input<typeof orders.setStatus.body>) => api.request(orders.setStatus, { params: { orderUuid }, body }));
export const useCancelOrder = (storeUuid: string, orderUuid: string) =>
    useOrderMutation(storeUuid, (api, reason: string) => api.request(orders.cancel, { params: { orderUuid }, body: { reason } }));
export const useRequestRefund = (storeUuid: string) =>
    useOrderMutation(storeUuid, (api, { idempotencyKey, ...body }: z.input<typeof refunds.request.body> & { idempotencyKey: string }) =>
        api.request(refunds.request, { body, idempotencyKey }));
export const useApproveRefund = (storeUuid: string) =>
    useOrderMutation(storeUuid, (api, refundUuid: string) => api.request(refunds.approve, { params: { refundUuid } }));
export const useRejectRefund = (storeUuid: string) =>
    useOrderMutation(storeUuid, (api, { refundUuid, reason }: { refundUuid: string; reason: string }) => api.request(refunds.reject, { params: { refundUuid }, body: { reason } }));
export const usePayCashRefund = (storeUuid: string) =>
    useOrderMutation(storeUuid, (api, { refundUuid, drawerUuid }: { refundUuid: string; drawerUuid: string }) => api.request(refunds.payCash, { params: { refundUuid }, body: { drawerUuid } }));
export const useMarkCardRefunded = (storeUuid: string) =>
    useOrderMutation(storeUuid, (api, { refundUuid, terminalReference }: { refundUuid: string; terminalReference?: string }) =>
        api.request(refunds.markCardRefunded, { params: { refundUuid }, body: { terminalReference } }));
