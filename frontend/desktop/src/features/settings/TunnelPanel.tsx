import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { Copy, Globe, KeyRound, Power } from "lucide-react";
import { API_PATHS, TunnelStatusSchema } from "@pexveth/api-contracts";
import { Button, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";

const KEY = ["tunnel"];

/** The QR code as an SVG picture made on this PC; the address it holds is secret, so no online QR service. */
function Qr({ text }: { text: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void QRCode.toString(text, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#0B0B0B", light: "#F5F5F0" } }).then((s) => live && setSvg(s));
    return () => {
      live = false;
    };
  }, [text]);
  if (!svg) return <Spinner label="Making the QR code" />;
  return <img className="tunnel__qr" alt="QR code to open PexVeth on your phone" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} />;
}

/** Phone access from anywhere through a free Cloudflare quick tunnel (D-035). */
export function TunnelPanel() {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: KEY,
    queryFn: async () => TunnelStatusSchema.parse(await sessionActions.request(API_PATHS.tunnel)),
    refetchInterval: (q) => (q.state.data?.state === "starting" ? 1000 : q.state.data?.state === "on" ? 15_000 : false),
  });
  const [webhooks, setWebhooks] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const set = (s: unknown) => queryClient.setQueryData(KEY, TunnelStatusSchema.parse(s));
  const start = useMutation({
    mutationFn: async () => sessionActions.request(API_PATHS.tunnel, { method: "POST", body: { webhooks } }),
    onSuccess: set,
    onError: (e: Error) => notify({ tone: "error", title: "Phone access didn't start", description: e.message }),
  });
  const stop = useMutation({
    mutationFn: async () => sessionActions.request(API_PATHS.tunnel, { method: "DELETE" }),
    onSuccess: (s) => {
      setCode(null);
      set(s);
    },
  });
  const pair = useMutation({
    mutationFn: async () => (await sessionActions.request<{ code: string }>(API_PATHS.deviceSyncPairCode, { method: "POST" })).code,
    onSuccess: setCode,
    onError: (e: Error) => notify({ tone: "error", title: "Couldn't make a pairing code", description: e.message }),
  });

  if (status.isPending) return <Spinner label="Checking phone access" />;
  if (status.isError) return <p className="callout callout--error">{status.error.message}</p>;
  const s = status.data;
  if (!s.available) return null;
  const link = s.phoneUrl && code ? `${s.phoneUrl}&code=${encodeURIComponent(code)}` : s.phoneUrl;

  return (
    <div className="hub__panel tunnel">
      <h3 className="panel__title">
        <Globe size={15} strokeWidth={1.7} aria-hidden /> Phone access from anywhere
      </h3>
      {!s.installed ? (
        <>
          <p className="muted">
            This uses Cloudflare's free tunnel program, cloudflared. Install it with <code className="pv-selectable">winget install --id Cloudflare.cloudflared</code> in a terminal, or from{" "}
            <a href="https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/" target="_blank" rel="noreferrer">
              Cloudflare's download page
            </a>
            , then check again.
          </p>
          <Button onClick={() => void status.refetch()}>Check again</Button>
        </>
      ) : s.state === "on" && link ? (
        <div className="tunnel__on">
          <Qr text={link} />
          <div className="tunnel__steps">
            <ol>
              <li>Scan this with your phone's camera.</li>
              <li>{code ? "Your pairing code is filled in; tap Pair." : "Make a pairing code below, then scan again."}</li>
            </ol>
            <div className="button-row">
              <Button size="sm" icon={<KeyRound size={13} />} disabled={pair.isPending} onClick={() => pair.mutate()}>
                {code ? "New pairing code" : "Make a pairing code"}
              </Button>
              <Button size="sm" icon={<Copy size={13} />} onClick={() => void navigator.clipboard?.writeText(link).then(() => notify({ tone: "success", title: "Link copied", description: "It holds the key, so send it only to yourself." }))}>
                Copy link
              </Button>
              <Button size="sm" variant="ghost" icon={<Power size={13} />} disabled={stop.isPending} onClick={() => stop.mutate()}>
                Turn off
              </Button>
            </div>
            {code && <p className="muted">Code {code} works once, for 10 minutes.</p>}
            <p className="field__hint">
              {s.url} · new address and key each time it starts.{s.webhooks ? " Workflow webhooks work at this address + /hooks/…" : ""}
            </p>
          </div>
        </div>
      ) : (
        <>
          <p className="muted">
            Reach PexVeth on your phone away from home through a free Cloudflare tunnel, without opening your router. Everything is encrypted end to end with a key that only your PC and your phone know: Cloudflare carries it but can't read it. Only chats, synced devices and coding hand-off are reachable; settings, keys, files and terminals are not.
          </p>
          {s.state === "error" && s.error && <p className="auth__error">{s.error}</p>}
          <label className="check">
            <input type="checkbox" checked={webhooks} onChange={(e) => setWebhooks(e.target.checked)} /> Also let other services start my workflows' webhooks
          </label>
          <Button variant="primary" icon={<Power size={14} />} disabled={start.isPending || s.state === "starting"} onClick={() => start.mutate()}>
            {start.isPending || s.state === "starting" ? "Starting…" : "Turn on"}
          </Button>
          <small className="field__hint">It stays on until you turn it off or close PexVeth.</small>
        </>
      )}
    </div>
  );
}
