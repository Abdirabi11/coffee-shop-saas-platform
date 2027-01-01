import { type ReactNode, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

// A route change is silent to a screen reader: the new page's heading takes
// the focus, unless the page has put it somewhere itself
function Heading({ children }: { children: ReactNode }) {
    const heading = useRef<HTMLHeadingElement>(null);
    useEffect(() => {
        if (!heading.current?.closest("main")?.contains(document.activeElement)) heading.current?.focus();
    }, []);
    return <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold outline-none">{children}</h1>;
}

// A page on its own, outside the shell
export function Page({ title, wide = false, children }: { title: string; wide?: boolean; children: ReactNode }) {
    return (
        <main className="grid min-h-dvh place-items-center p-4">
            <title>{`${title} · Coffee Shop`}</title>
            <div className={cn("grid w-full gap-5 rounded-lg border bg-card p-6", wide ? "max-w-2xl" : "max-w-sm")}>
                <Heading>{title}</Heading>
                {children}
            </div>
        </main>
    );
}

// A page inside the shell, which has the <main>
export function Content({ title, children }: { title: string; children: ReactNode }) {
    return (
        <div className="grid gap-5">
            <title>{`${title} · Coffee Shop`}</title>
            <Heading>{title}</Heading>
            {children}
        </div>
    );
}
