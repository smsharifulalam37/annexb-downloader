import { useEffect, useState } from "react";
import { apiPromise, type Api } from "./api";
import { CatchWindow } from "./screens/CatchWindow";
import { DesignPage } from "./screens/DesignPage";
import { DoneWindow } from "./screens/DoneWindow";
import { MainWindow } from "./screens/MainWindow";
import { ProgressWindow } from "./screens/ProgressWindow";
import type { Settings } from "./types";

function applyTheme(theme: Settings["theme"]) {
  if (theme === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", theme);
}

export default function App() {
  const [route, setRoute] = useState(location.hash);
  const [api, setApi] = useState<Api | null>(null);
  useEffect(() => {
    let off: (() => void) | undefined;
    apiPromise.then(async (a) => {
      setApi(a);
      // every window follows the theme chosen in Options
      a.settings().then((s) => applyTheme(s.theme)).catch(() => {});
      off = await a.onSettings((s) => applyTheme(s.theme));
    });
    const on = () => setRoute(location.hash);
    window.addEventListener("hashchange", on);
    return () => {
      window.removeEventListener("hashchange", on);
      off?.();
    };
  }, []);
  if (!api) return null;
  // Pop-ups are separate Tauri windows: "catch-<id>" (S03), "progress-<id>" (S04), "done-<id>" (S05).
  const label = api.windowLabel();
  if (label.startsWith("catch-")) return <CatchWindow api={api} cid={Number(label.slice(6))} />;
  if (label.startsWith("done-")) return <DoneWindow api={api} id={Number(label.slice(5))} />;
  if (label.startsWith("progress-")) return <ProgressWindow api={api} id={Number(label.slice(9))} />;
  return route === "#/design" ? <DesignPage /> : <MainWindow />;
}
