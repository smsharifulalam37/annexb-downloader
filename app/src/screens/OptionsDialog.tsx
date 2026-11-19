// S07 Options: one draft of the settings, saved together. Site logins save on their own
// (each has a password that goes straight to Windows Credential Manager).

import { FolderOpen, KeyRound, Plus, Trash2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { Api } from "../api";
import type { Category, Settings, SiteLogin } from "../types";
import { Button, Dialog, Field, inputClass } from "../components/ui";

type Tab = "general" | "connection" | "saveto" | "types" | "proxy" | "logins";
const TABS: [Tab, string][] = [
  ["general", "General"], ["connection", "Connection"], ["saveto", "Save to"],
  ["types", "File types"], ["proxy", "Proxy"], ["logins", "Site logins"],
];

export function CheckRow({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={"flex items-start gap-3 py-2 " + (disabled ? "opacity-40" : "cursor-pointer")}>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" />
      <span>
        <span className="block">{label}</span>
        {hint && <span className="block text-caption text-muted">{hint}</span>}
      </span>
    </label>
  );
}

function Num({ value, onChange, min, max, unit, label, disabled }: { value: number; onChange: (n: number) => void; min: number; max: number; unit?: string; label: string; disabled?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2">
      <input type="number" aria-label={label} role="spinbutton" min={min} max={max} value={value} disabled={disabled}
        onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))}
        className={inputClass + " num w-24 text-right"} />
      {unit && <span className="text-muted">{unit}</span>}
    </span>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="flex flex-col gap-1">
    <h3 className="mb-1 text-body font-semibold">{title}</h3>
    {children}
  </section>
);

export function OptionsDialog({ api, onClose }: { api: Api; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("general");
  const [s, setS] = useState<Settings | null>(null);
  const [cats, setCats] = useState<Category[]>([]);
  const [catDraft, setCatDraft] = useState<Record<number, { saveDir: string; exts: string }>>({});
  const [defaultDir, setDefaultDir] = useState("");
  const [proxyPassword, setProxyPassword] = useState("");
  const [logins, setLogins] = useState<SiteLogin[]>([]);
  const [newLogin, setNewLogin] = useState({ site: "", user: "", pass: "" });
  const [loginError, setLoginError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    Promise.all([api.settings(), api.categories(), api.siteLogins(), api.defaultDir()]).then(([st, cs, ls, dir]) => {
      setS(st);
      setCats(cs);
      setCatDraft(Object.fromEntries(cs.map((c) => [c.id, { saveDir: c.saveDir ?? "", exts: c.extensions.join(", ") }])));
      setLogins(ls);
      setDefaultDir(dir);
    });
  }, [api]);

  if (!s) return null;
  const set = (patch: Partial<Settings>) => setS({ ...s, ...patch });
  const setProxy = (patch: Partial<Settings["proxy"]>) => setS({ ...s, proxy: { ...s.proxy, ...patch } });

  async function save() {
    if (!s) return;
    setSaving(true);
    setError(null);
    try {
      if (proxyPassword) await api.setProxyPassword(proxyPassword);
      for (const c of cats) {
        const d = catDraft[c.id];
        const exts = d.exts.split(/[\s,;]+/).filter(Boolean);
        if (d.saveDir !== (c.saveDir ?? "") || exts.join(",") !== c.extensions.join(",")) {
          await api.updateCategory(c.id, d.saveDir.trim() || null, exts);
        }
      }
      await api.saveSettings(s);
      onClose();
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }

  async function addLogin() {
    setLoginError(null);
    try {
      await api.saveSiteLogin(newLogin.site.trim(), newLogin.user.trim(), newLogin.pass || null);
      setLogins(await api.siteLogins());
      setNewLogin({ site: "", user: "", pass: "" });
    } catch (e) {
      setLoginError(String(e));
    }
  }

  const browse = async (start: string, apply: (dir: string) => void) => {
    const dir = await api.pickFolder(start);
    if (dir) apply(dir);
  };

  return (
    <Dialog title="Options" width="lg" onClose={onClose} footer={<>
      {error && <p role="alert" className="mr-auto self-center text-caption text-danger">{error}</p>}
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={save} loading={saving}>Save</Button>
    </>}>
      <div className="flex h-[440px] gap-6">
        <div role="tablist" aria-orientation="vertical" aria-label="Options" className="flex w-40 shrink-0 flex-col gap-0.5">
          {TABS.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
              className={"relative h-8 rounded-md px-3 text-left hover:bg-row-hover " + (tab === id ? "bg-row-selected font-semibold" : "")}>
              {tab === id && <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-accent" aria-hidden />}
              {label}
            </button>
          ))}
        </div>

        <div role="tabpanel" className="min-w-0 flex-1 overflow-y-auto pr-1">
          {tab === "general" && (
            <div className="flex flex-col gap-5">
              <Section title="Starting">
                <CheckRow label="Start with Windows" hint="Runs in the tray so browser downloads and schedules work right away." checked={s.startWithWindows} onChange={(v) => set({ startWithWindows: v })} />
              </Section>
              <Section title="When a download is caught">
                <CheckRow label="Ask before downloading" hint="Shows the file name, folder and category first. Off: downloads start at once." checked={s.showCatchPrompt} onChange={(v) => set({ showCatchPrompt: v })} />
                <CheckRow label="Offer links I copy" hint="Copying a link to a file (zip, exe, mp4…) offers to download it." checked={s.clipboardMonitor} onChange={(v) => set({ clipboardMonitor: v })} />
                <CheckRow label="Open a progress window for each download" hint="Segments, speed and its own speed limit. You can always open one from the right-click menu." checked={s.showProgressWindow} onChange={(v) => set({ showProgressWindow: v })} />
                <CheckRow label="Show a window when a download finishes" hint="Not for queues and batches." checked={s.showDoneDialog} onChange={(v) => set({ showDoneDialog: v })} />
              </Section>
              <Section title="Theme">
                <div role="radiogroup" aria-label="Theme" className="flex gap-2">
                  {(["system", "light", "dark"] as const).map((t) => (
                    <Button key={t} size="sm" role="radio" aria-checked={s.theme === t} variant={s.theme === t ? "primary" : "secondary"} onClick={() => set({ theme: t })}>
                      {t === "system" ? "Same as Windows" : t[0].toUpperCase() + t.slice(1)}
                    </Button>
                  ))}
                </div>
              </Section>
            </div>
          )}

          {tab === "connection" && (
            <div className="flex flex-col gap-5">
              <Section title="Speed">
                <div className="flex items-center justify-between py-1">
                  <span>Connections per file</span>
                  <Num label="Connections per file" value={s.maxConnections} min={1} max={32} onChange={(n) => set({ maxConnections: n })} />
                </div>
                <div className="flex items-center justify-between py-1">
                  <CheckRow label="Limit total download speed" checked={s.speedLimitOn} onChange={(v) => set({ speedLimitOn: v, speedLimitKbps: s.speedLimitKbps ?? 1024 })} />
                  <Num label="Speed limit" value={s.speedLimitKbps ?? 1024} min={16} max={10_000_000} unit="KB/s" disabled={!s.speedLimitOn} onChange={(n) => set({ speedLimitKbps: n })} />
                </div>
                <div className="flex items-center justify-between py-1">
                  <span>Retries after a network error</span>
                  <Num label="Retries" value={s.retryCount} min={0} max={20} onChange={(n) => set({ retryCount: n })} />
                </div>
              </Section>
              <Section title="Fewer connections for some servers">
                <p className="text-caption text-muted">For sites that block or slow down several connections from one PC. Use <code>*.example.com</code> for a whole site.</p>
                {s.serverLimits.map((l, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <input aria-label="Server" value={l.host} placeholder="files.example.com" className={inputClass + " flex-1 font-mono text-caption"}
                      onChange={(e) => set({ serverLimits: s.serverLimits.map((x, j) => (j === i ? { ...x, host: e.target.value } : x)) })} />
                    <Num label="Connections" value={l.max} min={1} max={32} onChange={(n) => set({ serverLimits: s.serverLimits.map((x, j) => (j === i ? { ...x, max: n } : x)) })} />
                    <Button size="sm" variant="subtle" icon={Trash2} aria-label={`Remove ${l.host || "limit"}`} onClick={() => set({ serverLimits: s.serverLimits.filter((_, j) => j !== i) })} />
                  </div>
                ))}
                <div><Button size="sm" icon={Plus} onClick={() => set({ serverLimits: [...s.serverLimits, { host: "", max: 2 }] })}>Add a server</Button></div>
              </Section>
            </div>
          )}

          {tab === "saveto" && (
            <div className="flex flex-col gap-4">
              <Field label="Default folder" hint="Each category gets its own folder inside it, unless you choose one below.">
                {(id, d) => (
                  <div className="flex gap-2">
                    <input id={id} aria-describedby={d} value={s.defaultDir ?? ""} placeholder={defaultDir} onChange={(e) => set({ defaultDir: e.target.value || null })} className={inputClass + " font-mono text-caption"} />
                    <Button icon={FolderOpen} onClick={() => browse(s.defaultDir ?? defaultDir, (dir) => set({ defaultDir: dir }))}>Browse…</Button>
                  </div>
                )}
              </Field>
              {cats.map((c) => (
                <Field key={c.id} label={c.name}>
                  {(id) => (
                    <div className="flex gap-2">
                      <input id={id} value={catDraft[c.id]?.saveDir ?? ""}
                        placeholder={c.name === "General" ? (s.defaultDir || defaultDir) : `${s.defaultDir || defaultDir}\\${c.name}`}
                        onChange={(e) => setCatDraft({ ...catDraft, [c.id]: { ...catDraft[c.id], saveDir: e.target.value } })}
                        className={inputClass + " font-mono text-caption"} />
                      <Button icon={FolderOpen} aria-label={`Choose a folder for ${c.name}`} onClick={() => browse(catDraft[c.id]?.saveDir || defaultDir, (dir) => setCatDraft({ ...catDraft, [c.id]: { ...catDraft[c.id], saveDir: dir } }))} />
                    </div>
                  )}
                </Field>
              ))}
            </div>
          )}

          {tab === "types" && (
            <div className="flex flex-col gap-4">
              <p className="text-muted">Files with these extensions are caught from the browser and the clipboard, and sorted into their category. General has no list: it's where everything else goes.</p>
              {cats.filter((c) => c.name !== "General").map((c) => (
                <Field key={c.id} label={c.name}>
                  {(id) => (
                    <input id={id} value={catDraft[c.id]?.exts ?? ""} spellCheck={false}
                      onChange={(e) => setCatDraft({ ...catDraft, [c.id]: { ...catDraft[c.id], exts: e.target.value } })}
                      className={inputClass + " font-mono text-caption"} />
                  )}
                </Field>
              ))}
            </div>
          )}

          {tab === "proxy" && (
            <div className="flex flex-col gap-4">
              <div role="radiogroup" aria-label="Proxy" className="flex flex-col">
                {([["system", "Use the Windows proxy settings"], ["none", "No proxy"], ["manual", "Use this proxy"]] as const).map(([m, label]) => (
                  <label key={m} className="flex cursor-pointer items-center gap-3 py-1.5">
                    <input type="radio" name="proxy" checked={s.proxy.mode === m} onChange={() => setProxy({ mode: m })} className="size-4 accent-[var(--accent)]" />
                    {label}
                  </label>
                ))}
              </div>
              <fieldset disabled={s.proxy.mode !== "manual"} className="grid grid-cols-2 gap-3 disabled:opacity-40">
                <div className="col-span-2">
                  <Field label="Address" hint="host:port, for example proxy.example.com:8080">
                    {(id, d) => <input id={id} aria-describedby={d} value={s.proxy.address ?? ""} onChange={(e) => setProxy({ address: e.target.value || null })} className={inputClass + " font-mono text-caption"} />}
                  </Field>
                </div>
                <Field label="User name (if needed)">
                  {(id) => <input id={id} value={s.proxy.username ?? ""} autoComplete="off" onChange={(e) => setProxy({ username: e.target.value || null })} className={inputClass} />}
                </Field>
                <Field label="Password" hint="Kept in Windows Credential Manager. Leave empty to keep the saved one.">
                  {(id, d) => <input id={id} aria-describedby={d} type="password" autoComplete="new-password" value={proxyPassword} onChange={(e) => setProxyPassword(e.target.value)} className={inputClass} />}
                </Field>
                <div className="col-span-2">
                  <Field label="Don't use the proxy for" hint="Comma-separated hosts, for example localhost, *.intranet">
                    {(id, d) => <input id={id} aria-describedby={d} value={s.proxy.bypass.join(", ")} onChange={(e) => setProxy({ bypass: e.target.value.split(/[\s,;]+/).filter(Boolean) })} className={inputClass + " font-mono text-caption"} />}
                  </Field>
                </div>
              </fieldset>
            </div>
          )}

          {tab === "logins" && (
            <div className="flex flex-col gap-4">
              <p className="text-muted">For sites that ask for a user name and password before a download. Passwords are kept in Windows Credential Manager, not in this app.</p>
              <div className="overflow-hidden rounded-md border border-border">
                {logins.length === 0 && <p className="px-4 py-3 text-muted">No saved logins.</p>}
                {logins.map((l) => (
                  <div key={l.id} className="flex h-row items-center gap-3 border-b border-border px-4 last:border-b-0">
                    <KeyRound className="size-icon shrink-0 text-muted" aria-hidden />
                    <span className="flex-1 truncate font-mono text-caption">{l.urlPattern}</span>
                    <span className="w-40 truncate text-muted">{l.username}</span>
                    <Button size="sm" variant="subtle" icon={Trash2} aria-label={`Delete the login for ${l.urlPattern}`}
                      onClick={async () => { await api.deleteSiteLogin(l.id); setLogins(await api.siteLogins()); }} />
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-[1fr_140px_140px_auto] items-end gap-2">
                <Field label="Site" hint="files.example.com, *.example.com or https://example.com/private/*">
                  {(id, d) => <input id={id} aria-describedby={d} value={newLogin.site} onChange={(e) => setNewLogin({ ...newLogin, site: e.target.value })} className={inputClass + " font-mono text-caption"} />}
                </Field>
                <Field label="User name">{(id) => <input id={id} value={newLogin.user} autoComplete="off" onChange={(e) => setNewLogin({ ...newLogin, user: e.target.value })} className={inputClass} />}</Field>
                <Field label="Password">{(id) => <input id={id} type="password" autoComplete="new-password" value={newLogin.pass} onChange={(e) => setNewLogin({ ...newLogin, pass: e.target.value })} className={inputClass} />}</Field>
                <Button icon={Plus} onClick={addLogin} className="mb-5">Add</Button>
              </div>
              {loginError && <p role="alert" className="text-caption text-danger">{loginError}</p>}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
