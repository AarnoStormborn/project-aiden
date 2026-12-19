import { createRoot } from "react-dom/client";
import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { applyTheme, loadTheme } from "./theme.ts";
import "@fontsource/instrument-serif/400.css";
import "./styles.css";
import { App } from "./App.tsx";
import { RpcClient, serverUrl } from "./rpc.ts";
import { Store } from "./store.ts";

// Apply the saved look before the first paint, and follow the system when the theme is "auto".
applyTheme(loadTheme());
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(loadTheme()));

const rpc = new RpcClient(serverUrl(location));
const store = new Store(rpc);
(window as any).__aiden = store; // for tests and debugging in the browser console
rpc.connect();
createRoot(document.getElementById("root")!).render(<App store={store} />);
