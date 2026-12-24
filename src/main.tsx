import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "@fontsource-variable/rubik/index.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "./styles/tokens.css";
import { nativeMenu } from "./lib/window/window";
import { startLanguage } from "./lib/ui/i18n";
import { watchFrontendErrors } from "./lib/window/frontendLog";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";

document.addEventListener("contextmenu", (e) => nativeMenu(e) || e.preventDefault());
// Before the first render: an error thrown outside a render, or a promise nobody
// caught, must leave its reason in the log even when the tree is already gone.
watchFrontendErrors();

// The interface language, before the first text is drawn (`docs/65`, LC-5):
// read first, so a window saved in English does not open in the system's
// language and switch. A settings file that will not read keeps the system's.
const language = startLanguage().catch((e: unknown) => console.error("the interface language is the system's:", e));

void language.then(() =>
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  ),
);
