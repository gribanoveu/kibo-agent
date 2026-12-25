import { t, useT } from "../../../lib/ui/i18n";
import {
  X,
} from "lucide-react";
import { useHttpCookies } from "../../../hooks/pages/http/useHttpCookies";


/** The jar by domain: names and dates, no value leaves the backend. */
export function CookieList() {
  useT();
  const { cookies, problem, remove, clear } = useHttpCookies();
  if (cookies === null) return <p className="http-quiet">{problem ?? t("ui.http.reading")}</p>;
  if (cookies.length === 0) return <p className="http-quiet">{t("ui.http.no_cookies")}</p>;
  return (
    <div className="http-form">
      {problem && <p className="http-kept">{problem}</p>}
      <table className="http-pairs http-cookies">
        <thead>
          <tr>
            <th>{t("ui.http.domain")}</th>
            <th>{t("ui.http.name")}</th>
            <th>{t("ui.http.path")}</th>
            <th>{t("ui.http.expires")}</th>
            <th aria-label={t("ui.http.remove")} />
          </tr>
        </thead>
        <tbody>
          {cookies.map((c) => (
            <tr key={`${c.domain} ${c.path} ${c.name}`}>
              <td className="http-mono">{c.domain}</td>
              <td className="http-mono">{c.name}</td>
              <td className="http-mono">{c.path}</td>
              <td>{c.expiresAt ? new Date(c.expiresAt).toLocaleString() : t("ui.http.when_cleared")}</td>
              <td>
                <button type="button" className="http-icon-button" title={t("ui.http.delete_named_action", { name: c.name })} aria-label={t("ui.http.delete_named_action", { name: c.name })} onClick={() => remove(c)}>
                  <X size={13} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        <button type="button" className="btn" onClick={clear}>
          {t("ui.http.clear_all")}
        </button>
      </div>
    </div>
  );
}

