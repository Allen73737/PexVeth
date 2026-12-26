import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { API_PATHS, PictureMakersResponseSchema, type PictureShape } from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";

interface PictureState {
  /** The next message describes a picture instead of asking a model. */
  on: boolean;
  maker: string;
  shape: PictureShape;
  set: (patch: Partial<Pick<PictureState, "on" | "maker" | "shape">>) => void;
}
export const usePicture = create<PictureState>()(
  persist((set) => ({ on: false, maker: "", shape: "square", set }), { name: "pexveth.picture", partialize: ({ maker, shape }) => ({ maker, shape }) }),
);

export const usePictureMakers = (enabled: boolean) =>
  useQuery({
    queryKey: ["picture-makers"],
    queryFn: async () => PictureMakersResponseSchema.parse(await sessionActions.request(API_PATHS.pictureMakers)).makers,
    enabled,
    staleTime: 30_000,
  });

export async function makePicture(conversationId: string, prompt: string, options: { maker: string; shape: PictureShape; source?: string; signal: AbortSignal }): Promise<void> {
  const { signal, ...body } = options;
  // A PC without a strong graphics card can take minutes.
  await sessionActions.request(API_PATHS.conversationPicture.replace(":conversationId", conversationId), { method: "POST", body: { prompt, ...body }, signal, timeoutMs: 11 * 60_000 });
}

/** The picture options shown above the message box while picture mode is on. */
export function PictureBar({ hasSource }: { hasSource: boolean }) {
  const { on, maker, shape, set } = usePicture();
  const makers = usePictureMakers(on);
  if (!on) return null;
  if (makers.isPending) return <p className="composer__notice composer__notice--calm">Looking for picture makers…</p>;
  if (makers.isError) return <p className="composer__notice">Couldn't look for picture makers: {makers.error.message}</p>;
  if (makers.data.length === 0) {
    return (
      <p className="composer__notice composer__notice--calm">
        Nothing here can make pictures yet. Start Stable Diffusion WebUI on this PC with <code>--api</code> (free), or in Settings, Providers and keys, add Cloudflare or the image model of a custom endpoint.
      </p>
    );
  }
  const chosen = makers.data.find((m) => m.id === maker) ?? makers.data[0]!;
  return (
    <div className="composer__picture" role="group" aria-label="Picture options">
      <label>
        <span className="sr-only">Picture maker</span>
        <select className="input" value={chosen.id} onChange={(e) => set({ maker: e.target.value })}>
          {makers.data.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} · {m.provider}
            </option>
          ))}
        </select>
      </label>
      {chosen.shapes && (
        <label>
          <span className="sr-only">Shape</span>
          <select className="input" value={shape} onChange={(e) => set({ shape: e.target.value as PictureShape })}>
            <option value="square">Square</option>
            <option value="wide">Wide</option>
            <option value="tall">Tall</option>
          </select>
        </label>
      )}
      <span className="muted">
        {hasSource ? (chosen.edits ? "Changes the attached picture. " : "This maker can't use the attached picture. ") : ""}
        {chosen.local ? "Free, made on this PC." : `Sends your words to ${chosen.provider}, which may charge you.`}
      </span>
    </div>
  );
}

/** Saves a data: URL as a file. */
export function savePicture(src: string): void {
  const a = document.createElement("a");
  a.href = src;
  a.download = `picture-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.${/^data:image\/(\w+)/.exec(src)?.[1]?.replace("jpeg", "jpg") ?? "png"}`;
  a.click();
}
