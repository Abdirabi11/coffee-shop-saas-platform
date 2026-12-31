import type { z } from "zod";
import { auth, invitations, staff, stores, tenants } from "../endpoints/index.ts";
import { myKeys } from "./keys.ts";
import { useMyMutation, useMyQuery, useTenantMutation, useTenantQuery } from "./provider.ts";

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
export const useStoreHours = (storeUuid: string) =>
    useTenantQuery((keys) => keys.storeHours(storeUuid), (api, signal) => api.request(stores.hours, { params: { storeUuid }, signal }));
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

// ── People ──

export const useStaffProfile = (userUuid: string | undefined) =>
    useTenantQuery(
        (keys) => keys.staffProfile(userUuid ?? ""),
        (api, signal) => api.request(staff.profile, { params: { userUuid: userUuid ?? "" }, signal }),
        { enabled: userUuid !== undefined },
    );
export const useInvitations = () => useTenantQuery((keys) => keys.invitations, (api, signal) => api.request(invitations.list, { signal }));
export const useInvite = () =>
    useTenantMutation((api, body: Body<typeof invitations.invite>) => api.request(invitations.invite, { body }), (keys) => keys.invitations);
export const useRevokeInvitation = () =>
    useTenantMutation((api, invitationUuid: string) => api.request(invitations.revoke, { params: { invitationUuid } }), (keys) => keys.invitations);
