import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { approvals, auth, invitations, menu, plans, shifts, staff, stores, subscriptions, tenants, terminals, type Upload, uploadImage } from "../endpoints/index.ts";
import { ApiError } from "../http/errors.ts";
import { BULK_LIMIT } from "../schemas/menu.ts";
import { myKeys, publicKeys } from "./keys.ts";
import { useApi, useMyMutation, useMyQuery, useTenantMutation, useTenantQuery, useUncachedTenantAction } from "./provider.ts";

type Body<D extends { body: z.ZodType }> = z.input<D["body"]>;

// ── The signed-in person ──

export const useMe = () => useMyQuery(myKeys.account, (api, signal) => api.request(auth.me, { signal }));
export const useSessions = () => useMyQuery(myKeys.sessions, (api, signal) => api.request(auth.sessions, { signal }));
export const useDevices = () => useMyQuery(myKeys.devices, (api, signal) => api.request(auth.devices, { signal }));

export const useRevokeSession = () =>
    useMyMutation((api, sessionUuid: string) => api.request(auth.revokeSession, { params: { sessionUuid } }), myKeys.sessions);
export const useSetPassword = () =>
    useMyMutation((api, body: Body<typeof auth.setPassword>) => api.request(auth.setPassword, { body }));
// Ends that device's sessions too
export const useRevokeDevice = () =>
    useMyMutation((api, deviceUuid: string) => api.request(auth.revokeDevice, { params: { deviceUuid } }), myKeys.all);
export const useCreateTenant = () =>
    useMyMutation((api, body: Body<typeof tenants.create>) => api.request(tenants.create, { body }), myKeys.account);
export const useAcceptInvitation = () =>
    useMyMutation((api, token: string) => api.request(invitations.accept, { body: { token } }), myKeys.account);

// ── Stores ──

// Tenant-level roles only; everyone finds their own stores in useMe
export const useStores = (options?: { enabled?: boolean }) =>
    useTenantQuery((keys) => keys.storeList, (api, signal) => api.request(stores.list, { signal }), options);
export const useStore = (storeUuid: string) =>
    useTenantQuery((keys) => keys.storeDetail(storeUuid), (api, signal) => api.request(stores.get, { params: { storeUuid }, signal }));
export const useStoreHours = (storeUuid: string, options?: { enabled?: boolean }) =>
    useTenantQuery((keys) => keys.storeHours(storeUuid), (api, signal) => api.request(stores.hours, { params: { storeUuid }, signal }), options);
export const useStoreExceptions = (storeUuid: string) =>
    useTenantQuery((keys) => keys.storeExceptions(storeUuid), (api, signal) => api.request(stores.exceptions, { params: { storeUuid }, signal }));

// The account lists stores by name and timezone, so these two change it too
export const useCreateStore = () =>
    useTenantMutation((api, body: Body<typeof stores.create>) => api.request(stores.create, { body }), (keys) => keys.stores, myKeys.account);
export const useUpdateStore = (storeUuid: string) =>
    useTenantMutation((api, body: Body<typeof stores.update>) => api.request(stores.update, { params: { storeUuid }, body }), (keys) => keys.stores, myKeys.account);
export const useSetStorePricing = (storeUuid: string) =>
    useTenantMutation((api, body: Body<typeof stores.setPricing>) => api.request(stores.setPricing, { params: { storeUuid }, body }), (keys) => keys.stores);
export const useDeactivateStore = (storeUuid: string) =>
    useTenantMutation((api, reason: string) => api.request(stores.deactivate, { params: { storeUuid }, body: { reason } }), (keys) => keys.stores);
export const useReactivateStore = (storeUuid: string) =>
    useTenantMutation<void, z.output<typeof stores.reactivate.response>>((api) => api.request(stores.reactivate, { params: { storeUuid } }), (keys) => keys.stores);
// These also change whether it is open now, which the store itself says
export const useSetStoreHours = (storeUuid: string) =>
    useTenantMutation((api, body: Body<typeof stores.setHours>) => api.request(stores.setHours, { params: { storeUuid }, body }), (keys) => keys.store(storeUuid));
export const useAddStoreException = (storeUuid: string) =>
    useTenantMutation((api, body: Body<typeof stores.addException>) => api.request(stores.addException, { params: { storeUuid }, body }), (keys) => keys.store(storeUuid));
export const useRemoveStoreException = (storeUuid: string) =>
    useTenantMutation((api, exceptionUuid: string) => api.request(stores.removeException, { params: { storeUuid, exceptionUuid } }), (keys) => keys.store(storeUuid));

// A new store's rates are 0, which may or may not be meant. Saving them, 0
// included, leaves an entry in the audit log; nothing else tells. Only the
// latest entries are looked at, so in time a store that charges nothing looks
// unconfirmed again: good enough for one being set up.
export const useStorePricingConfirmed = (storeUuid: string, options?: { enabled?: boolean }) =>
    useTenantQuery((keys) => keys.pricingConfirmed(storeUuid), async (api, signal) => {
        const { taxRate, serviceChargeRate } = await api.request(stores.get, { params: { storeUuid }, signal });
        if (taxRate > 0 || serviceChargeRate > 0) return true;
        const entries = await api.request(tenants.auditLog, { query: { limit: 200 }, signal });
        return entries.some((entry) => entry.action === "STORE_PRICING_UPDATED" && entry.storeUuid === storeUuid);
    }, options);
export const useTerminals = (storeUuid: string, options?: { enabled?: boolean }) =>
    useTenantQuery((keys) => keys.terminals(storeUuid), (api, signal) => api.request(terminals.list, { query: { storeUuid }, signal }), options);

export const useRevokeTerminal = (storeUuid: string) =>
    useTenantMutation((api, terminalUuid: string) => api.request(terminals.revoke, { params: { terminalUuid } }), (keys) => keys.terminals(storeUuid));

// ── Shifts ──

// By the day they start on at the store; one list for each of `dates`
export const useShifts = (storeUuid: string, dates: string[]) =>
    useTenantQuery((keys) => keys.shiftDays(storeUuid, dates), (api, signal) =>
        Promise.all(dates.map((date) => api.request(shifts.onDay, { params: { storeUuid }, query: { date }, signal }))));
export const useShiftCoverage = (storeUuid: string, dates: string[]) =>
    useTenantQuery((keys) => keys.shiftCoverage(storeUuid, dates), (api, signal) =>
        Promise.all(dates.map((date) => api.request(shifts.coverage, { params: { storeUuid }, query: { date }, signal }))));
type NewShift = Omit<Body<typeof shifts.create>, "storeUuid">;
export const useCreateShift = (storeUuid: string) =>
    useTenantMutation((api, shift: NewShift) => api.request(shifts.create, { body: { storeUuid, ...shift } }), (keys) => keys.shifts(storeUuid));
// One after the other; gives the error of each, undefined for those made
export const useCreateShifts = (storeUuid: string) =>
    useTenantMutation(async (api, all: NewShift[]) => {
        const errors: unknown[] = [];
        for (const shift of all) errors.push(await api.request(shifts.create, { body: { storeUuid, ...shift } }).then(() => undefined, (error: unknown) => error));
        return errors;
    }, (keys) => keys.shifts(storeUuid));
export const useUpdateShift = (storeUuid: string, shiftUuid: string) =>
    useTenantMutation((api, body: Body<typeof shifts.update>) => api.request(shifts.update, { params: { shiftUuid }, body }), (keys) => keys.shifts(storeUuid));
export const useCancelShift = (storeUuid: string, shiftUuid: string) =>
    useTenantMutation<void, void>((api) => api.request(shifts.cancel, { params: { shiftUuid } }), (keys) => keys.shifts(storeUuid));

// ── Waiting for somebody's approval ──

// Together, since a request can be about hours that are listed as well
export const useApprovals = (storeUuid: string) =>
    useTenantQuery((keys) => keys.approvals(storeUuid), async (api, signal) => {
        const [hours, requests] = await Promise.all([
            api.request(approvals.hours, { params: { storeUuid }, query: { limit: 200 }, signal }),
            api.request(approvals.requests, { params: { storeUuid }, signal }),
        ]);
        return { hours, requests };
    }, { refetchInterval: 60_000 });
// One after the other, each with its own outcome. Approving hours leaves the
// requests about them open, so those are answered too; should that fail, the
// hours are approved all the same and the request is still listed.
export const useApproveHours = (storeUuid: string) =>
    useTenantMutation(async (api, chosen: Array<{ timeEntryUuid: string; requestUuids: string[] }>) => {
        const outcomes: Array<{ timeEntryUuid: string; error?: unknown }> = [];
        for (const { timeEntryUuid, requestUuids } of chosen) {
            try {
                await api.request(approvals.approveHours, { params: { timeEntryUuid } });
                for (const requestUuid of requestUuids) await api.request(approvals.approve, { params: { requestUuid } }).catch(() => undefined);
                outcomes.push({ timeEntryUuid });
            } catch (error) {
                outcomes.push({ timeEntryUuid, error });
            }
        }
        return outcomes;
    }, (keys) => keys.approvals(storeUuid));
export const useAnswerRequest = (storeUuid: string) =>
    useTenantMutation((api, { requestUuid, approve }: { requestUuid: string; approve: boolean }) =>
        api.request(approve ? approvals.approve : approvals.reject, { params: { requestUuid } }), (keys) => keys.approvals(storeUuid));
export const useSignOffDrawer = (storeUuid: string) =>
    useTenantMutation((api, { drawerUuid, actualCash }: { drawerUuid: string; actualCash?: number }) =>
        api.request(approvals.signOffDrawer, { params: { drawerUuid }, body: { actualCash } }), (keys) => keys.store(storeUuid)); // its request and its reports

// ── Menu ──

export const useCategories = (storeUuid: string, options?: { enabled?: boolean; refetchInterval?: number }) =>
    useTenantQuery((keys) => keys.categories(storeUuid), (api, signal) => api.request(menu.categories, { params: { storeUuid }, signal }), options);
export const useOptionGroups = (storeUuid: string, options?: { enabled?: boolean }) =>
    useTenantQuery((keys) => keys.optionGroups(storeUuid), (api, signal) => api.request(menu.optionGroups, { params: { storeUuid }, signal }), options);
export const useCreateCategory = (storeUuid: string) =>
    useTenantMutation((api, body: Omit<Body<typeof menu.createCategory>, "storeUuid">) => api.request(menu.createCategory, { body: { storeUuid, ...body } }), (keys) => keys.menu(storeUuid));
export const useUpdateCategory = (storeUuid: string, categoryUuid: string) =>
    useTenantMutation((api, body: Body<typeof menu.updateCategory>) => api.request(menu.updateCategory, { params: { categoryUuid }, body }), (keys) => keys.menu(storeUuid));
export const useDeleteCategory = (storeUuid: string, categoryUuid: string) =>
    useTenantMutation<void, void>((api) => api.request(menu.deleteCategory, { params: { categoryUuid } }), (keys) => keys.menu(storeUuid));
export const useReorderCategories = (storeUuid: string) =>
    useTenantMutation((api, categoryUuids: string[]) => api.request(menu.reorderCategories, { body: { storeUuid, categoryUuids } }), (keys) => keys.menu(storeUuid));
export const useCreateProduct = (storeUuid: string) =>
    useTenantMutation((api, body: Omit<Body<typeof menu.createProduct>, "storeUuid">) => api.request(menu.createProduct, { body: { storeUuid, ...body } }), (keys) => keys.menu(storeUuid));
const inParts = <T>(all: T[]) => Array.from({ length: Math.ceil(all.length / BULK_LIMIT) }, (_, i) => all.slice(i * BULK_LIMIT, (i + 1) * BULK_LIMIT));
// Gives the products whose price wasn't changed
export const useSetPrices = (storeUuid: string) =>
    useTenantMutation(async (api, all: Array<{ productUuid: string; newPrice: number }>) => {
        const failed: string[] = [];
        for (const updates of inParts(all)) {
            const results = await api.request(menu.bulkPrices, { body: { storeUuid, updates } });
            failed.push(...results.filter(({ success }) => !success).map(({ productUuid }) => productUuid));
        }
        return failed;
    }, (keys) => keys.menu(storeUuid));
export const useSetAvailability = (storeUuid: string) =>
    useTenantMutation(async (api, { productUuids, isAvailable }: { productUuids: string[]; isAvailable: boolean }) => {
        for (const part of inParts(productUuids)) await api.request(menu.bulkAvailability, { body: { storeUuid, productUuids: part, isAvailable } });
    }, (keys) => keys.menu(storeUuid));
// `off` once the server has said that it has no image storage
export function useUploadImage() {
    const { client } = useApi();
    const queries = useQueryClient();
    const queryKey = ["uploads-off"];
    const { data: off = false } = useQuery({ queryKey, queryFn: () => false, enabled: false });
    const upload = async (input: Upload) => {
        try {
            return await uploadImage(client, input);
        } catch (error) {
            if (error instanceof ApiError && error.code === "UPLOADS_NOT_CONFIGURED") queries.setQueryData(queryKey, true);
            throw error;
        }
    };
    return { off, upload };
}
// For a category or a product
export const useSetSchedule = (storeUuid: string, of: { categoryUuid: string } | { productUuid: string }) =>
    useTenantMutation((api, body: Body<typeof menu.setProductSchedule>) => "productUuid" in of
        ? api.request(menu.setProductSchedule, { params: of, body })
        : api.request(menu.setCategorySchedule, { params: of, body }), (keys) => keys.menu(storeUuid));
export const useCreateOptionGroup = (storeUuid: string) =>
    useTenantMutation((api, body: Omit<Body<typeof menu.createOptionGroup>, "storeUuid">) => api.request(menu.createOptionGroup, { body: { storeUuid, ...body } }), (keys) => keys.menu(storeUuid));
export const useUpdateOptionGroup = (storeUuid: string, groupUuid: string) =>
    useTenantMutation((api, body: Body<typeof menu.updateOptionGroup>) => api.request(menu.updateOptionGroup, { params: { groupUuid }, body }), (keys) => keys.menu(storeUuid));
export const useAddOption = (storeUuid: string, groupUuid: string) =>
    useTenantMutation((api, body: Body<typeof menu.addOption>) => api.request(menu.addOption, { params: { groupUuid }, body }), (keys) => keys.menu(storeUuid));
export const useUpdateOption = (storeUuid: string, optionUuid: string) =>
    useTenantMutation((api, body: Body<typeof menu.updateOption>) => api.request(menu.updateOption, { params: { optionUuid }, body }), (keys) => keys.menu(storeUuid));
// `displayOrder` links it, in that place among the product's groups
export const useLinkOptionGroup = (storeUuid: string) =>
    useTenantMutation((api, { displayOrder, ...params }: { productUuid: string; groupUuid: string; displayOrder?: number }) => displayOrder === undefined
        ? api.request(menu.unlinkOptionGroup, { params })
        : api.request(menu.linkOptionGroup, { params, body: { displayOrder } }), (keys) => keys.menu(storeUuid));
export const useUpdateProduct = (storeUuid: string) =>
    useTenantMutation((api, { productUuid, ...body }: Body<typeof menu.updateProduct> & { productUuid: string }) =>
        api.request(menu.updateProduct, { params: { productUuid }, body }), (keys) => keys.menu(storeUuid));

// ── Plan ──

export const usePlans = () => useMyQuery(publicKeys.plans, (api, signal) => api.request(plans.list, { query: { isPublic: true }, signal }));
// Null: none in force
export const useSubscription = (options?: { enabled?: boolean }) =>
    useTenantQuery((keys) => keys.subscription, (api, signal) => api.request(subscriptions.current, { signal }).catch((error: unknown) => {
        if (error instanceof ApiError && error.code === "NO_SUBSCRIPTION") return null;
        throw error;
    }), options);
export const useSubscribe = () =>
    useTenantMutation((api, planUuid: string) => api.request(subscriptions.create, { body: { planUuid, interval: "MONTHLY" } }), (keys) => keys.subscription);

// ── People ──

export const useStaffProfile = (userUuid: string | undefined) =>
    useTenantQuery(
        (keys) => keys.staffProfile(userUuid ?? ""),
        (api, signal) => api.request(staff.profile, { params: { userUuid: userUuid ?? "" }, signal }),
        { enabled: userUuid !== undefined },
    );
// Who works at each of the stores and who is clocked in there, kept fresh:
// nothing is pushed when someone clocks in
export const useStaffAt = (storeUuids: string[], includeInactive = false) =>
    useTenantQuery((keys) => keys.staffList(storeUuids, includeInactive), (api, signal) => Promise.all(storeUuids.map(async (storeUuid) => {
        const [people, clockedIn] = await Promise.all([
            api.request(staff.atStore, { params: { storeUuid }, query: { includeInactive }, signal }),
            api.request(staff.clockedIn, { params: { storeUuid }, signal }),
        ]);
        return { storeUuid, people, clockedIn };
    })), { refetchInterval: 60_000 });
export const useCreateStaff = () =>
    useUncachedTenantAction((api, body: Body<typeof staff.create>) => api.request(staff.create, { body }), (keys) => keys.staff);
export const useSetPin = (userUuid: string) =>
    useUncachedTenantAction((api, body: Body<typeof staff.setPin>) => api.request(staff.setPin, { params: { userUuid }, body }), (keys) => keys.staff);
export const useUpdateStaff = (userUuid: string) =>
    useTenantMutation((api, body: Body<typeof staff.update>) => api.request(staff.update, { params: { userUuid }, body }), (keys) => keys.staff);
export const useSetStoreRole = (userUuid: string, storeUuid: string) =>
    useTenantMutation((api, body: Body<typeof staff.setRole>) => api.request(staff.setRole, { params: { userUuid, storeUuid }, body }), (keys) => keys.staff);
export const useTerminate = (userUuid: string) =>
    useTenantMutation((api, body: Body<typeof staff.terminate>) => api.request(staff.terminate, { params: { userUuid }, body }), (keys) => keys.staff);
export const useInvitations = (options?: { enabled?: boolean }) =>
    useTenantQuery((keys) => keys.invitations, (api, signal) => api.request(invitations.list, { signal }), options);
export const useMembers = (options?: { enabled?: boolean }) =>
    useTenantQuery((keys) => keys.members, (api, signal) => api.request(tenants.members, { signal }), options);
export const useInvite = () =>
    useTenantMutation((api, body: Body<typeof invitations.invite>) => api.request(invitations.invite, { body }), (keys) => keys.invitations);
export const useRevokeInvitation = () =>
    useTenantMutation((api, invitationUuid: string) => api.request(invitations.revoke, { params: { invitationUuid } }), (keys) => keys.invitations);
