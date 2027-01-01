import { useState } from "react";
import { formatInStoreTz } from "@coffee-shop/api-client";
import { useRevokeTerminal, useTerminals } from "@coffee-shop/api-client/react";
import { type Store, StoreContent } from "@/app/store-page";
import { Dialog } from "@/components/dialog";
import { FormError } from "@/components/form-error";
import { QueryView } from "@/components/query-view";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";

export const TerminalsPage = () => (
    <StoreContent title="Tills" managersOnly>
        {(store) => <><Tills store={store} /><HowToAdd store={store} /></>}
    </StoreContent>
);

function Tills({ store }: { store: Store }) {
    const at = (instant: string) => formatInStoreTz(instant, store.timezone);
    return (
        <QueryView query={useTerminals(store.uuid)} empty="No till is registered yet.">
            {(tills) => (
                <ul className="grid gap-3">
                    {tills.map(({ uuid, name, lastSeenAt, revokedAt, createdAt }) => (
                        <li key={uuid} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4 text-sm">
                            <div>
                                <p><strong>{name}</strong>{revokedAt && " · Removed"}</p>
                                <p className="text-muted-foreground">
                                    {revokedAt ? `Removed ${at(revokedAt)}` : lastSeenAt ? `Last seen ${at(lastSeenAt)}` : "Not used yet"} · registered {at(createdAt)}
                                </p>
                            </div>
                            {!revokedAt && <Remove terminalUuid={uuid} name={name} store={store} />}
                        </li>
                    ))}
                </ul>
            )}
        </QueryView>
    );
}

function Remove({ terminalUuid, name, store }: { terminalUuid: string; name: string; store: Store }) {
    const [open, setOpen] = useState(false);
    const revoke = useRevokeTerminal(store.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    return (
        <Dialog trigger={`Remove ${name}…`} title={`Remove ${name}?`} open={open} onOpenChange={setOpen}>
            <div className="grid gap-3 text-sm">
                <FormError error={error} secondsLeft={secondsLeft} />
                <p>Do this when a tablet is lost, sold or moved to another store. It stops working as a till at once, and whoever has it unlocked is locked out.</p>
                <p>If you still have the tablet, check first that it is online and has sent its sales, and count its cash drawer.</p>
                <p>There is no undo. To use the tablet again, register it again.</p>
                <Button disabled={blocked} onClick={() => void submit(() => revoke.mutateAsync(terminalUuid))}>Remove this till</Button>
            </div>
        </Dialog>
    );
}

const HowToAdd = ({ store }: { store: Store }) => (
    <section aria-labelledby="add-till" className="grid max-w-xl gap-3 rounded-lg border bg-card p-4 text-sm">
        <h2 id="add-till" className="font-medium">Add a till</h2>
        <p>A till is registered on the tablet itself, not here:</p>
        <ol className="list-decimal pl-5">
            <li>Open the POS app on the tablet.</li>
            <li>Sign in with your own email or phone number and password. It has to be a manager: a PIN isn't enough.</li>
            <li>Choose {store.name}, and give the till a name, like “Front counter”.</li>
        </ol>
        <p>The tablet then shows who works here, and they unlock it with their PIN.</p>
    </section>
);
