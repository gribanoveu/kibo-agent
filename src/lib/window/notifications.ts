import { invoke } from "@tauri-apps/api/core";

/** One system notification from the window's own actions (`commands::window::notifications`).
    The backend picks the OS's API and asks its permission the first time. */
export const systemNotify = (title: string, body: string) => invoke<void>("system_notify", { title, body });
