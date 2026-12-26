import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { API_PATHS, BrowserActionSchema, BrowserStatusSchema, type BrowserAction, type BrowserStatus } from "@pexveth/api-contracts";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";

const KEY = ["browser"];
/** Starting a browser and forgetting its files can both take a while. */
const timeoutMs = 60_000;

/** The agents' browser. It is asked often only while it is open, because the user may close it themselves. */
export function useBrowser() {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: KEY,
    queryFn: async () => BrowserStatusSchema.parse(await sessionActions.request(API_PATHS.browser)),
    refetchInterval: (q) => (q.state.data?.recording ? 1_000 : q.state.data?.running ? 5_000 : false),
  });
  const keep = (s: BrowserStatus) => void queryClient.setQueryData(KEY, s);
  const failed = (title: string) => (err: Error) => notify({ tone: "error", title, description: err.message });
  const open = useMutation({
    mutationFn: async (body: { url: string; record?: boolean }) => BrowserStatusSchema.parse(await sessionActions.request(API_PATHS.browser, { method: "POST", body, timeoutMs })),
    onSuccess: keep,
    onError: failed("Couldn't open the browser"),
  });
  const close = useMutation({
    mutationFn: async (forget: boolean) => BrowserStatusSchema.parse(await sessionActions.request(`${API_PATHS.browser}${forget ? "?data=true" : ""}`, { method: "DELETE", timeoutMs })),
    onSuccess: keep,
    onError: failed("Couldn't close the browser"),
  });
  const pick = useMutation({ mutationFn: () => sessionActions.request<void>(API_PATHS.browserPick, { method: "POST" }), onError: failed("Couldn't choose text") });
  const stop = useMutation({
    mutationFn: async (): Promise<BrowserAction[]> => BrowserActionSchema.array().parse(((await sessionActions.request(API_PATHS.browserRecorded, { method: "POST" })) as { actions: unknown }).actions),
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
    onError: failed("Couldn't keep the recording"),
  });
  return { status, open, close, pick, stop };
}
