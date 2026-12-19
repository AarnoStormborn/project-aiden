import { createRoot } from "react-dom/client";
import "@fontsource-variable/instrument-sans";
import "@fontsource/instrument-serif/400.css";
import "./styles.css";
import { App } from "./App.tsx";
import { RpcClient, serverUrl } from "./rpc.ts";
import { Store } from "./store.ts";

const rpc = new RpcClient(serverUrl(location));
const store = new Store(rpc);
(window as any).__aiden = store; // for tests and debugging in the browser console
rpc.connect();
createRoot(document.getElementById("root")!).render(<App store={store} />);
