import type { Plugin } from 'obsidian';
import type { AtlasApi, AtlasExtension, Disposer } from '@atlas-vtt/api-types';
import { OnlineJoinService } from '../app/online/obsidian/OnlineJoinService';
import { openJoinSessionModal } from '../app/online/obsidian/ui/JoinSessionModal';
import { joinSessionTile } from '../app/online/obsidian/ui/joinSessionTile';
import { openSceneTab } from '../app/online/obsidian/sceneTabs';
import type { ConnectSettingsStore } from './settingsStore';
import { JOIN_SESSION_LABEL } from '../app/online/ui/onlineCopy';
import { need } from './capabilities';

export type JoinSettings = Pick<ConnectSettingsStore, 'get' | 'set' | 'onChange'>;

const JOIN_COMMAND = 'join-online-session';

/**
 * Joining sessions from Obsidian: the "Join online session…" command and, when this Atlas has `ui`, the dashboard
 * tile, for the join service the plugin owns. Joining needs no Atlas map and no hosting capability, so this runs
 * for every Atlas Connect binds to. The service outlives the binding: an Atlas reload or disable ends the binding,
 * not the joined session — it goes on retrying, and the next binding picks it up (`prepareRebind`, `autoResume`).
 * What is binding-bound here is only the UI and the scene tab opener, which needs the Atlas API.
 */
export function startJoining(plugin: Plugin, atlas: AtlasExtension, api: AtlasApi, service: OnlineJoinService): { stop: Disposer } {
  const { app } = plugin;
  service.useSceneTabOpener(() => openSceneTab(app, api, atlas));
  // The command first tries the room this device was last in (the dialog is the dashboard tile's job).
  plugin.addCommand({
    id: JOIN_COMMAND,
    name: JOIN_SESSION_LABEL,
    callback: () => { if (service.rejoinLast() === 'none') openJoinSessionModal(app); },
  });
  const stopTile = need(api, atlas, 'ui')?.addDashboardTile(joinSessionTile(app));
  const stop = (): void => {
    stopTile?.();
    plugin.removeCommand(JOIN_COMMAND);
    // Atlas's API is gone: the tab opens on Connect's own scene until a binding gives the remote one back. And the
    // binding's dying views say goodbye to the session (`view.onClose` leaves it): suspended, so the session
    // outlives the reload and the next binding picks it up (`prepareRebind`, `autoResume`).
    service.suspend();
    service.useSceneTabOpener(null);
  };
  return { stop };
}
