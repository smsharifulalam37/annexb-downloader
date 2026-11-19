// After a scheduled queue finishes: a 60 s countdown before shutting down, sleeping, etc.
// Cancel is focused, so a stray Enter never shuts the PC down.

import { useEffect, useState } from "react";
import type { Api } from "../api";
import type { WhenDoneRequest } from "../types";
import { Button, Dialog } from "../components/ui";

const VERB: Record<string, string> = {
  exit: "This app will close",
  sleep: "The PC will go to sleep",
  hibernate: "The PC will hibernate",
  shutdown: "The PC will shut down",
  run_program: "A program will run",
};

export function WhenDoneDialog({ api, req, onClose, seconds = 60 }: { api: Api; req: WhenDoneRequest; onClose: () => void; seconds?: number }) {
  const [left, setLeft] = useState(seconds);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (left <= 0) {
      api.whenDoneRun(req.action, req.program).then(onClose).catch((e) => setError(String(e)));
      return;
    }
    const t = setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [left, api, req, onClose]);

  return (
    <Dialog title={`"${req.queue}" is done`} width="sm" onClose={onClose} footer={<>
      <Button onClick={onClose} data-autofocus>Cancel</Button>
      <Button variant="danger" onClick={() => setLeft(0)}>Now</Button>
    </>}>
      <p role="timer" aria-live="polite">
        {VERB[req.action] ?? "The queue's action will run"} in <span className="num font-semibold">{Math.max(0, left)}</span> seconds.
      </p>
      {req.action === "run_program" && req.program && <p className="mt-2 truncate font-mono text-caption text-muted">{req.program}</p>}
      {error && <p role="alert" className="mt-2 text-caption text-danger">{error}</p>}
    </Dialog>
  );
}
