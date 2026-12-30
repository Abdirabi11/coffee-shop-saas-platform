// An error meant for the client. Throw it (or pass it to next); errorHandler
// turns it into the error envelope. `code` is a stable SCREAMING_SNAKE_CASE
// name clients branch on.
export class AppError extends Error {
    readonly status: number;
    readonly code: string;
    readonly details?: unknown;

    constructor(status: number, code: string, message: string, details?: unknown) {
        super(message);
        this.name = "AppError";
        this.status = status;
        this.code = code;
        this.details = details;
    }
}
