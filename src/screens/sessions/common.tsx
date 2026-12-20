import { useInfiniteQuery } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DiffView } from "@/components/DiffView";
import { Button } from "@/components/ui/button";
import { describeError } from "@/lib/errors";
import { maskTextSecrets } from "@/lib/mask";
import { rpc } from "@/lib/rpc";
import type { SessionItem } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Output, arguments or diff for one item, fetched in 64 KB pages when first opened. */
export function useItemBody(threadId: string, item: SessionItem, enabled: boolean) {
  const query = useInfiniteQuery({
    queryKey: ["codexSessionItem", threadId, item.id],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      rpc("get_codex_session_item", { threadId, itemId: item.id, cursor: pageParam }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: enabled && item.hasBody,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const text = query.data?.pages.map((page) => page.text).join("") ?? "";
  return { ...query, text };
}

/** Message text beyond the first chunk the transcript carried. */
export function useMoreText(threadId: string, item: SessionItem) {
  const query = useInfiniteQuery({
    queryKey: ["codexSessionText", threadId, item.id],
    initialPageParam: item.nextCursor,
    queryFn: ({ pageParam }) =>
      rpc("get_codex_session_item", { threadId, itemId: item.id, cursor: pageParam }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const extra = query.data?.pages.map((page) => page.text).join("") ?? "";
  const more = query.data ? query.hasNextPage : item.nextCursor !== null;
  const load = () => void (query.data ? query.fetchNextPage() : query.refetch());
  return { text: (item.text ?? "") + extra, more, load, loading: query.isFetching, error: query.error };
}

export function ItemBody({
  threadId,
  item,
  className,
  mono = true,
}: {
  threadId: string;
  item: SessionItem;
  className?: string;
  mono?: boolean;
}) {
  const body = useItemBody(threadId, item, true);
  if (!item.hasBody) return <p className="text-xs text-muted-foreground">No recorded output.</p>;
  return (
    <div className={cn("space-y-2", className)}>
      {body.isLoading && <p className="text-xs text-muted-foreground">Loading…</p>}
      {body.error && (
        <p role="alert" className="text-xs text-destructive">
          {describeError(body.error)}
        </p>
      )}
      {body.data &&
        (item.kind === "fileChange" ? (
          <DiffView diff={body.text} className="max-h-[480px] text-[11px]" />
        ) : body.text.trim() ? (
          <pre
            className={cn(
              "max-h-[480px] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-2 text-[11px] leading-[1.55]",
              mono && "font-mono",
              item.failed && "bg-red-500/10",
            )}
          >
            {maskTextSecrets(body.text)}
          </pre>
        ) : (
          <p className="text-xs text-muted-foreground">No output.</p>
        ))}
      {body.hasNextPage && (
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          disabled={body.isFetching}
          onClick={() => void body.fetchNextPage()}
        >
          {body.isFetchingNextPage ? "Loading…" : "Load more output"}
        </Button>
      )}
    </div>
  );
}

export function CopyButton({
  text,
  label = "Copy",
  className,
}: {
  text: string;
  label?: string;
  className?: string;
}) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn("h-7 gap-1 px-2 text-xs", className)}
      onClick={() => {
        void copyText(text).then((ok) => {
          if (!ok) return;
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
    >
      {done ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      {done ? "Copied" : label}
    </Button>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    toast.error(describeError(error));
    return false;
  }
}

/** Marks an MCP call whose tool does not declare itself read-only. */
export function WriteBadge({ className }: { className?: string }) {
  return (
    <span
      title="This MCP tool does not declare itself read-only, so it may have changed something. The server sets this, not Codex."
      className={cn(
        "shrink-0 rounded border border-amber-500/40 px-1 font-sans text-[10px] leading-[14px] text-amber-700 dark:text-amber-400",
        className,
      )}
    >
      write
    </span>
  );
}

export function ExitBadge({ item }: { item: SessionItem }) {
  if (item.kind !== "command" || item.exitCode == null) return null;
  return (
    <span
      className={cn(
        "rounded px-1 font-mono text-[10px] tabular-nums",
        item.exitCode === 0
          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
          : "bg-red-500/10 text-red-700 dark:text-red-400",
      )}
    >
      {item.exitCode}
    </span>
  );
}
