// Download list state: loads once, then stays current from engine events.

import { useCallback, useEffect, useRef, useState } from "react";
import { apiPromise, type Api } from "./api";
import type { Category, Download, Live } from "./types";

export interface DownloadsState {
  api: Api | null;
  downloads: Download[];
  live: Record<number, Live>;
  categories: Category[];
  reload: () => Promise<void>;
}

export function useDownloads(): DownloadsState {
  const [api, setApi] = useState<Api | null>(null);
  const [downloads, setDownloads] = useState<Download[]>([]);
  const [live, setLive] = useState<Record<number, Live>>({});
  const [categories, setCategories] = useState<Category[]>([]);
  const apiRef = useRef<Api | null>(null);

  const reload = useCallback(async () => {
    const a = apiRef.current;
    if (!a) return;
    setDownloads(await a.list());
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    apiPromise.then(async (a) => {
      if (cancelled) return;
      apiRef.current = a;
      setApi(a);
      unlisten = await a.onEvent(async (e) => {
        switch (e.type) {
          case "added": {
            const { type: _t, ...d } = e;
            setDownloads((ds) => (ds.some((x) => x.id === d.id) ? ds : [d, ...ds]));
            break;
          }
          case "progress":
            setDownloads((ds) => ds.map((d) => (d.id === e.id ? { ...d, downloadedBytes: e.downloaded, sizeBytes: e.size ?? d.sizeBytes } : d)));
            setLive((l) => ({ ...l, [e.id]: { speedBps: e.speedBps, etaS: e.etaS, connections: e.connections, segments: e.segments } }));
            break;
          case "state":
            setDownloads((ds) => ds.map((d) => (d.id === e.id ? { ...d, status: e.status, errorText: e.error } : d)));
            if (e.status !== "downloading" && e.status !== "connecting") {
              setLive((l) => {
                const { [e.id]: _gone, ...rest } = l;
                return rest;
              });
            }
            break;
          case "done": {
            // the final name can differ ("name (1).zip"), so re-read the row
            const { download } = await a.get(e.id);
            setDownloads((ds) => ds.map((d) => (d.id === e.id ? download : d)));
            break;
          }
        }
      });
      const [ds, cs] = await Promise.all([a.list(), a.categories()]);
      if (!cancelled) {
        setDownloads(ds);
        setCategories(cs);
      }
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  return { api, downloads, live, categories, reload };
}
