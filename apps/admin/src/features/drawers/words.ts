import { formatMoney, type schemas } from "@coffee-shop/api-client";

export const difference = (amount: number, currency: string) => (amount === 0 ? "None" : `${formatMoney(Math.abs(amount), currency)} ${amount < 0 ? "short" : "over"}`);

type Session = Pick<schemas.DrawerSession, "status" | "actualCash" | "varianceApproved">;
export const waits = ({ status }: Pick<Session, "status">) => status === "RECONCILING";
export const drawerStatus = ({ status, actualCash, varianceApproved }: Session) =>
    status === "OPEN" ? "Open" : waits({ status }) ? (actualCash === null ? "Waiting for a count" : "Waiting for a sign-off") : varianceApproved ? "Closed, signed off" : "Closed";
