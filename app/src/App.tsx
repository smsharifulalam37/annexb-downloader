import { useEffect, useState } from "react";
import { DesignPage } from "./screens/DesignPage";
import { MainWindow } from "./screens/MainWindow";

export default function App() {
  const [route, setRoute] = useState(location.hash);
  useEffect(() => {
    const on = () => setRoute(location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route === "#/design" ? <DesignPage /> : <MainWindow />;
}
