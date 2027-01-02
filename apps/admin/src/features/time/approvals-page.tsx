import type { schemas } from "@coffee-shop/api-client";
import { useApprovals } from "@coffee-shop/api-client/react";
import { type Store, StoreContent } from "@/app/store-page";
import { QueryView } from "@/components/query-view";
import { Hours } from "./hours";
import { Requests } from "./requests";

export const ApprovalsPage = () => <StoreContent title="Approvals">{(store) => <Loaded store={store} />}</StoreContent>;

function Loaded({ store }: { store: Store }) {
    return (
        <QueryView query={useApprovals(store.uuid)}>
            {({ hours, requests }) => {
                // One about hours that are listed is answered there
                const listed = new Set(hours.entries.map(({ uuid }) => uuid));
                const aboutHours = (request: schemas.ApprovalRequest) => listed.has(request.requestData.timeEntryUuid ?? "");
                return (
                    <>
                        <Hours store={store} hours={hours} requests={requests.filter(aboutHours)} />
                        <Requests store={store} requests={requests.filter((request) => !aboutHours(request))} />
                    </>
                );
            }}
        </QueryView>
    );
}
