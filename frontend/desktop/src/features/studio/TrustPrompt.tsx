import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { Button } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { errorMessage, trustWorkspace } from "./native";
import { useStudio } from "./store";

/**
 * Explains why commands are off and asks Windows (not this page) to confirm trust. The decision
 * is made in a native dialog, so a script in the page cannot grant itself command access.
 */
export function TrustPrompt({ reason }: { reason: string }) {
  const root = useStudio((s) => s.root)!;
  const [asking, setAsking] = useState(false);

  const ask = async () => {
    setAsking(true);
    try {
      const trusted = await trustWorkspace(root.path);
      useStudio.getState().setRootTrusted(trusted);
      if (trusted) notify({ tone: "success", title: `Commands allowed in ${root.name}` });
    } catch (err) {
      notify({ tone: "error", title: "Could not change folder trust", description: errorMessage(err) });
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="trust">
      <ShieldAlert size={18} strokeWidth={1.5} aria-hidden className="trust__icon" />
      <p className="trust__title">Commands are off for this folder</p>
      <p className="trust__body">
        {reason} PexVeth runs commands only in folders you trust. Windows will ask you to confirm.
      </p>
      <Button size="sm" variant="primary" disabled={asking} onClick={() => void ask()}>
        {asking ? "Waiting for confirmation…" : "Allow commands…"}
      </Button>
    </div>
  );
}
