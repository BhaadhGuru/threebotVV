import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { t3, T3RpcError, threadTarget, type StreamHandle } from "../lib/t3";
import type { RuntimeRequest } from "../lib/types";
import { useApp } from "../store";

type LinkedThreadEvent =
  | { kind: "snapshot"; projection: { runtimeRequests?: RuntimeRequest[] } }
  | { kind: "event"; event: { type: string; payload: RuntimeRequest } };

function peerFailure(error: unknown) {
  if (!(error instanceof T3RpcError) || !Array.isArray(error.cause)) return;
  for (const failure of error.cause) {
    const cause: unknown = failure;
    if (typeof cause !== "object" || cause === null || !("error" in cause)) continue;
    const detail = cause.error;
    if (typeof detail === "object" && detail !== null && "_tag" in detail && detail._tag === "PeerLinkThreadReadError" &&
        "reason" in detail && typeof detail.reason === "string") return detail.reason;
  }
}

export function useLinkedWorkRequests(targetIds: string, connected: boolean) {
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const supported = useApp((s) => s.runtimeFeatures.linkThreadStream);
  useEffect(() => {
    const ids = targetIds ? targetIds.split("\n") : [];
    const targets = new Set(ids);
    setPending((previous) => {
      const retained = Object.entries(previous).filter(([id]) => targets.has(id));
      return retained.length === Object.keys(previous).length ? previous : Object.fromEntries(retained);
    });
    if (!connected || supported === undefined) return;
    const releases = ids.map((id) => {
      const { environmentId, threadId } = threadTarget(id);
      if (!environmentId) return () => {};
      let live = true;
      let stream: StreamHandle | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let delay = 1_000;
      const update = (waiting: boolean) => {
        if (live) setPending((previous) => previous[id] === waiting ? previous : { ...previous, [id]: waiting });
      };
      // Older T3 versions can read a link without exposing its thread stream.
      const readOnce = () => void api.remoteThread(environmentId, threadId, null)
        .then(({ read }) => update((read.thread?.pendingRequestCount ?? 0) > 0))
        .catch(() => {});
      const subscribe = () => {
        let requests = new Set<string>();
        stream = t3.stream("peerLinks.subscribeThread", { environmentId, threadId }, (event: LinkedThreadEvent) => {
          if (event.kind === "snapshot") {
            delay = 1_000;
            requests = new Set((event.projection.runtimeRequests ?? []).filter((request) => request.status === "pending").map((request) => request.id));
          } else if (event.kind === "event" && event.event.type === "runtime-request.updated") {
            const request = event.event.payload;
            if (request.status === "pending") requests.add(request.id);
            else requests.delete(request.id);
          } else return;
          update(requests.size > 0);
        });
        const ended = (error?: unknown) => {
          if (!live) return;
          const reason = peerFailure(error);
          if (reason === "incompatible") return readOnce();
          if (reason && reason !== "unreachable") return update(false);
          timer = setTimeout(subscribe, delay);
          delay = Math.min(delay * 2, 30_000);
        };
        void stream.done.then(() => ended(), ended);
      };
      if (supported) subscribe();
      else readOnce();
      return () => { live = false; clearTimeout(timer); stream?.cancel(); };
    });
    return () => { for (const release of releases) release(); };
  }, [targetIds, connected, supported]);
  return pending;
}
