import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
// Inject only into the isolated test Pi. A session with no model can host a
// real pane grid without sending a chat message or using provider credentials.
import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import {
  useThings,
  useWorkspace,
  useLinks,
  useAction,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";
export function SessionFixture() {
  const w = useWorkspace(PI_WORKSPACE, [] as const);
  const links = useLinks();
  const managed = useThings(PI_WORKSPACE, { kind: ThisDevice });
  const machine =
    managed.kind === "ready" ? managed.rows.at(0)?.thing : undefined;
  const { overlap } = useAction();
  const make = w.kind === "ready" ? w.held.can.make : undefined;
  useEffect(() => {
    if (!make || !machine) return;
    const seed = async (folder?: string) => {
      const r = await overlap((ctx) =>
        make.makeWorkspace(
          {
            kind: SessionWorkspace.name,
            name: "Editor fixture",
            input: {
              model: null,
              ...(folder && {
                location: { kind: "folder", location: { machine, folder } },
              }),
            },
          },
          ctx,
        ),
      );
      if (r.kind === "failed") throw Error(r.error);
      const show = () =>
        links.open({ kind: "workspace", workspace: r.value.workspace });
      show();
      return show;
    };
    Object.assign(window, {
      seedEditorSession: async (folder?: string) => {
        const first = await seed(folder);
        Object.assign(window, {
          switchEditorSession: async () => {
            await seed();
            Object.assign(window, { returnEditorSession: first });
          },
        });
      },
    });
    return () => {
      Reflect.deleteProperty(window, "seedEditorSession");
    };
  }, [make, links, overlap, machine]);
  return null;
}
