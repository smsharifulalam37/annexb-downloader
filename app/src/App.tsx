import { useEffect, useState } from "react";
import { apiPromise, type Api } from "./api";
import { CatchWindow } from "./screens/CatchWindow";
import { DesignPage } from "./screens/DesignPage";
import { MainWindow } from "./screens/MainWindow";

export default function App() {
  const [route, setRoute] = useState(location.hash);
  const [api, setApi] = useState<Api | null>(null);
  useEffect(() => {
    apiPromise.then(setApi);
    const on = () => setRoute(location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  if (!api) return null;
  // Catch windows (S03) are separate Tauri windows labelled "catch-<id>".
  const label = api.windowLabel();
  if (label.startsWith("catch-")) return <CatchWindow api={api} cid={Number(label.slice(6))} />;
  return route === "#/design" ? <DesignPage /> : <MainWindow />;
}
